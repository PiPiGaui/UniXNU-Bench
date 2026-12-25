"""Automated pytest suite for UniXNU-Bench: SoC resolver, adaptation penalty, and GitHub OAuth gating."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient

from backend import auth as app_auth
from backend import main as app_main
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
    )
    monkeypatch.setattr(app_main, "db", test_db)
    monkeypatch.setattr(app_main, "settings", configured)
    monkeypatch.setattr(app_auth, "settings", configured)
    with TestClient(app_main.app) as c:
        yield c


def test_clean_empty_leaderboard_on_boot(client: TestClient) -> None:
    r = client.get("/api/v1/leaderboard")
    assert r.status_code == 200
    assert r.json()["total"] == 0
    assert r.json()["items"] == []


def test_unauthenticated_bench_start_and_submit_are_blocked(client: TestClient) -> None:
    r_start = client.post("/api/v1/bench/start", json={"mode": "overall"})
    assert r_start.status_code == 401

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


def test_github_oauth_flow_and_authenticated_benchmark(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_exchange(code: str, callback_url: str) -> dict:
        assert code == "valid_gh_code"
        assert callback_url.endswith("/auth/github/callback")
        return {
            "github_id": 82108205,
            "login": "PiPiGaui",
            "name": "PiPiGaui",
            "avatar_url": "https://avatars.githubusercontent.com/u/82108205?v=4",
            "profile_url": "https://github.com/PiPiGaui",
            "unixnu_repos": [
                {
                    "repo": "PiPiGaui/UniXNU-baldur",
                    "repo_name": "UniXNU-baldur",
                    "board": "baldur",
                    "url": "https://github.com/PiPiGaui/UniXNU-baldur",
                    "description": "Lenovo Y700 Gen 5 (SM8850P)",
                    "soc_hint": "SM8850P",
                }
            ],
        }

    monkeypatch.setattr(app_auth, "exchange_code_for_github_user", fake_exchange)

    # 1. Start OAuth login -> redirects to GitHub with CSRF state
    login_resp = client.get("/auth/github/login", follow_redirects=False)
    assert login_resp.status_code == 302
    loc = urlparse(login_resp.headers["location"])
    assert loc.netloc == "github.com"
    state = parse_qs(loc.query)["state"][0]

    # 2. Invalid CSRF state is rejected
    bad_cb = client.get("/auth/github/callback?code=valid_gh_code&state=forged", follow_redirects=False)
    assert bad_cb.status_code == 400

    # 3. Valid callback creates persistent 30-day session cookie
    cb = client.get(f"/auth/github/callback?code=valid_gh_code&state={state}", follow_redirects=False)
    assert cb.status_code == 302
    assert "uxb_session" in cb.cookies
    set_cookie_hdr = cb.headers.get("set-cookie", "")
    assert "Max-Age=2592000" in set_cookie_hdr
    assert "HttpOnly" in set_cookie_hdr

    # Duplicate callback hit while already holding valid cookie redirects cleanly instead of 400
    dup_cb = client.get(f"/auth/github/callback?code=valid_gh_code&state={state}", follow_redirects=False)
    assert dup_cb.status_code == 302

    me_resp = client.get("/auth/me")
    assert "no-store" in me_resp.headers.get("cache-control", "")
    me = me_resp.json()
    assert me["authenticated"] is True
    assert me["session_ttl_days"] == 30
    assert me["user"]["login"] == "PiPiGaui"

    # 4. Terminal hardware attestation flow (/probe.sh + session + report + tamper-proof lock)
    sh_resp = client.get("/probe.sh")
    assert sh_resp.status_code == 200
    assert "IOPlatformExpertDevice" in sh_resp.text
    assert "AGXAccelerator" in sh_resp.text

    ps = client.post("/api/v1/probe/session").json()
    probe_token = ps["token"]
    assert ps["status"] == "pending"
    assert probe_token in ps["command"]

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
hw.optional.arm.FEAT_DotProd: 1
hw.optional.arm.FEAT_I8MM: 1
hw.optional.arm.FEAT_BF16: 1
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
    rep_json = rep.json()
    assert rep_json["soc_id"] == "SM8850P"
    assert rep_json["board"] == "baldur"
    assert rep_json["confidence"] == "high"
    assert rep_json["is_unixnu"] is True

    polled = client.get(f"/api/v1/probe/session/{probe_token}").json()
    assert polled["status"] == "verified"
    assert polled["resolution"]["soc_id"] == "SM8850P"

    # Cross-browser smurfing check: different User-Agent cannot read or use this probe token
    other_ua = client.get(f"/api/v1/probe/session/{probe_token}", headers={"User-Agent": "WindowsChrome/130"})
    assert other_ua.status_code == 404

    # Cross-OS smurfing check: Windows browser UA cannot submit a macOS terminal probe token
    smurf = client.post(
        "/api/v1/submissions",
        json={
            "schema_version": "1.0",
            "mode": "overall",
            "probe_token": probe_token,
            "os": {"family": "Other", "version": "", "page_size_bytes": 4096},
            "hardware": {"user_agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0"},
            "scores": {"cpu_single": 4000, "cpu_multi": 20000, "memory": 6000, "gpu": 30000},
        },
    )
    assert smurf.status_code == 400

    # 5. Authorized to start benchmark & submit TAMPER-PROOF verified score
    start = client.post("/api/v1/bench/start", json={"mode": "overall"})
    assert start.status_code == 200
    assert start.json()["authorized"] is True

    # Deliberately try forging claimed_soc / dt_compatible / os in client body: server MUST override with terminal probe!
    created = client.post(
        "/api/v1/submissions",
        json={
            "schema_version": "1.0",
            "mode": "overall",
            "client_version": "web-2.1",
            "probe_token": probe_token,
            "os": {"family": "Other", "version": "0.0", "page_size_bytes": 16384},
            "hardware": {
                "dt_compatible": ["fake,spoofed"],
                "claimed_soc": "Apple M9 Ultra",
                "user_agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15",
                "cpu_cores": 2,
                "ram_mb": 1024,
                "gpu_name": "Apple GPU",
                "gpu_backend": "WebGL2",
            },
            "scores": {"cpu_single": 3380, "cpu_multi": 10620, "memory": 8420, "gpu": 14250},
        },
    )
    assert created.status_code == 201
    run = created.json()

    # Single-use check: reusing the consumed probe_token MUST fail with 400
    replay = client.post(
        "/api/v1/submissions",
        json={
            "schema_version": "1.0",
            "mode": "overall",
            "probe_token": probe_token,
            "os": {"family": "macOS", "version": "27.3", "page_size_bytes": 4096},
            "hardware": {"user_agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"},
            "scores": {"cpu_single": 3380, "cpu_multi": 10620, "memory": 8420, "gpu": 14250},
        },
    )
    assert replay.status_code == 400
    assert run["verified_hw"] is True
    assert run["probe_source"] == "terminal_probe"
    assert run["soc"]["id"] == "SM8850P"
    assert run["os"]["family"] == "macOS"
    assert run["os"]["page_size_bytes"] == 4096
    assert run["device"]["cpu_cores"] == 8
    assert run["device"]["ram_mb"] == 16384
    assert run["device"]["gpu_backend"] == "NativeMetal"
    assert run["author"]["login"] == "PiPiGaui"
    assert run["author"]["board_repo"] == "PiPiGaui/UniXNU-baldur"
    assert run["author"]["adapted_board"] == "baldur"
    assert run["adaptation"]["checks"]["metal"] == "ok"

    # 6. Unverified browser run stays separated from default verified leaderboard
    unverified = client.post(
        "/api/v1/submissions",
        json={
            "schema_version": "1.0",
            "mode": "overall",
            "client_version": "web-2.0",
            "os": {"family": "iOS", "version": "16.5", "page_size_bytes": 16384},
            "hardware": {"cpu_cores": 8, "ram_mb": 8192, "gpu_name": "Apple GPU", "gpu_backend": "WebGL2"},
            "scores": {"cpu_single": 2100, "cpu_multi": 6100, "memory": 5100, "gpu": 6200},
        },
    )
    assert unverified.status_code == 201
    assert unverified.json()["verified_hw"] is False

    lb_verified = client.get("/api/v1/leaderboard").json()
    assert lb_verified["verified_only"] is True
    assert lb_verified["current_version"] == "v2.1"
    assert "v2.1" in lb_verified["available_versions"]
    assert "v2.0" in lb_verified["available_versions"]
    assert lb_verified["total"] == 1
    assert lb_verified["verified_total"] == 1
    assert lb_verified["unverified_total"] == 1
    assert lb_verified["items"][0]["verified_hw"] is True
    assert lb_verified["items"][0]["bench_version"] == "v2.1"

    lb_v21 = client.get("/api/v1/leaderboard?verified_only=false&version=v2.1").json()
    assert lb_v21["total"] == 1
    lb_v20 = client.get("/api/v1/leaderboard?verified_only=false&version=v2.0").json()
    assert lb_v20["total"] == 1
    assert lb_v20["items"][0]["bench_version"] == "v2.0"

    lb_all = client.get("/api/v1/leaderboard?verified_only=false").json()
    assert lb_all["total"] == 2

    # Also test parse_unixnu_repos directly
    parsed = app_auth.parse_unixnu_repos(
        [
            {
                "name": "UniXNU-baldur",
                "full_name": "PiPiGaui/UniXNU-baldur",
                "html_url": "https://github.com/PiPiGaui/UniXNU-baldur",
                "description": "UniXNU-baldur · 联想拯救者 Y700 五代（TB323FU / SM8850P）macOS 移植",
            },
            {
                "name": "UniXNU-Hephaestus",
                "full_name": "PiPiGaui/UniXNU-Hephaestus",
                "html_url": "https://github.com/PiPiGaui/UniXNU-Hephaestus",
                "description": "Core tree",
            },
            {"name": "unrelated-repo", "full_name": "PiPiGaui/unrelated-repo", "description": ""},
        ],
        "PiPiGaui",
    )
    assert len(parsed) == 1
    assert parsed[0]["board"] == "baldur"
    assert parsed[0]["soc_hint"] == "SM8850P"

    # 5. Logout revokes session
    client.post("/auth/logout")
    assert client.get("/auth/me").json()["authenticated"] is False
    assert client.post("/api/v1/bench/start", json={"mode": "overall"}).status_code == 401


def test_soc_resolver_and_missing_metal_penalty() -> None:
    res = resolve_soc(SocResolveRequest(gpu_renderer="ANGLE (Qualcomm, Adreno (TM) 840, OpenGL ES 3.2)"))
    assert res.soc_id == "SM8850"

    res_tm = resolve_soc(SocResolveRequest(gpu_renderer="Adreno™ 840"))
    assert res_tm.soc_id == "SM8850"

    # Safari on UniXNU macOS masks WebGL renderer to "Apple GPU" (and WebGPU to "adreno adreno ...") -> links UniXNU-baldur
    res_safari = resolve_soc(
        SocResolveRequest(
            gpu_renderer="Apple GPU / adreno adreno adreno adreno",
            os_family="macOS",
            board_hint="baldur",
            soc_hint="SM8850P",
        )
    )
    assert res_safari.soc_id == "SM8850P"
    assert res_safari.board_codename == "baldur"
    assert res_safari.is_unixnu is True
    assert "UniXNU-baldur" in res_safari.method

    # Windows/Other PC must NOT be misidentified as baldur even if user owns UniXNU-baldur
    res_win = resolve_soc(
        SocResolveRequest(
            gpu_renderer="ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11)",
            os_family="Other",
            board_hint="baldur",
            soc_hint="SM8850P",
        )
    )
    assert res_win.soc_id == "UNKNOWN"

    # Raw macOS `ioreg -rd1 -c IOPlatformExpertDevice` paste -> exact High-confidence IODeviceTree detection
    res_ioreg = resolve_soc(
        SocResolveRequest(
            ioreg_text='"model" = <"Mac17,11">\n"compatible" = <"Mac17,11","lenovo,baldur","qcom,sm8850">',
            gpu_renderer="Apple GPU",
            os_family="macOS",
        )
    )
    assert res_ioreg.soc_id == "SM8850P"
    assert res_ioreg.confidence == "high"
    assert res_ioreg.spoofed_apple_board == "Mac17,11"
    assert res_ioreg.board_codename == "baldur"

    # Android/Chrome model token fallback (TB323FU -> baldur -> SM8850P)
    res_model = resolve_soc(SocResolveRequest(ua_model="TB323FU", os_family="Other"))
    assert res_model.soc_id == "SM8850P"
    assert res_model.board_codename == "baldur"

    # Stock Apple Silicon Mac (AGXMetalG16X -> Apple M4 Max, is_unixnu=False)
    res_mac = resolve_soc(SocResolveRequest(gpu_renderer="AGXMetalG16X", os_family="macOS"))
    assert res_mac.soc_id == "Apple M4 Max"
    assert res_mac.is_unixnu is False

    full = compute_scores(cpu_single=2000, cpu_multi=6000, memory=5000, gpu=8000, cpu_cores=8, gpu_backend="NativeMetal")
    no_metal = compute_scores(cpu_single=2000, cpu_multi=6000, memory=5000, gpu=None, cpu_cores=8, gpu_backend="None")
    assert full.overall and no_metal.overall
    assert no_metal.overall < full.overall * 0.6
    assert no_metal.adaptation_checks["metal"] == "missing"
