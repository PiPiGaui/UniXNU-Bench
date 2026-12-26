"""FastAPI application for UniXNU-Bench (GitHub OAuth gated benchmarks + public leaderboard)."""

from __future__ import annotations

import hmac
import logging
import re
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Header, HTTPException, Query, Request, Response, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.responses import FileResponse, HTMLResponse, PlainTextResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import auth
from .anticheat import RATE_LIMITS, check_github_account_eligible
from .config import settings
from .database import Database
from .models import RunMode, SocResolution, SocResolveRequest, SubmissionCreate
from .probe_parser import parse_terminal_probe
from .soc_resolver import get_catalog, resolve_soc

logger = logging.getLogger("uvicorn.error")
db = Database()


class BenchStartRequest(BaseModel):
    mode: RunMode = "overall"
    arch: str = ""
    gpu_renderer: str = ""
    os_family: str = ""


class BenchHeartbeatRequest(BaseModel):
    ticket: str
    stage: str = ""
    step_key: str = ""


class AdminBanRequest(BaseModel):
    github_id: int
    github_login: str = ""
    reason: str = ""
    purge_runs: bool = False


def _enforce_rate_limit(bucket: str, actor_key: str, *, record: bool = True) -> None:
    max_hits, window_sec = RATE_LIMITS[bucket]
    allowed, retry = db.check_rate_limit(bucket, actor_key, max_hits=max_hits, window_sec=window_sec, record=record)
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"操作过于频繁（防刷限流保护），请约 {retry} 秒后再试。",
            headers={"Retry-After": str(retry)},
        )


def _require_admin(x_admin_token: str | None) -> None:
    if not settings.admin_token:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin API is disabled (set UNIXNU_BENCH_ADMIN_TOKEN)")
    if not x_admin_token or not hmac.compare_digest(x_admin_token, settings.admin_token):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid admin token")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    db.init()
    yield


app = FastAPI(
    title="UniXNU-Bench API",
    description=(
        "Open-source cross-platform hardware benchmark & verified leaderboard for UniXNU, "
        "macOS (Apple & Hackintosh), iPadOS, iOS, Android, HarmonyOS, Windows (x64 & WoA), and Linux."
    ),
    version="2.2.0",
    docs_url=None,
    servers=[{"url": settings.base_path or "/"}],
    lifespan=lifespan,
)


@app.get("/docs", include_in_schema=False)
def custom_swagger_ui(request: Request) -> HTMLResponse:
    prefix = auth.get_base_prefix(request)
    return get_swagger_ui_html(openapi_url=f"{prefix}/openapi.json", title="UniXNU-Bench API Docs")

CSP_POLICY = (
    "default-src 'self'; "
    "script-src 'self' 'wasm-unsafe-eval' blob:; "
    "worker-src 'self' blob:; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob: https://avatars.githubusercontent.com; "
    "media-src 'self' data: blob:; "
    "font-src 'self' data:; "
    "connect-src 'self'; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "form-action 'self' https://github.com; "
    "frame-ancestors 'self'"
)
_HASHED_ASSET_RE = re.compile(r"/(js|styles)/[a-z0-9._-]+\.[0-9a-f]{10,}\.(js|css)$", re.I)

app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.cors_origins) or ["*"],
    allow_credentials=True,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    response = await call_next(request)
    hdrs = response.headers
    hdrs.setdefault("X-Content-Type-Options", "nosniff")
    hdrs.setdefault("X-Frame-Options", "SAMEORIGIN")
    hdrs.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    hdrs.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()")
    is_https = (request.headers.get("x-forwarded-proto") or request.url.scheme) == "https"
    if is_https:
        hdrs.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    path = request.url.path or ""
    if not (path.endswith("/docs") or path.endswith("/redoc")):
        hdrs.setdefault("Content-Security-Policy", CSP_POLICY)
    if response.status_code == 200:
        ctype = (hdrs.get("content-type") or "").lower()
        if _HASHED_ASSET_RE.search(path):
            hdrs.setdefault("Cache-Control", "public, max-age=31536000, immutable")
        elif ctype.startswith("text/html") and not (path.endswith("/docs") or path.endswith("/redoc")):
            hdrs["Cache-Control"] = "no-cache"
    return response


