"""Automated pytest suite for UniXNU-Bench v2.2: SoC resolver, probe attestation, anti-cheat, rate limits & admin."""

from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient

from backend import anticheat as app_anticheat
from backend import auth as app_auth
from backend import database as app_database
from backend import main as app_main
from backend.anticheat import compute_bound_proof_hash, compute_challenge_hash
from backend.config import settings as base_settings
from backend.database import Database
from backend.models import SocResolveRequest
from backend.scoring import compute_scores
from backend.soc_resolver import resolve_soc


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    test_db = Database(tmp_path / "test_bench.db")
    test_db.init()
    configured = replace(
        base_settings,
        github_client_id="test_client_id",
        github_client_secret="test_client_secret",
        session_secret="test_session_secret_32bytes_min_len",
        admin_token="test_admin_secret_token",
    )
    monkeypatch.setattr(app_main, "db", test_db)
    monkeypatch.setattr(app_main, "settings", configured)
    monkeypatch.setattr(app_auth, "settings", configured)
    monkeypatch.setattr(app_database, "settings", configured)
    # Use tiny challenge iters in unit tests so tests stay fast while exercising exact SHA-256 chain verification
    monkeypatch.setattr(app_database, "CHALLENGE_ITERS", 25)
    monkeypatch.setattr(app_anticheat, "CHALLENGE_ITERS", 25)
    with TestClient(app_main.app) as c:
        yield c


def _login_user(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    *,
    github_id: int = 82108205,
    login: str = "PiPiGaui",
    account_created_at: str = "2020-01-01T00:00:00Z",
    unixnu_repos: list[dict] | None = None,
) -> None:
    repos = (
        unixnu_repos
        if unixnu_repos is not None
        else [
            {
                "repo": "PiPiGaui/UniXNU-baldur",
                "repo_name": "UniXNU-baldur",
                "board": "baldur",
                "url": "https://github.com/PiPiGaui/UniXNU-baldur",
                "description": "Lenovo Y700 Gen 5 (SM8850P)",
                "soc_hint": "SM8850P",
            }
        ]
    )

    async def fake_exchange(code: str, callback_url: str) -> dict:
        return {
            "github_id": github_id,
            "login": login,
            "name": login,
            "avatar_url": f"https://avatars.githubusercontent.com/u/{github_id}?v=4",
            "profile_url": f"https://github.com/{login}",
            "account_created_at": account_created_at,
            "unixnu_repos": repos,
        }

    monkeypatch.setattr(app_auth, "exchange_code_for_github_user", fake_exchange)
    login_resp = client.get("/auth/github/login", follow_redirects=False)
    assert login_resp.status_code == 302
    state = parse_qs(urlparse(login_resp.headers["location"]).query)["state"][0]
    cb = client.get(f"/auth/github/callback?code=ok_code&state={state}", follow_redirects=False)
    assert cb.status_code == 302
    assert "uxb_session" in cb.cookies


def _backdate_ticket(db: Database, ticket: str, seconds_ago: int = 120) -> None:
    past = (datetime.now(timezone.utc) - timedelta(seconds=seconds_ago)).isoformat()
    with db.connect() as conn:
        conn.execute("UPDATE bench_tickets SET created_at = ? WHERE ticket = ?", (past, ticket))


def _clear_rate_limits(db: Database) -> None:
    with db.connect() as conn:
        conn.execute("DELETE FROM rate_events")


def test_clean_empty_leaderboard_on_boot(client: TestClient) -> None:
    r = client.get("/api/v1/leaderboard")
    assert r.status_code == 200
    assert r.json()["total"] == 0
    assert r.json()["current_version"] == "v2.3"


def test_unauthenticated_bench_start_and_submit_are_blocked(client: TestClient) -> None:
    assert client.post("/api/v1/bench/start", json={"mode": "overall"}).status_code == 401
    r_sub = client.post(
        "/api/v1/submissions",
        json={
            "schema_version": "1.0",
            "mode": "cpu_single",
            "os": {"family": "macOS", "version": "27.3", "page_size_bytes": 4096},
            "hardware": {"cpu_cores": 8, "ram_mb": 16384, "gpu_renderer": "Adreno 840"},
            "scores": {"cpu_single": 3200},
        },
    )
    assert r_sub.status_code == 401


