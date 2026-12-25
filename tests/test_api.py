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
from backend.anticheat import compute_challenge_hash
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
    assert r.json()["current_version"] == "v2.2"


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

    # 2. Start benchmark -> receives nonce & challenge ticket
    start = client.post("/api/v1/bench/start", json={"mode": "overall"}).json()
    ticket = start["ticket"]
    nonce = start["nonce"]
    valid_proof = compute_challenge_hash(nonce, start["challenge_iters"])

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
            "subtests": {
                "cpu_int_sieve": {"score": 50000, "value": 2000.0, "unit": "MOPS"},
                "cpu_fp64_gemm": {"score": 50000, "value": 1.8, "unit": "GFLOPS"},
                "cpu_multi_fp64": {"score": 180000, "value": 12.0, "unit": "GFLOPS (8T)"},
                "mem_seq_read": {"score": 99000, "value": 20.0, "unit": "GB/s"},
                "gpu_shader_fp32": {"score": 180000, "value": 120.0, "unit": "GFLOPS"},
            },
        },
    }

    # 2a. Wall-clock gate rejects instant submission (< 55s)
    r_fast = client.post("/api/v1/submissions", json=base_payload)
    assert r_fast.status_code == 400
    assert "too quickly" in r_fast.json()["detail"].lower()

    # Backdate ticket to simulate honest 100s run
    _clear_rate_limits(app_main.db)
    _backdate_ticket(app_main.db, ticket, seconds_ago=105)

    # 2b. Wrong compute proof checksum is rejected
    r_bad_proof = client.post("/api/v1/submissions", json={**base_payload, "proof_hash": "0" * 64})
    assert r_bad_proof.status_code == 400
    assert "checksum" in r_bad_proof.json()["detail"].lower()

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

    # 3. Physically impossible score gets FLAGGED and kept off public leaderboard until admin approves
    _clear_rate_limits(app_main.db)
    start2 = client.post("/api/v1/bench/start", json={"mode": "overall"}).json()
    t2 = start2["ticket"]
    _backdate_ticket(app_main.db, t2, seconds_ago=105)
    for idx in range(6):
        client.post("/api/v1/bench/heartbeat", json={"ticket": t2, "stage": "cpu_multi", "step_key": f"s_{idx}"})
    flagged_resp = client.post(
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
                "cpu_multi": 95000,  # 95x on 8 cores -> physically impossible!
                "memory": 4000,
                "gpu": 8000,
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


def test_x86_blocked_and_android_arm64_supported(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _login_user(client, monkeypatch)

    # 1. Windows/x86/Desktop GPU blocked on bench/start (403)
    assert (
        client.post(
            "/api/v1/bench/start",
            json={"mode": "overall", "arch": "x86_64"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/v1/bench/start",
            json={"mode": "overall"},
            headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/v1/bench/start",
            json={"mode": "overall", "gpu_renderer": "ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11)"},
        ).status_code
        == 403
    )

    # 2. macOS ARM64 Safari frozen "Intel Mac OS X" UA MUST be allowed (200)
    r_safari = client.post(
        "/api/v1/bench/start",
        json={"mode": "overall", "arch": "arm64", "gpu_renderer": "Apple GPU", "os_family": "macOS"},
        headers={"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15"},
    )
    assert r_safari.status_code == 200

    # 2b. Windows on ARM64 (WoA) with Qualcomm Adreno 732 Direct3D11 MUST be allowed (200)
    r_woa = client.post(
        "/api/v1/bench/start",
        json={
            "mode": "overall",
            "arch": "arm64",
            "gpu_renderer": "ANGLE (Qualcomm, Adreno 732 (0x32333730) Direct3D11 vs_5_0 ps_5_0, D3D11)",
            "os_family": "Other",
        },
        headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0"},
    )
    assert r_woa.status_code == 200

    # 3. x86_64 terminal probe rejected (403)
    ps_x86 = client.post("/api/v1/probe/session").json()
    rep_x86 = client.post(
        f"/api/v1/probe/session/{ps_x86['token']}/report",
        content=b"===ARCH===\nx86_64\n===UNAME===\nLinux host 6.8.0 x86_64 GNU/Linux\n",
        headers={"Content-Type": "text/plain"},
    )
    assert rep_x86.status_code == 403

    # 4. Android ARM64 Termux/ADB probe supported and resolves SM8850P / baldur cleanly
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


def test_soc_resolver_and_missing_metal_penalty() -> None:
    assert resolve_soc(SocResolveRequest(gpu_renderer="ANGLE (Qualcomm, Adreno (TM) 840, OpenGL ES 3.2)")).soc_id == "SM8850"
    assert resolve_soc(SocResolveRequest(gpu_renderer="Adreno™ 840")).soc_id == "SM8850"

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

    res_win = resolve_soc(
        SocResolveRequest(
            gpu_renderer="ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11)",
            os_family="Other",
            board_hint="baldur",
            soc_hint="SM8850P",
        )
    )
    assert res_win.soc_id == "UNKNOWN"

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

    full = compute_scores(cpu_single=2000, cpu_multi=6000, memory=5000, gpu=8000, cpu_cores=8, gpu_backend="NativeMetal")
    no_metal = compute_scores(cpu_single=2000, cpu_multi=6000, memory=5000, gpu=None, cpu_cores=8, gpu_backend="None")
    assert full.overall and no_metal.overall
    assert no_metal.overall < full.overall * 0.6
    assert no_metal.adaptation_checks["metal"] == "missing"