# ---- System & Auth ----
@app.get("/healthz", tags=["system"])
def healthz() -> dict[str, Any]:
    return {
        "status": "ok",
        "bench_version": settings.bench_version,
        "submissions": db.count_submissions(),
        "oauth_configured": settings.oauth_configured,
    }


def _set_persistent_session_cookie(resp: Response, request: Request, raw_session: str) -> None:
    is_https = (request.headers.get("x-forwarded-proto") or request.url.scheme) == "https"
    expires_dt = datetime.now(timezone.utc) + timedelta(seconds=settings.session_ttl_seconds)
    resp.set_cookie(
        key=settings.session_cookie_name,
        value=raw_session,
        max_age=settings.session_ttl_seconds,
        expires=expires_dt,
        httponly=True,
        samesite="lax",
        secure=is_https,
        path="/",
    )


@app.get("/auth/me", tags=["auth"])
def auth_me(request: Request, response: Response) -> dict[str, Any]:
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    response.headers["Pragma"] = "no-cache"
    user = auth.get_session_user(db, request)
    if user is not None:
        raw_token = auth.renew_session(db, request)
        if raw_token:
            _set_persistent_session_cookie(response, request, raw_token)
    return {
        "authenticated": user is not None,
        "oauth_configured": settings.oauth_configured,
        "callback_url": auth.build_callback_url(request),
        "session_ttl_days": settings.session_ttl_seconds // 86400,
        "user": user,
    }


@app.get("/auth/github/login", tags=["auth"])
def auth_github_login(request: Request) -> RedirectResponse:
    url = auth.create_oauth_login_url(db, request)
    resp = RedirectResponse(url=url, status_code=status.HTTP_302_FOUND)
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.get("/auth/github/callback", tags=["auth"])
async def auth_github_callback(
    request: Request,
    code: str | None = Query(default=None),
    state: str | None = Query(default=None),
    error: str | None = Query(default=None),
) -> RedirectResponse:
    prefix = auth.get_base_prefix(request)
    home_url = f"{prefix}/" if prefix else "/"
    if error:
        return RedirectResponse(url=f"{home_url}?auth_error={error}", status_code=status.HTTP_302_FOUND)
    if not code or not state:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Missing OAuth code or state")
    if not db.consume_oauth_state(state):
        # Gracefully handle browser reload / duplicate callback when session cookie is already set
        if auth.get_session_user(db, request) is not None:
            return RedirectResponse(url=home_url, status_code=status.HTTP_302_FOUND)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid or expired OAuth state")

    callback_url = auth.build_callback_url(request)
    user = await auth.exchange_code_for_github_user(code, callback_url)
    raw_session = auth.create_user_session(db, user)

    resp = RedirectResponse(url=home_url, status_code=status.HTTP_302_FOUND)
    resp.headers["Cache-Control"] = "no-store"
    _set_persistent_session_cookie(resp, request, raw_session)
    return resp


@app.post("/auth/logout", tags=["auth"])
def auth_logout(request: Request, response: Response) -> dict[str, bool]:
    auth.revoke_session(db, request)
    response.delete_cookie(key=settings.session_cookie_name, path="/")
    return {"ok": True}


class DeviceApproveRequest(BaseModel):
    user_code: str


@app.post("/api/v1/auth/device", tags=["auth"])
def api_create_device_auth(request: Request) -> dict[str, Any]:
    """RFC-8628 style device login for headless Linux / GPU compute servers & CLI clients."""
    client_ip = auth.get_client_ip(request)
    _enforce_rate_limit("probe_create_user", f"dev:{client_ip}")
    info = db.create_device_auth()
    base_url = _build_public_base_url(request)
    return {
        **info,
        "verification_url": f"{base_url}/?device_code={info['user_code']}",
    }