def test_full_v22_attestation_anticheat_scoring_and_admin(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _login_user(client, monkeypatch)

    # Persistent 30-day session cookie & no-store headers
    me_resp = client.get("/auth/me")
    assert "no-store" in me_resp.headers.get("cache-control", "")
    assert me_resp.json()["authenticated"] is True
    assert me_resp.json()["session_ttl_days"] == 30

    # 1. Terminal hardware attestation (/probe.sh + report)
    sh_resp = client.get("/probe.sh")
    assert sh_resp.status_code == 200
    assert "IOPlatformExpertDevice" in sh_resp.text

    ps = client.post("/api/v1/probe/session").json()
    probe_token = ps["token"]
    raw_probe = """===UNAME===
Darwin baldur-mac 27.3.0 Darwin Kernel Version 27.3.0: DEVELOPMENT_ARM64_BCM2837 arm64
===SW_VERS===
ProductName:\t\tmacOS
ProductVersion:\t\t27.3
BuildVersion:\t\t26C5035r
===SYSCTL===
hw.physicalcpu: 8
hw.logicalcpu: 8
hw.memsize: 17179869184
hw.pagesize: 4096
kern.version: Darwin Kernel Version 27.3.0: DEVELOPMENT_ARM64_BCM2837
hw.model: Mac17,11
===SYSCTL_ARM===
hw.optional.advsimd: 1
hw.optional.arm.FEAT_AES: 1
hw.optional.arm.FEAT_SHA3: 1
===IOREG_PLATFORM===
    "model" = <"Mac17,11">
    "compatible" = <"Mac17,11","lenovo,baldur","qcom,sm8850">
===IOREG_GPU===
    "IOClass" = "AGXAccelerator"
    "IOProviderClass" = "NativeAdrenoGpu"
    "MetalPluginName" = "NativeAdrenoMetal"
"""
    rep = client.post(
        f"/api/v1/probe/session/{probe_token}/report",
        content=raw_probe.encode("utf-8"),
        headers={"Content-Type": "text/plain; charset=utf-8"},
    )
    assert rep.status_code == 200
    assert rep.json()["soc_id"] == "SM8850P"

    # Cross-browser smurf check
    assert client.get(f"/api/v1/probe/session/{probe_token}", headers={"User-Agent": "OtherBrowser/1.0"}).status_code == 404

    # 2. Start benchmark -> receives nonce & challenge ticket (v2 payload-bound proof)
    start = client.post("/api/v1/bench/start", json={"mode": "overall"}).json()
    assert start["proof_version"] == 2
    ticket = start["ticket"]
    nonce = start["nonce"]
    base_subtests = {
        "cpu_int_sieve": {"score": 50000, "value": 2000.0, "unit": "MOPS"},
        "cpu_fp64_gemm": {"score": 50000, "value": 1.8, "unit": "GFLOPS"},
        "cpu_multi_fp64": {"score": 180000, "value": 12.0, "unit": "GFLOPS (8T)"},
        "mem_seq_read": {"score": 99000, "value": 20.0, "unit": "GB/s"},
        "gpu_shader_fp32": {"score": 180000, "value": 120.0, "unit": "GFLOPS"},
    }
    base_proof = compute_challenge_hash(nonce, start["challenge_iters"])
    valid_proof = compute_bound_proof_hash(base_proof, "overall", base_subtests)

    base_payload = {
        "schema_version": "1.0",
        "mode": "overall",
        "client_version": "web-2.2",
        "probe_token": probe_token,
        "bench_ticket": ticket,
        "proof_hash": valid_proof,
        "os": {"family": "Other", "version": "0.0", "page_size_bytes": 16384},
        "hardware": {
            "dt_compatible": ["fake,spoofed"],
            "claimed_soc": "Apple M9 Ultra",
            "user_agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15",
            "browser_cores": 8,
            "cpu_cores": 2,
            "ram_mb": 1024,
            "gpu_name": "Apple GPU",
            "gpu_backend": "WebGL2",
        },
        # Deliberately forge inflated client scores while sending real raw values -> server MUST recompute!
        "scores": {
            "cpu_single": 49999,
            "cpu_multi": 199999,
            "memory": 99999,
            "gpu": 199999,
            "subtests": base_subtests,
        },
    }

    # 2a. Wall-clock gate rejects instant submission (< 55s)
    r_fast = client.post("/api/v1/submissions", json=base_payload)
    assert r_fast.status_code == 400
    assert "too quickly" in r_fast.json()["detail"].lower()

    # Backdate ticket to simulate honest 100s run
    _clear_rate_limits(app_main.db)
    _backdate_ticket(app_main.db, ticket, seconds_ago=105)

    # 2b. Wrong compute proof checksum, unbound raw proof, and tampered subtest payload are rejected
    r_bad_proof = client.post("/api/v1/submissions", json={**base_payload, "proof_hash": "0" * 64})
    assert r_bad_proof.status_code == 400
    assert "checksum" in r_bad_proof.json()["detail"].lower()

    r_unbound_proof = client.post("/api/v1/submissions", json={**base_payload, "proof_hash": base_proof})
    assert r_unbound_proof.status_code == 400
    assert "checksum" in r_unbound_proof.json()["detail"].lower()

    tampered_subtests = {
        **base_subtests,
        "cpu_int_sieve": {"score": 50000, "value": 9999.0, "unit": "MOPS"},
    }
    r_tampered = client.post(
        "/api/v1/submissions",
        json={**base_payload, "scores": {**base_payload["scores"], "subtests": tampered_subtests}},
    )
    assert r_tampered.status_code == 400
    assert "tampered" in r_tampered.json()["detail"].lower()

    tampered_unit = {
        **base_subtests,
        "cpu_multi_fp64": {"score": 180000, "value": 12.0, "unit": "GFLOPS (99T)"},
    }
    r_tampered_unit = client.post(
        "/api/v1/submissions",
        json={**base_payload, "scores": {**base_payload["scores"], "subtests": tampered_unit}},
    )
    assert r_tampered_unit.status_code == 400
    assert "checksum" in r_tampered_unit.json()["detail"].lower()

    # 2c. Missing progressive heartbeats is rejected
    _clear_rate_limits(app_main.db)
    r_no_hb = client.post("/api/v1/submissions", json=base_payload)
    assert r_no_hb.status_code == 400
    assert "heartbeat" in r_no_hb.json()["detail"].lower()

    # Send 6 genuine progressive heartbeats
    for idx in range(6):
        hb = client.post("/api/v1/bench/heartbeat", json={"ticket": ticket, "stage": "cpu_single", "step_key": f"step_{idx}"})
        assert hb.status_code == 200

    # 2d. Valid submission succeeds AND server recomputes exact scores (ignores forged 49999/199999!)
    _clear_rate_limits(app_main.db)
    created = client.post("/api/v1/submissions", json=base_payload)
    assert created.status_code == 201
    run = created.json()
    assert run["verified_hw"] is True
    assert run["integrity_status"] == "ok"
    assert run["soc"]["id"] == "SM8850P"
    assert run["bench_version"] == "v2.2"
    # Recomputed cpu_int_sieve = round(2000 * 1.4) = 2800 (NOT forged 50000!)
    assert run["subtests"]["cpu_int_sieve"]["score"] == 2800
    assert run["scores"]["cpu_single"] < 4000
    assert run["scores"]["memory"] == 3700

    # 2e. Rate limit blocks rapid repeat submit within 90s cooldown
    r_rl = client.post("/api/v1/submissions", json=base_payload)
    assert r_rl.status_code == 429

    # 3b. Extreme mode (CPU Extreme + GPU Extreme) submits, recomputes canonically, and ranks on ?category=extreme
    _clear_rate_limits(app_main.db)
    start_ex = client.post("/api/v1/bench/start", json={"mode": "extreme"}).json()
    t_ex = start_ex["ticket"]
    _backdate_ticket(app_main.db, t_ex, seconds_ago=65)
    for idx in range(4):
        assert client.post("/api/v1/bench/heartbeat", json={"ticket": t_ex, "stage": "extreme_gpu", "step_key": f"ex_{idx}"}).status_code == 200
    ex_subtests = {
        "extreme_cpu_fp64": {"score": 100, "value": 40.0, "unit": "GFLOPS (20T)"},
        "extreme_cpu_wasm_crypto": {"score": 100, "value": 40.0, "unit": "GOPS (20T)"},
        "extreme_gpu_fp32_burn": {"score": 100, "value": 3000.0, "unit": "GFLOPS (2K Burn)"},
        "extreme_gpu_raymarch": {"score": 100, "value": 1500.0, "unit": "FPS (RT/AO)"},
    }
    ex_resp = client.post(
        "/api/v1/submissions",
        json={
            "schema_version": "1.0",
            "mode": "extreme",
            "client_version": "web-2.3",
            "bench_ticket": t_ex,
            "proof_hash": compute_bound_proof_hash(
                compute_challenge_hash(start_ex["nonce"], start_ex["challenge_iters"]),
                "extreme",
                ex_subtests,
            ),
            "os": {"family": "Windows", "version": "11", "page_size_bytes": 4096},
            "hardware": {"arch": "x86_64", "cpu_cores": 20, "ram_mb": 32768, "gpu_name": "RTX 4090", "gpu_backend": "WebGPU"},
            "scores": {
                "extreme": 100,  # forged low -> server MUST recompute from raw subtests
                "subtests": ex_subtests,
            },
        },
    )
    assert ex_resp.status_code == 201
    ex_run = ex_resp.json()
    assert ex_run["scores"]["cpu_extreme"] > 20000
    assert ex_run["scores"]["gpu_extreme"] > 20000
    assert ex_run["scores"]["extreme"] > 20000
    lb_ex = client.get("/api/v1/leaderboard?category=extreme&verified_only=false").json()
    assert lb_ex["total"] == 1
    assert lb_ex["items"][0]["id"] == ex_run["id"]

    # 3. Physically impossible score gets FLAGGED and kept off public leaderboard until admin approves
    _clear_rate_limits(app_main.db)
    start2 = client.post("/api/v1/bench/start", json={"mode": "overall"}).json()
    t2 = start2["ticket"]
    _backdate_ticket(app_main.db, t2, seconds_ago=105)
    for idx in range(6):
        client.post("/api/v1/bench/heartbeat", json={"ticket": t2, "stage": "cpu_multi", "step_key": f"s_{idx}"})
    # Empty subtests MUST be rejected
    empty_sub_resp = client.post(
        "/api/v1/submissions",
        json={
            "schema_version": "1.0",
            "mode": "overall",
            "client_version": "web-2.2",
            "bench_ticket": t2,
            "proof_hash": compute_challenge_hash(start2["nonce"], start2["challenge_iters"]),
            "os": {"family": "macOS", "version": "27.3", "page_size_bytes": 4096},
            "hardware": {"cpu_cores": 8, "ram_mb": 16384, "gpu_name": "Adreno 840", "gpu_backend": "WebGL2"},
            "scores": {
                "cpu_single": 1000,
                "cpu_multi": 95000,
                "memory": 4000,
                "gpu": 8000,
            },
        },
    )
    assert empty_sub_resp.status_code == 400

    flagged_subtests = {
        "cpu_int_sieve": {"score": 1000, "value": 714.0, "unit": "M/s"},
        "cpu_multi_compress": {"score": 95000, "value": 14615.0, "unit": "MB/s (8T)"},
        "mem_seq_read": {"score": 4000, "value": 21.6, "unit": "GB/s"},
        "gpu_shader_fp32": {"score": 8000, "value": 59.3, "unit": "FPS"},
    }
    flagged_resp = client.post(
        "/api/v1/submissions",
        json={
            "schema_version": "1.0",
            "mode": "overall",
            "client_version": "web-2.2",
            "bench_ticket": t2,
            "proof_hash": compute_bound_proof_hash(
                compute_challenge_hash(start2["nonce"], start2["challenge_iters"]),
                "overall",
                flagged_subtests,
            ),
            "os": {"family": "macOS", "version": "27.3", "page_size_bytes": 4096},
            "hardware": {"cpu_cores": 8, "ram_mb": 16384, "gpu_name": "Adreno 840", "gpu_backend": "WebGL2"},
            "scores": {
                "cpu_single": 1000,
                "cpu_multi": 95000,  # 95x on 8 cores -> physically impossible!
                "memory": 4000,
                "gpu": 8000,
                "subtests": flagged_subtests,
            },
        },
    )
    assert flagged_resp.status_code == 201
    flagged_run = flagged_resp.json()
    assert flagged_run["integrity_status"] == "flagged"

    # Flagged run does NOT appear on public leaderboard
    lb_all = client.get("/api/v1/leaderboard?verified_only=false").json()
    assert all(it["id"] != flagged_run["id"] for it in lb_all["items"])

    # Admin sees flagged run and can approve or ban
    admin_hdr = {"X-Admin-Token": "test_admin_secret_token"}
    flagged_list = client.get("/api/v1/admin/flagged", headers=admin_hdr).json()
    assert flagged_list["total"] == 1
    assert flagged_list["items"][0]["id"] == flagged_run["id"]

    # Admin ban immediately revokes session & blocks user
    ban_res = client.post(
        "/api/v1/admin/ban",
        headers=admin_hdr,
        json={"github_id": 82108205, "github_login": "PiPiGaui", "reason": "test ban", "purge_runs": False},
    )
    assert ban_res.status_code == 200
    assert client.post("/api/v1/bench/start", json={"mode": "overall"}).status_code == 401
    assert client.get("/api/v1/leaderboard").json()["total"] == 0

    # Unban restores leaderboard visibility
    client.delete("/api/v1/admin/ban/82108205", headers=admin_hdr)
    assert client.get("/api/v1/leaderboard").json()["total"] == 1


def test_new_github_account_gate(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    fresh_date = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    _login_user(
        client,
        monkeypatch,
        github_id=999999,
        login="fresh_bot_acct",
        account_created_at=fresh_date,
        unixnu_repos=[],
    )
    r = client.post("/api/v1/bench/start", json={"mode": "overall"})
    assert r.status_code == 403


def test_open_cross_platform_x86_hackintosh_woa_harmony_android_linux(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _login_user(client, monkeypatch)

    # 1. x86_64 Windows + RTX 4090, WoA Adreno 732, HarmonyOS, Linux, macOS Safari ALL allowed (200)!
    for body, ua in [
        ({"mode": "overall", "arch": "x86_64", "gpu_renderer": "ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11)", "os_family": "Windows"},
         "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0"),
        ({"mode": "overall", "arch": "arm64", "gpu_renderer": "ANGLE (Qualcomm, Adreno 732 (0x32333730) Direct3D11 vs_5_0 ps_5_0, D3D11)", "os_family": "Windows"},
         "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0"),
        ({"mode": "overall", "arch": "arm64", "gpu_renderer": "Maleoon 920", "os_family": "HarmonyOS"},
         "Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 ArkWeb/4.1"),
        ({"mode": "overall", "arch": "arm64", "gpu_renderer": "Apple GPU", "os_family": "macOS"},
         "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15"),
    ]:
        r = client.post("/api/v1/bench/start", json=body, headers={"User-Agent": ua})
        assert r.status_code == 200

    # 2. Windows PowerShell probe script served & returns both shell + ps1 commands
    ps1 = client.get("/probe.ps1")
    assert ps1.status_code == 200
    assert "Win32_Processor" in ps1.text
    ps_win = client.post("/api/v1/probe/session").json()
    assert "probe.ps1" in ps_win["command_win"]

    # 2a. Windows x64 (Ryzen 9 9950X + RTX 4090) probe verified cleanly
    win_x64_probe = """===WINDOWS_INFO===
arch=x86_64
os_caption=Microsoft Windows 11 Pro
os_version=10.0.26100
os_build=26100
cpu_name=AMD Ryzen 9 9950X 16-Core Processor
cpu_cores=32
ram_mb=65536
gpu_name=NVIDIA GeForce RTX 4090
manufacturer=ASUS
model=ROG STRIX X870E
"""
    rep_win_x64 = client.post(
        f"/api/v1/probe/session/{ps_win['token']}/report",
        content=win_x64_probe.encode("utf-8"),
        headers={"Content-Type": "text/plain"},
    )
    assert rep_win_x64.status_code == 200
    assert rep_win_x64.json()["soc_id"] == "Ryzen 9 9950X"
    assert rep_win_x64.json()["os"] == "Windows 11"

    # 2b. Windows on ARM64 (WoA Snapdragon 7+ Gen 3 / Adreno 732) probe verified cleanly
    ps_woa = client.post("/api/v1/probe/session").json()
    woa_probe = """===WINDOWS_INFO===
arch=arm64
os_caption=Microsoft Windows 11 Home
os_version=10.0.26100
os_build=26100
cpu_name=Snapdragon(R) 7+ Gen 3
cpu_cores=8
ram_mb=8192
gpu_name=Qualcomm Adreno 732 GPU
manufacturer=Xiaomi
model=Xiaomi Pad 7 (uke)
"""
    rep_woa = client.post(
        f"/api/v1/probe/session/{ps_woa['token']}/report",
        content=woa_probe.encode("utf-8"),
        headers={"Content-Type": "text/plain"},
    )
    assert rep_woa.status_code == 200
    assert rep_woa.json()["soc_id"] == "SM7675"
    assert rep_woa.json()["os"] == "Windows 11"

    # 3. Hackintosh (macOS x86_64 + OpenCore + Core i9-14900K) probe verified cleanly
    ps_hack = client.post("/api/v1/probe/session").json()
    hack_probe = """===ARCH===
x86_64
===UNAME===
Darwin hackmac.local 24.1.0 Darwin Kernel Version 24.1.0: RELEASE_X86_64 x86_64
===SW_VERS===
ProductName:\tmacOS
ProductVersion:\t15.1
BuildVersion:\t24B83
===SYSCTL===
hw.physicalcpu: 24
hw.logicalcpu: 32
hw.memsize: 68719476736
hw.pagesize: 4096
machdep.cpu.brand_string: Intel(R) Core(TM) i9-14900K
hw.model: MacPro7,1
===HACKINTOSH===
4D1FDA02-38C7-4A6A-9CC6-4BCCA8B30102:opencore-version\tREL-102-2024-11-04
as.vit9696.Lilu (1.6.9)
as.vit9696.VirtualSMC (1.3.4)
"""
    rep_hack = client.post(
        f"/api/v1/probe/session/{ps_hack['token']}/report",
        content=hack_probe.encode("utf-8"),
        headers={"Content-Type": "text/plain"},
    )
    assert rep_hack.status_code == 200
    assert rep_hack.json()["soc_id"] == "Core i9-14900K"
    assert rep_hack.json()["is_unixnu"] is False

    # 4. HarmonyOS probe verified cleanly
    ps_hm = client.post("/api/v1/probe/session").json()
    hm_probe = """===ARCH===
aarch64
===HARMONY_PROPS===
const.ohos.fullname=OpenHarmony-5.0.1.115
const.product.brand=HUAWEI
const.product.model=Mate 70 Pro
const.product.hardwareversion=Kirin9020
const.product.cpu.abilist=arm64-v8a
===LINUX_CORES===
12
===LINUX_MEM_KB===
12582912
"""
    rep_hm = client.post(
        f"/api/v1/probe/session/{ps_hm['token']}/report",
        content=hm_probe.encode("utf-8"),
        headers={"Content-Type": "text/plain"},
    )
    assert rep_hm.status_code == 200
    assert rep_hm.json()["os"] == "HarmonyOS 5.0.1"
    assert rep_hm.json()["soc_id"] == "Kirin 9020"

    # 5. Linux x86_64 probe verified cleanly
    ps_lin = client.post("/api/v1/probe/session").json()
    lin_probe = """===ARCH===
x86_64
===UNAME===
Linux workstation 6.11.0 x86_64 GNU/Linux
===LINUX_OS===
PRETTY_NAME="Arch Linux"
VERSION_ID="rolling"
===LINUX_CPUINFO===
model name\t: AMD Ryzen 7 7800X3D 8-Core Processor
===LINUX_GPU===
01:00.0 VGA compatible controller: AMD Radeon RX 7900 XTX
===LINUX_CORES===
16
===LINUX_MEM_KB===
33554432
"""
    rep_lin = client.post(
        f"/api/v1/probe/session/{ps_lin['token']}/report",
        content=lin_probe.encode("utf-8"),
        headers={"Content-Type": "text/plain"},
    )
    assert rep_lin.status_code == 200
    assert rep_lin.json()["soc_id"] == "Ryzen 7 7800X3D"
    assert rep_lin.json()["os"].startswith("Linux")

    # 6. Android ARM64 Termux/ADB probe supported and resolves SM8850P / baldur cleanly
    ps_and = client.post("/api/v1/probe/session").json()
    android_probe = """===ARCH===
aarch64
===UNAME===
Linux localhost 6.6.30-android15-8-g1234 aarch64 Android
===ANDROID_PROPS===
ro.soc.model=SM8850P
ro.product.board=baldur
ro.product.model=TB323FU
ro.product.manufacturer=Lenovo
ro.build.version.release=16
ro.build.display.id=ZUXOS_16.0.1
ro.product.cpu.abi=arm64-v8a
===LINUX_CORES===
8
===LINUX_MEM_KB===
16777216
"""
    rep_and = client.post(
        f"/api/v1/probe/session/{ps_and['token']}/report",
        content=android_probe.encode("utf-8"),
        headers={"Content-Type": "text/plain"},
    )
    assert rep_and.status_code == 200
    body = rep_and.json()
    assert body["soc_id"] == "SM8850P"
    assert body["board"] == "baldur"
    assert body["os"] == "Android 16"


    # 6b. macOS host whose hostname contains "android" MUST stay macOS (never misclassified as Android!)
    ps_mac_host = client.post("/api/v1/probe/session").json()
    mac_android_hostname_probe = """===ARCH===
arm64
===UNAME===
Darwin Android-MacBook-Pro.local 27.2.0 Darwin Kernel Version 27.2.0: RELEASE_ARM64_T6041 arm64
===SW_VERS===
ProductName:\t\tmacOS
ProductVersion:\t\t27.2.1
BuildVersion:\t\t26B131
===SYSCTL===
hw.physicalcpu: 16
hw.logicalcpu: 16
hw.memsize: 51539607552
hw.pagesize: 16384
kern.version: Darwin Kernel Version 27.2.0: RELEASE_ARM64_T6041
hw.model: Mac16,5
"""
    rep_mac_host = client.post(
        f"/api/v1/probe/session/{ps_mac_host['token']}/report",
        content=mac_android_hostname_probe.encode("utf-8"),
        headers={"Content-Type": "text/plain"},
    )
    assert rep_mac_host.status_code == 200
    assert rep_mac_host.json()["os"] == "macOS 27.2.1"
    assert rep_mac_host.json()["soc_id"] == "Apple M4 Max"


    # 6c. Linux GPU server with nvidia-smi multi-GPU & Xeon Platinum 8470Q + RFC-8628 device auth flow
    dev_init = client.post("/api/v1/auth/device").json()
    assert dev_init["status"] == "pending"
    assert "device_code=" in dev_init["verification_url"]
    app_res = client.post("/api/v1/auth/device/approve", json={"user_code": dev_init["user_code"]})
    assert app_res.status_code == 200
    claimed = client.get(f"/api/v1/auth/device/{dev_init['device_code']}").json()
    assert claimed["status"] == "approved"
    assert claimed["session_cookie"]

    ps_gpu_srv = client.post("/api/v1/probe/session").json()
    srv_probe = """===ARCH===
x86_64
===UNAME===
Linux autodl 5.15.0 x86_64 GNU/Linux
===LINUX_OS===
PRETTY_NAME="Ubuntu 22.04.5 LTS"
VERSION_ID="22.04"
===LINUX_CPUINFO===
model name\t: Intel(R) Xeon(R) Platinum 8470Q
===LINUX_GPU===
NVIDIA RTX PRO 6000 Blackwell Server Edition, 97887
NVIDIA RTX PRO 6000 Blackwell Server Edition, 97887
NVIDIA RTX PRO 6000 Blackwell Server Edition, 97887
NVIDIA RTX PRO 6000 Blackwell Server Edition, 97887
===LINUX_CORES===
208
===LINUX_MEM_KB===
1073741824
"""
    rep_srv = client.post(
        f"/api/v1/probe/session/{ps_gpu_srv['token']}/report",
        content=srv_probe.encode("utf-8"),
        headers={"Content-Type": "text/plain"},
    )
    assert rep_srv.status_code == 200
    assert rep_srv.json()["soc_id"] == "Xeon Platinum 8470Q"
    assert "4× NVIDIA RTX PRO 6000 Blackwell" in rep_srv.json()["gpu"]
    assert "382 GB VRAM" in rep_srv.json()["gpu"]


def test_soc_resolver_and_missing_metal_penalty() -> None:
    assert resolve_soc(SocResolveRequest(gpu_renderer="ANGLE (Qualcomm, Adreno (TM) 840, OpenGL ES 3.2)")).soc_id == "SM8850"
    assert resolve_soc(SocResolveRequest(gpu_renderer="Adreno™ 840")).soc_id == "SM8850"
    assert resolve_soc(SocResolveRequest(gpu_renderer="Maleoon 920", os_family="HarmonyOS")).soc_id == "Kirin 9020"

    res_safari = resolve_soc(
        SocResolveRequest(
            gpu_renderer="Apple GPU / adreno adreno adreno adreno",
            os_family="macOS",
            board_hint="baldur",
            soc_hint="SM8850P",
        )
    )
    assert res_safari.soc_id == "SM8850P"
    assert res_safari.is_unixnu is True
    assert res_safari.platform_type == "unixnu"

    res_win = resolve_soc(
        SocResolveRequest(
            gpu_renderer="ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11)",
            os_family="Windows",
            arch="x86_64",
            board_hint="baldur",
            soc_hint="SM8850P",
        )
    )
    assert res_win.soc_id == "RTX 4090"
    assert res_win.is_unixnu is False
    assert res_win.platform_type == "windows_x64"

    res_ioreg = resolve_soc(
        SocResolveRequest(
            ioreg_text='"model" = <"Mac17,11">\n"compatible" = <"Mac17,11","lenovo,baldur","qcom,sm8850">',
            gpu_renderer="Apple GPU",
            os_family="macOS",
        )
    )
    assert res_ioreg.soc_id == "SM8850P"
    assert res_ioreg.confidence == "high"

    res_mac = resolve_soc(SocResolveRequest(gpu_renderer="AGXMetalG16X", os_family="macOS"))
    assert res_mac.soc_id == "Apple M4 Max"
    assert res_mac.is_unixnu is False
    assert res_mac.platform_type == "apple_stock"

    res_hack = resolve_soc(
        SocResolveRequest(
            cpu_brand="AMD Ryzen 9 7950X 16-Core Processor",
            os_family="macOS",
            arch="x86_64",
            is_hackintosh=True,
        )
    )
    assert res_hack.soc_id == "Ryzen 9 7950X"
    assert res_hack.is_unixnu is False
    assert res_hack.platform_type == "hackintosh"

    full = compute_scores(cpu_single=2000, cpu_multi=6000, memory=5000, gpu=8000, cpu_cores=8, gpu_backend="NativeMetal")
    no_metal = compute_scores(cpu_single=2000, cpu_multi=6000, memory=5000, gpu=None, cpu_cores=8, gpu_backend="None")
    assert full.overall and no_metal.overall
    assert no_metal.overall < full.overall * 0.6
    assert no_metal.adaptation_checks["metal"] == "missing"


def test_native_client_cannot_bypass_ticket_or_hw_attestation(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _login_user(client, monkeypatch)
    r = client.post(
        "/api/v1/submissions",
        json={
            "schema_version": "1.0",
            "mode": "overall",
            "client_version": "native-fake-1.0",
            "os": {"family": "macOS", "version": "27.3", "page_size_bytes": 16384},
            "hardware": {
                "dt_compatible": ["Mac17,11", "lenovo,baldur", "qcom,sm8850"],
                "cpu_cores": 8,
                "ram_mb": 16384,
                "gpu_name": "NativeAdrenoMetal",
                "gpu_backend": "NativeMetal",
            },
            "scores": {
                "cpu_single": 4999,
                "cpu_multi": 20000,
                "memory": 8000,
                "gpu": 15000,
            },
        },
    )
    assert r.status_code == 400
    assert "ticket" in r.json()["detail"].lower()


def test_native_client_subtests_recomputed_and_not_auto_verified(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _login_user(client, monkeypatch)
    start = client.post("/api/v1/bench/start", json={"mode": "overall"}).json()
    ticket = start["ticket"]
    _backdate_ticket(app_main.db, ticket, seconds_ago=105)
    for idx in range(6):
        assert client.post(
            "/api/v1/bench/heartbeat",
            json={"ticket": ticket, "stage": "native", "step_key": f"n_{idx}"},
        ).status_code == 200

    native_subtests = {
        "cpu_fp32_accelerate_1t": {"score": 100, "value": 100.0, "unit": "GFLOPS"},
        "cpu_crypto_aes_sha": {"score": 100, "value": 1000.0, "unit": "MB/s"},
        "cpu_multi_accelerate": {"score": 100, "value": 500.0, "unit": "GFLOPS"},
        "mem_seq_read": {"score": 100, "value": 20.0, "unit": "GB/s"},
        "gpu_metal_fp32": {"score": 100, "value": 1000.0, "unit": "GFLOPS (Metal)"},
        "gpu_pso_compile": {"score": 100, "value": 19.0, "unit": "ms/PSO"},
        "gpu_iosurface_blit": {"score": 100, "value": 20.0, "unit": "GB/s (IOSurface)"},
    }
    resp = client.post(
        "/api/v1/submissions",
        json={
            "schema_version": "1.0",
            "mode": "overall",
            "client_version": "native-apple-1.0",
            "bench_ticket": ticket,
            "proof_hash": compute_bound_proof_hash(
                compute_challenge_hash(start["nonce"], start["challenge_iters"]),
                "overall",
                native_subtests,
            ),
            "os": {"family": "macOS", "version": "27.3", "page_size_bytes": 16384},
            "hardware": {
                "dt_compatible": ["Mac17,11", "lenovo,baldur", "qcom,sm8850"],
                "cpu_cores": 8,
                "ram_mb": 16384,
                "gpu_name": "NativeAdrenoMetal",
                "gpu_backend": "NativeMetal",
            },
            "scores": {
                "cpu_single": 100,
                "cpu_multi": 100,
                "memory": 100,
                "gpu": 100,
                "subtests": native_subtests,
            },
        },
    )
    assert resp.status_code == 201
    run = resp.json()
    assert run["verified_hw"] is False
    assert run["probe_source"] == "browser_unverified"
    assert run["subtests"]["cpu_fp32_accelerate_1t"]["score"] == 1900
    assert run["subtests"]["cpu_crypto_aes_sha"]["score"] == 1800
    assert run["subtests"]["cpu_multi_accelerate"]["score"] == 6500
    assert run["subtests"]["gpu_metal_fp32"]["score"] == 5200
    assert run["subtests"]["gpu_pso_compile"]["score"] == 5000
    assert run["subtests"]["gpu_iosurface_blit"]["score"] == 3200
    assert run["scores"]["cpu_single"] == 1849
    assert run["scores"]["cpu_multi"] == 6500
    assert run["scores"]["gpu"] == 4366


def test_trusted_proxy_ip_spoofing_blocked(monkeypatch: pytest.MonkeyPatch) -> None:
    from starlette.requests import Request

    def _make_req(peer: str, headers: dict[str, str]) -> Request:
        scope = {
            "type": "http",
            "method": "GET",
            "path": "/",
            "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()],
            "client": (peer, 12345),
        }
        return Request(scope)

    untrusted_cfg = replace(base_settings, trusted_proxies=())
    monkeypatch.setattr(app_auth, "settings", untrusted_cfg)
    req_spoof = _make_req("203.0.113.9", {"X-Forwarded-For": "198.51.100.1", "X-Real-IP": "198.51.100.2"})
    assert app_auth.get_client_ip(req_spoof) == "203.0.113.9"

    trusted_cfg = replace(base_settings, trusted_proxies=("127.0.0.1", "10.0.0.0/8"))
    monkeypatch.setattr(app_auth, "settings", trusted_cfg)
    req_proxied = _make_req("127.0.0.1", {"X-Forwarded-For": "198.51.100.77, 198.51.100.88, 10.0.0.5"})
    assert app_auth.get_client_ip(req_proxied) == "198.51.100.88"


def test_admin_token_constant_time_check(client: TestClient) -> None:
    assert client.get("/api/v1/admin/flagged").status_code == 401
    assert client.get("/api/v1/admin/flagged", headers={"X-Admin-Token": "wrong"}).status_code == 401
    assert client.get("/api/v1/admin/flagged", headers={"X-Admin-Token": "test_admin_secret_token"}).status_code == 200


def test_security_headers_and_docs_csp_exemption(client: TestClient) -> None:
    r = client.get("/", headers={"X-Forwarded-Proto": "https"})
    assert r.status_code == 200
    csp = r.headers.get("content-security-policy", "")
    assert "script-src 'self' 'wasm-unsafe-eval' blob:" in csp
    assert "worker-src 'self' blob:" in csp
    # Ensure script-src specifically does NOT allow unsafe-inline or unsafe-eval
    script_directive = next((d.strip() for d in csp.split(";") if d.strip().startswith("script-src")), "")
    assert "unsafe-inline" not in script_directive
    assert "'unsafe-eval'" not in script_directive
    assert r.headers.get("strict-transport-security") == "max-age=31536000; includeSubDomains"
    assert r.headers.get("x-content-type-options") == "nosniff"
    assert r.headers.get("x-frame-options") == "SAMEORIGIN"
    assert r.headers.get("referrer-policy") == "strict-origin-when-cross-origin"
    assert "camera=()" in r.headers.get("permissions-policy", "")
    assert r.headers.get("cache-control") == "no-cache"
    # Verify no inline script remains in index.html
    assert 'src="js/theme-init.js"' in r.text or 'src="js/theme-init.' in r.text

    # Swagger UI docs remain accessible without strict SPA CSP breaking CDN scripts
    r_docs = client.get("/docs", headers={"X-Forwarded-Proto": "https"})
    assert r_docs.status_code == 200
    assert "content-security-policy" not in r_docs.headers
    assert r_docs.headers.get("strict-transport-security") == "max-age=31536000; includeSubDomains"


def test_legacy_v1_ticket_compat_and_v2_missing_subtest_rejected(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _login_user(client, monkeypatch)
    start = client.post("/api/v1/bench/start", json={"mode": "cpu_single"}).json()
    tkt = start["ticket"]
    _backdate_ticket(app_main.db, tkt, seconds_ago=30)
    for idx in range(3):
        assert client.post("/api/v1/bench/heartbeat", json={"ticket": tkt, "stage": "cpu_single", "step_key": f"s{idx}"}).status_code == 200

    # Simulate pre-deploy in-flight v1 ticket in DB
    with app_main.db.connect() as conn:
        conn.execute("UPDATE bench_tickets SET proof_version = 1 WHERE ticket = ?", (tkt,))

    r_ok = client.post(
        "/api/v1/submissions",
        json={
            "schema_version": "1.0",
            "mode": "cpu_single",
            "client_version": "web-2.3",
            "bench_ticket": tkt,
            "proof_hash": compute_challenge_hash(start["nonce"], start["challenge_iters"]),
            "os": {"family": "Linux", "version": "22.04", "page_size_bytes": 4096},
            "hardware": {"cpu_cores": 8, "ram_mb": 16384, "gpu_name": "Test", "gpu_backend": "WebGL2"},
            "scores": {
                "cpu_single": 2800,
                "subtests": {"cpu_int_sieve": {"score": 2800, "value": 2000.0, "unit": "MOPS"}},
            },
        },
    )
    assert r_ok.status_code == 201

    # Fresh v2 ticket rejects dropping a subtest key after proof generation
    _clear_rate_limits(app_main.db)
    s2 = client.post("/api/v1/bench/start", json={"mode": "cpu_single"}).json()
    t2 = s2["ticket"]
    _backdate_ticket(app_main.db, t2, seconds_ago=30)
    for idx in range(3):
        client.post("/api/v1/bench/heartbeat", json={"ticket": t2, "stage": "cpu_single", "step_key": f"s{idx}"})
    full_sub = {
        "cpu_int_sieve": {"score": 2800, "value": 2000.0, "unit": "MOPS"},
        "cpu_fp64_gemm": {"score": 3000, "value": 1.8, "unit": "GFLOPS"},
    }
    proof_for_full = compute_bound_proof_hash(
        compute_challenge_hash(s2["nonce"], s2["challenge_iters"]),
        "cpu_single",
        full_sub,
    )
    r_drop = client.post(
        "/api/v1/submissions",
        json={
            "schema_version": "1.0",
            "mode": "cpu_single",
            "client_version": "web-2.3",
            "bench_ticket": t2,
            "proof_hash": proof_for_full,
            "os": {"family": "Linux", "version": "22.04", "page_size_bytes": 4096},
            "hardware": {"cpu_cores": 8, "ram_mb": 16384, "gpu_name": "Test", "gpu_backend": "WebGL2"},
            "scores": {
                "cpu_single": 2800,
                "subtests": {"cpu_int_sieve": {"score": 2800, "value": 2000.0, "unit": "MOPS"}},
            },
        },
    )
    assert r_drop.status_code == 400
    assert "checksum" in r_drop.json()["detail"].lower()


def test_frozen_browser_os_version_correction() -> None:
    from backend.database import _fix_frozen_browser_os_version

    ios_ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0.1 Mobile/15E148 Safari/604.1"
    ipad_ua = "Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Mobile/15E148 Safari/604.1"
    mac_ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Safari/605.1.15"
    and_ua = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36"

    assert _fix_frozen_browser_os_version("iOS", "18.7", ios_ua, False) == "27.0.1"
    assert _fix_frozen_browser_os_version("iPadOS", "18.7", ipad_ua, False) == "27.3"
    assert _fix_frozen_browser_os_version("macOS", "", mac_ua, False) == "27.3"
    assert _fix_frozen_browser_os_version("Android", "10", and_ua, False) == ""
    # Verified terminal probe rows are never overridden
    assert _fix_frozen_browser_os_version("Android", "10", and_ua, True) == "10"
    assert _fix_frozen_browser_os_version("iOS", "18.7", ios_ua, True) == "18.7"
    # Real pre-26 Safari 18.7 stays 18.7
    old_ios_ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1"
    assert _fix_frozen_browser_os_version("iOS", "18.7", old_ios_ua, False) == "18.7"


def test_default_leaderboard_dedupes_old_versions_while_filter_keeps_history(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _login_user(client, monkeypatch)

    def _submit_version(ver: str, sieve_val: float) -> str:
        _clear_rate_limits(app_main.db)
        st = client.post("/api/v1/bench/start", json={"mode": "overall"}).json()
        _backdate_ticket(app_main.db, st["ticket"], seconds_ago=95)
        for idx in range(6):
            client.post("/api/v1/bench/heartbeat", json={"ticket": st["ticket"], "stage": "cpu_single", "step_key": f"s{idx}"})
        sub = {
            "cpu_int_sieve": {"score": 100, "value": sieve_val, "unit": "MOPS"},
            "cpu_multi_fp64": {"score": 100, "value": 10.0, "unit": "GFLOPS"},
            "mem_seq_read": {"score": 100, "value": 20.0, "unit": "GB/s"},
            "gpu_shader_fp32": {"score": 100, "value": 100.0, "unit": "GFLOPS"},
        }
        r = client.post(
            "/api/v1/submissions",
            json={
                "schema_version": "1.0",
                "mode": "overall",
                "client_version": ver,
                "bench_ticket": st["ticket"],
                "proof_hash": compute_bound_proof_hash(
                    compute_challenge_hash(st["nonce"], st["challenge_iters"]),
                    "overall",
                    sub,
                ),
                "os": {"family": "macOS", "version": "27.3", "page_size_bytes": 16384},
                "hardware": {"cpu_cores": 8, "ram_mb": 16384, "gpu_name": "Adreno 840", "gpu_backend": "NativeMetal"},
                "scores": {"cpu_single": 100, "cpu_multi": 100, "memory": 100, "gpu": 100, "subtests": sub},
            },
        )
        assert r.status_code == 201
        return r.json()["id"]

    # Older v2.0 has a higher raw score; newer v2.3 MUST supersede it on the default leaderboard
    id_v20 = _submit_version("web-2.0", 5000.0)
    id_v23 = _submit_version("web-2.3", 2000.0)

    lb_default = client.get("/api/v1/leaderboard?category=overall&scope=all&verified_only=false").json()
    assert lb_default["total"] == 1
    assert lb_default["items"][0]["id"] == id_v23
    assert lb_default["items"][0]["bench_version"] == "v2.3"
    assert lb_default["scope_totals"]["all"] == 1

    # Explicit version filter can still browse the archived v2.0 record
    lb_v20 = client.get("/api/v1/leaderboard?category=overall&scope=all&verified_only=false&version=v2.0").json()
    assert lb_v20["total"] == 1
    assert lb_v20["items"][0]["id"] == id_v20


def test_probe_parser_extracts_metal_info() -> None:
    from backend.probe_parser import parse_terminal_probe

    raw = """===UNAME===
Darwin baldur-mac 27.3.0 Darwin Kernel Version 27.3.0 arm64
===SW_VERS===
ProductName:\t\tmacOS
ProductVersion:\t\t27.3
===IOREG_PLATFORM===
    "model" = <"Mac17,11">
    "compatible" = <"Mac17,11","lenovo,baldur","qcom,sm8850">
===IOREG_GPU===
    "MetalPluginName" = "NativeAdrenoMetal"
===METAL_INFO===
Graphics/Displays:
    Adreno 840:
      Chipset Model: Adreno 840 (NativeAdrenoMetal)
      Type: GPU
      Total Number of Cores: 12
      Metal Support: Metal 3
===SHADER_TRANSLATION===
OpenGL=present
OpenCL=present
CoreImage=present
metal_compiler=missing
moltenvk=present
"""
    parsed = parse_terminal_probe(raw)
    mi = parsed["hardware"]["metal_info"]
    assert mi["metal_support"] == "Metal 3"
    assert mi["gpu_cores"] == "12"
    assert "Adreno 840" in mi["chipset"]
    st = parsed["hardware"]["shader_translation"]
    assert st["opengl"] == "present"
    assert st["moltenvk"] == "present"
    assert st["metal_compiler"] == "missing"