@app.post("/api/v1/auth/device/approve", tags=["auth"])
async def api_approve_device_auth(req: DeviceApproveRequest, request: Request) -> dict[str, Any]:
    user = await auth.require_github_user(db, request)
    raw_session = auth.create_user_session(db, user)
    ok = db.approve_device_auth(
        user_code=req.user_code.strip().upper(),
        github_id=user["github_id"],
        github_login=user["login"],
        session_cookie_value=raw_session,
    )
    if not ok:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="授权码无效或已过期，请在服务器重新获取。")
    return {"ok": True, "approved_as": user["login"], "user_code": req.user_code.strip().upper()}


@app.get("/api/v1/auth/device/{device_code}", tags=["auth"])
def api_poll_device_auth(device_code: str, response: Response) -> dict[str, Any]:
    response.headers["Cache-Control"] = "no-store"
    res = db.poll_device_auth(device_code.strip())
    if not res:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Device authorization expired or not found")
    return res


def _build_public_base_url(request: Request) -> str:
    scheme = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    prefix = auth.get_base_prefix(request)
    return f"{scheme}://{host}{prefix}"


# ---- Terminal Hardware Attestation (Real SoC / IODeviceTree Live Handshake) ----
@app.get("/probe.sh", response_class=PlainTextResponse, include_in_schema=False)
def serve_probe_script(request: Request) -> PlainTextResponse:
    base_url = _build_public_base_url(request)
    script = f"""#!/bin/sh
# UniXNU-Bench Hardware Attestation Probe (Open-Source · BSD-2-Clause-Patent)
# Reads real IODeviceTree, MetalPluginName, sysctl & ISA flags (targeted -d 1 queries only).
set -u
TOKEN="${{1:-}}"
if [ -z "$TOKEN" ]; then
  echo "Usage: curl -fsSL {base_url}/probe.sh | sh -s -- <PROBE_TOKEN>" >&2
  exit 1
fi
REPORT_URL="{base_url}/api/v1/probe/session/${{TOKEN}}/report"

collect_report() {{
  echo "===ARCH==="
  uname -m 2>/dev/null || true

  echo "===UNAME==="
  uname -a 2>/dev/null || true

  echo "===ANDROID_PROPS==="
  if command -v getprop >/dev/null 2>&1; then
    for k in ro.soc.model ro.soc.manufacturer ro.board.platform ro.hardware.chipname \\
             ro.product.board ro.product.device ro.product.model ro.product.manufacturer \\
             ro.build.version.release ro.build.display.id ro.product.cpu.abi; do
      v="$(getprop "$k" 2>/dev/null || true)"
      if [ -n "$v" ]; then printf '%s=%s\\n' "$k" "$v"; fi
    done
  fi

  echo "===SW_VERS==="
  if command -v sw_vers >/dev/null 2>&1; then
    sw_vers 2>/dev/null || true
  fi

  echo "===SYSTEM_VERSION_PLIST==="
  if [ -r /System/Library/CoreServices/SystemVersion.plist ]; then
    cat /System/Library/CoreServices/SystemVersion.plist 2>/dev/null || true
  fi

  echo "===SYSCTL==="
  if command -v sysctl >/dev/null 2>&1; then
    sysctl hw.physicalcpu hw.logicalcpu hw.ncpu hw.memsize hw.pagesize \\
      kern.version kern.osversion kern.ostype kern.osrelease hw.machine hw.model \\
      machdep.cpu.brand_string 2>/dev/null || true
  fi

  echo "===SYSCTL_ARM==="
  if command -v sysctl >/dev/null 2>&1; then
    sysctl hw.optional.arm hw.optional.advsimd hw.optional.neon \\
      hw.optional.armv8_crc32 hw.optional.armv8_1_atomics hw.optional.armv8_2_sha3 hw.optional.armv8_2_fhm 2>/dev/null || true
  fi

  echo "===IOREG_PLATFORM==="
  if command -v ioreg >/dev/null 2>&1; then
    PLAT_OUT="$(ioreg -r -c IOPlatformExpertDevice -d 1 -l -w 0 2>/dev/null || true)"
    if [ -n "$PLAT_OUT" ]; then
      printf '%s\\n' "$PLAT_OUT"
    else
      ioreg -p IODeviceTree -n / -d 1 -l -w 0 2>/dev/null || true
    fi
  fi

  echo "===IOREG_GPU==="
  if command -v ioreg >/dev/null 2>&1; then
    ioreg -r -c AGXAccelerator -d 1 -l -w 0 2>/dev/null || true
    ioreg -r -c IOAccelerator -d 1 -l -w 0 2>/dev/null || true
  fi

  echo "===METAL_INFO==="
  if command -v system_profiler >/dev/null 2>&1; then
    system_profiler SPDisplaysDataType 2>/dev/null | head -n 45 || true
  fi

  echo "===SHADER_TRANSLATION==="
  for fw in OpenGL OpenCL CoreImage MetalPerformanceShaders VideoToolbox QuartzCore; do
    if [ -e "/System/Library/Frameworks/${{fw}}.framework" ]; then
      printf '%s=present\n' "$fw"
    else
      printf '%s=missing\n' "$fw"
    fi
  done
  if command -v xcrun >/dev/null 2>&1 && xcrun -f metal >/dev/null 2>&1; then
    echo "metal_compiler=present"
  else
    echo "metal_compiler=missing"
  fi
  if [ -e /usr/local/lib/libMoltenVK.dylib ] || [ -e /opt/homebrew/lib/libMoltenVK.dylib ]; then
    echo "moltenvk=present"
  else
    echo "moltenvk=missing"
  fi

  echo "===IOREG_CPU==="
  if command -v ioreg >/dev/null 2>&1; then
    ioreg -r -c ArmCpu -d 1 -l -w 0 2>/dev/null || true
  fi

  echo "===DT_COMPATIBLE==="
  if [ -r /proc/device-tree/compatible ]; then
    tr '\\0' '\\n' < /proc/device-tree/compatible 2>/dev/null || true
  fi

  echo "===DT_MODEL==="
  if [ -r /proc/device-tree/model ]; then
    tr '\\0' '\\n' < /proc/device-tree/model 2>/dev/null || true
  fi

  echo "===HARMONY_PROPS==="
  if command -v param >/dev/null 2>&1; then
    for k in const.ohos.fullname const.product.model const.product.brand \\
             const.product.hardwareversion const.product.cpu.abilist const.product.software.version; do
      v="$(param get "$k" 2>/dev/null || true)"
      if [ -n "$v" ]; then printf '%s=%s\\n' "$k" "$v"; fi
    done
  fi

  echo "===HACKINTOSH==="
  if command -v nvram >/dev/null 2>&1; then
    nvram 4D1FDA02-38C7-4A6A-9CC6-4BCCA8B30102:opencore-version 2>/dev/null || true
  fi
  if command -v kextstat >/dev/null 2>&1; then
    kextstat 2>/dev/null | grep -iE 'VirtualSMC|FakeSMC|Lilu|WhateverGreen|AppleALC|OpenCore' | head -n 6 || true
  fi

  echo "===LINUX_OS==="
  if [ -r /etc/os-release ]; then
    grep -E '^(PRETTY_NAME|VERSION_ID|NAME)=' /etc/os-release 2>/dev/null || true
  fi

  echo "===LINUX_CPUINFO==="
  if [ -r /proc/cpuinfo ]; then
    grep -m 3 -iE '^(model name|Hardware|CPU model)' /proc/cpuinfo 2>/dev/null || true
  fi

  echo "===LINUX_GPU==="
  if command -v nvidia-smi >/dev/null 2>&1; then
    nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits 2>/dev/null || true
  fi
  if command -v lspci >/dev/null 2>&1; then
    lspci 2>/dev/null | grep -iE 'vga|3d|display' | head -n 8 || true
  fi

  echo "===LINUX_CORES==="
  if command -v nproc >/dev/null 2>&1; then
    nproc 2>/dev/null || true
  fi

  echo "===LINUX_MEM_KB==="
  if [ -r /proc/meminfo ]; then
    awk '/^MemTotal:/ {{print $2}}' /proc/meminfo 2>/dev/null || true
  fi

  echo "===UNIXNU_PROBE_JSON==="
  if command -v unixnu-probe >/dev/null 2>&1; then
    unixnu-probe 2>/dev/null || true
  fi
}}

printf '[UniXNU-Bench] 正在采集真机硬件与系统信息...\\n'
RESP="$(collect_report | curl -fsS -X POST -H "Content-Type: text/plain; charset=utf-8" --data-binary @- "$REPORT_URL")"
RC=$?
if [ "$RC" -ne 0 ]; then
  echo "[UniXNU-Bench] 上报失败（请检查网络连接或核验 Token 是否已过期）。" >&2
  exit 1
fi
printf '[UniXNU-Bench] 核验成功: %s\\n' "$RESP"
printf '[UniXNU-Bench] 请切回浏览器，页面已自动亮绿灯解锁「开始跑分」！\\n'
"""
    return PlainTextResponse(script, media_type="text/x-shellscript; charset=utf-8")


@app.get("/probe.ps1", response_class=PlainTextResponse, include_in_schema=False)
def serve_probe_ps1(request: Request) -> PlainTextResponse:
    base_url = _build_public_base_url(request)
    script = f"""param([string]$Token = "")
# UniXNU-Bench Windows Hardware Attestation Probe (x64 & Windows on ARM64 · BSD-2-Clause-Patent)
$ErrorActionPreference = "SilentlyContinue"
if (-not $Token) {{
  Write-Error "Usage: & ([scriptblock]::Create((irm {base_url}/probe.ps1))) <PROBE_TOKEN>"
  exit 1
}}
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Write-Host "[UniXNU-Bench] 正在采集 Windows / WoA 真机硬件信息..."
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$cs  = Get-CimInstance Win32_ComputerSystem | Select-Object -First 1
$os  = Get-CimInstance Win32_OperatingSystem | Select-Object -First 1
$gpus = @(Get-CimInstance Win32_VideoController)
$gpu = ($gpus | Where-Object {{ $_.Name -notmatch 'Basic Display|Virtual|Remote|Oray|Parsec' }} | Select-Object -First 1)
if (-not $gpu) {{ $gpu = $gpus | Select-Object -First 1 }}

$arch = $env:PROCESSOR_ARCHITECTURE
if ($arch -match 'ARM64') {{ $arch = 'arm64' }} elseif ($arch -match 'AMD64|64') {{ $arch = 'x86_64' }}
$cores = if ($cpu.NumberOfLogicalProcessors) {{ [int]$cpu.NumberOfLogicalProcessors }} else {{ [Environment]::ProcessorCount }}
$ramMb = if ($cs.TotalPhysicalMemory) {{ [math]::Round($cs.TotalPhysicalMemory / 1MB) }} else {{ 8192 }}

$lines = @(
  "===WINDOWS_INFO==="
  "arch=$arch"
  "os_caption=$($os.Caption)"
  "os_version=$($os.Version)"
  "os_build=$($os.BuildNumber)"
  "cpu_name=$($cpu.Name)"
  "cpu_cores=$cores"
  "ram_mb=$ramMb"
  "gpu_name=$($gpu.Name)"
  "manufacturer=$($cs.Manufacturer)"
  "model=$($cs.Model)"
)
$body = ($lines -join "`n")
$bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
$reportUrl = "{base_url}/api/v1/probe/session/$Token/report"
try {{
  $resp = Invoke-RestMethod -Uri $reportUrl -Method Post -Body $bytes -ContentType "text/plain; charset=utf-8" -ErrorAction Stop
  Write-Host ("[UniXNU-Bench] 核验成功: " + ($resp | ConvertTo-Json -Compress))
  Write-Host "[UniXNU-Bench] 请切回浏览器，页面已自动亮绿灯解锁「开始跑分」！"
}} catch {{
  Write-Error "[UniXNU-Bench] 上报失败: $($_.Exception.Message)"
  exit 1
}}
"""
    return PlainTextResponse(script, media_type="text/plain; charset=utf-8")


@app.post("/api/v1/probe/session", tags=["probe"])
async def api_create_probe_session(request: Request) -> dict[str, Any]:
    user = await auth.require_github_user(db, request)
    _enforce_rate_limit("probe_create_user", str(user["github_id"]))
    session = db.create_probe_session(
        github_id=user["github_id"],
        github_login=user["login"],
        session_hash=auth.get_session_token_hash(request),
        browser_ua_hash=auth.get_browser_ua_hash(request),
    )
    base_url = _build_public_base_url(request)
    token = session["token"]
    return {
        **session,
        "command": f"curl -fsSL {base_url}/probe.sh | sh -s -- {token}",
        "command_win": f"& ([scriptblock]::Create((irm {base_url}/probe.ps1))) {token}",
        "report_url": f"{base_url}/api/v1/probe/session/{token}/report",
    }


@app.get("/api/v1/probe/session/{token}", tags=["probe"])
async def api_get_probe_session(token: str, request: Request, response: Response) -> dict[str, Any]:
    response.headers["Cache-Control"] = "no-store"
    user = await auth.require_github_user(db, request)
    ps = db.get_probe_session(
        token,
        github_id=user["github_id"],
        session_hash=auth.get_session_token_hash(request),
        browser_ua_hash=auth.get_browser_ua_hash(request),
    )
    if not ps:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Probe session not found or expired")
    return ps


@app.post("/api/v1/probe/session/{token}/report", tags=["probe"])
async def api_report_probe_session(token: str, request: Request) -> dict[str, Any]:
    _enforce_rate_limit("probe_report_ip", auth.get_client_ip(request))
    existing = db.get_probe_session(token)
    if not existing:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Probe session not found or expired")

    raw_bytes = await request.body()
    if not raw_bytes or len(raw_bytes) > 512 * 1024:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid probe payload size")
    raw_text = raw_bytes.decode("utf-8", "replace")
    parsed = parse_terminal_probe(raw_text)

    updated = db.complete_probe_session(
        token,
        os_info=parsed["os"],
        hardware_info=parsed["hardware"],
        resolution=parsed["resolution"],
    )
    if not updated:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Probe session expired")

    res = parsed["resolution"]
    os_i = parsed["os"]
    hw_i = parsed["hardware"]
    logger.info(
        "probe-verified user=%s token=%s soc=%s board=%s os=%s %s metal=%r",
        existing["github_login"],
        token,
        res["soc_id"],
        res["board_codename"],
        os_i["family"],
        os_i["version"],
        hw_i.get("gpu_name", ""),
    )
    return {
        "ok": True,
        "soc_id": res["soc_id"],
        "soc_name": res["soc_name_zh"],
        "board": res["board_codename"],
        "device": res["device_name_zh"],
        "os": f"{os_i['family']} {os_i['version']}".strip(),
        "page_size": os_i["page_size_bytes"],
        "gpu": hw_i.get("gpu_name") or hw_i.get("gpu_backend"),
        "confidence": res["confidence"],
        "is_unixnu": res["is_unixnu"],
    }


# ---- Benchmark Gating, Heartbeats & Submissions (GitHub OAuth + Anti-Cheat Required) ----
@app.post("/api/v1/bench/start", tags=["benchmark"])
async def api_bench_start(req: BenchStartRequest, request: Request) -> dict[str, Any]:
    user = await auth.require_github_user(db, request)
    ok_acct, acct_msg = check_github_account_eligible(user)
    if not ok_acct:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=acct_msg)
    client_ip = auth.get_client_ip(request)
    _enforce_rate_limit("bench_start_user", str(user["github_id"]))
    _enforce_rate_limit("bench_start_ip", client_ip)
    ticket_info = db.issue_bench_ticket(
        user["github_id"],
        req.mode,
        github_login=user["login"],
        session_hash=auth.get_session_token_hash(request),
        browser_ua_hash=auth.get_browser_ua_hash(request),
        client_ip=client_ip,
    )
    return {"authorized": True, "user": user, **ticket_info}


@app.post("/api/v1/bench/heartbeat", tags=["benchmark"])
async def api_bench_heartbeat(req: BenchHeartbeatRequest, request: Request) -> dict[str, Any]:
    user = await auth.require_github_user(db, request)
    res = db.record_bench_heartbeat(
        ticket=req.ticket.strip(),
        github_id=user["github_id"],
        session_hash=auth.get_session_token_hash(request),
        browser_ua_hash=auth.get_browser_ua_hash(request),
        stage=req.stage,
        step_key=req.step_key,
    )
    if not res:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Benchmark ticket not found or expired")
    return res


@app.post("/api/v1/submissions", status_code=status.HTTP_201_CREATED, tags=["submissions"])
async def api_create_submission(payload: SubmissionCreate, request: Request) -> dict[str, Any]:
    user = await auth.require_github_user(db, request)
    ok_acct, acct_msg = check_github_account_eligible(user)
    if not ok_acct:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=acct_msg)
    client_ip = auth.get_client_ip(request)
    # Check user cooldown/daily limits first without recording so failed 400 validation does not burn the 90s cooldown
    _enforce_rate_limit("submit_cooldown_user", str(user["github_id"]), record=False)
    _enforce_rate_limit("submit_daily_user", str(user["github_id"]), record=False)
    _enforce_rate_limit("submit_daily_ip", client_ip, record=False)
    try:
        created = db.insert_submission(
            payload,
            github_user=user,
            session_hash=auth.get_session_token_hash(request),
            browser_ua_hash=auth.get_browser_ua_hash(request),
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    _enforce_rate_limit("submit_cooldown_user", str(user["github_id"]), record=True)
    _enforce_rate_limit("submit_daily_user", str(user["github_id"]), record=True)
    _enforce_rate_limit("submit_daily_ip", client_ip, record=True)
    return created


# ---- Admin Moderation & Anti-Cheat Controls ----
@app.delete("/api/v1/submissions/{run_id}", tags=["admin"])
def api_delete_submission(
    run_id: str,
    x_admin_token: str | None = Header(default=None, alias="X-Admin-Token"),
) -> dict[str, Any]:
    _require_admin(x_admin_token)
    deleted = db.delete_submission(run_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Benchmark run not found")
    return {"deleted": True, "id": run_id}


@app.get("/api/v1/admin/flagged", tags=["admin"])
def api_admin_flagged(
    x_admin_token: str | None = Header(default=None, alias="X-Admin-Token"),
) -> dict[str, Any]:
    _require_admin(x_admin_token)
    items = db.list_flagged_submissions()
    return {"total": len(items), "items": items}


@app.post("/api/v1/admin/submissions/{run_id}/approve", tags=["admin"])
def api_admin_approve(
    run_id: str,
    x_admin_token: str | None = Header(default=None, alias="X-Admin-Token"),
) -> dict[str, Any]:
    _require_admin(x_admin_token)
    approved = db.approve_submission(run_id)
    if not approved:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Benchmark run not found")
    return {"approved": True, "item": approved}


@app.post("/api/v1/admin/ban", tags=["admin"])
def api_admin_ban(
    req: AdminBanRequest,
    x_admin_token: str | None = Header(default=None, alias="X-Admin-Token"),
) -> dict[str, Any]:
    _require_admin(x_admin_token)
    return db.ban_user(
        github_id=req.github_id,
        github_login=req.github_login,
        reason=req.reason,
        purge_runs=req.purge_runs,
    )


@app.delete("/api/v1/admin/ban/{github_id}", tags=["admin"])
def api_admin_unban(
    github_id: int,
    x_admin_token: str | None = Header(default=None, alias="X-Admin-Token"),
) -> dict[str, Any]:
    _require_admin(x_admin_token)
    return {"unbanned": db.unban_user(github_id), "github_id": github_id}


@app.get("/api/v1/admin/bans", tags=["admin"])
def api_admin_bans(
    x_admin_token: str | None = Header(default=None, alias="X-Admin-Token"),
) -> dict[str, Any]:
    _require_admin(x_admin_token)
    items = db.list_banned_users()
    return {"total": len(items), "items": items}


# ---- Public Leaderboard, Stats & SoC Catalog ----
@app.get("/api/v1/stats", tags=["leaderboard"])
def api_stats() -> dict[str, Any]:
    stats = db.get_stats()
    catalog = get_catalog()
    stats["catalog"] = {"known_socs": len(catalog.socs), **catalog.devices_meta}
    return stats


@app.get("/api/v1/leaderboard", tags=["leaderboard"])
def api_leaderboard(
    category: str = Query(default="overall", pattern="^(overall|cpu_single|cpu_multi|memory|gpu|extreme|newest)$"),
    scope: str = Query(default="all", pattern="^(unixnu|desktop|all)$"),
    os_family: str | None = Query(default=None),
    soc: str | None = Query(default=None),
    page_size: int | None = Query(default=None),
    gpu_backend: str | None = Query(default=None),
    gpu_only: bool = Query(default=False),
    verified_only: bool = Query(default=True),
    version: str | None = Query(default=None, max_length=24),
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    return db.query_leaderboard(
        category=category,
        scope=scope,
        os_family=os_family,
        soc_id=soc,
        page_size=page_size,
        gpu_backend=gpu_backend,
        gpu_only=gpu_only,
        verified_only=verified_only,
        bench_version=version,
        q=q,
        limit=limit,
        offset=offset,
    )


@app.get("/api/v1/submissions/{run_id}", tags=["submissions"])
def api_get_submission(run_id: str) -> dict[str, Any]:
    item = db.get_submission(run_id)
    if not item:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Benchmark run not found")
    return item


@app.post("/api/v1/identify-soc", response_model=SocResolution, tags=["soc"])
def api_identify_soc(req: SocResolveRequest) -> SocResolution:
    res = resolve_soc(req)
    logger.info(
        "identify-soc os=%s gpu=%r ua_model=%r board_hint=%r -> soc=%s (%s)",
        req.os_family or "?",
        (req.gpu_renderer or req.gpu_name)[:120],
        req.ua_model[:64],
        req.board_hint[:48],
        res.soc_id,
        res.method,
    )
    return res


@app.get("/api/v1/catalog/socs", tags=["catalog"])
def api_catalog_socs(q: str | None = Query(default=None, max_length=64)) -> dict[str, Any]:
    catalog = get_catalog()
    items = list(catalog.socs.values())
    if q and q.strip():
        needle = q.strip().lower()
        items = [
            s
            for s in items
            if needle in s["id"].lower() or needle in s["name"].lower() or needle in s["name_zh"].lower()
        ]
    return {"meta": catalog.devices_meta, "total": len(items), "items": items}


# Static frontend & SPA route
if settings.frontend_dir.exists():
    app.mount("/styles", StaticFiles(directory=str(settings.frontend_dir / "styles")), name="styles")
    app.mount("/js", StaticFiles(directory=str(settings.frontend_dir / "js")), name="js")
    if (settings.frontend_dir / "assets").exists():
        app.mount("/assets", StaticFiles(directory=str(settings.frontend_dir / "assets")), name="assets")


@app.get("/", include_in_schema=False)
def serve_index() -> FileResponse:
    index_file: Path = settings.frontend_dir / "index.html"
    if not index_file.exists():
        raise HTTPException(status_code=404, detail="Frontend bundle not found")
    return FileResponse(index_file)
