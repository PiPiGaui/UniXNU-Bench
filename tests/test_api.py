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

    # 3. Valid callback creates session cookie
    cb = client.get(f"/auth/github/callback?code=valid_gh_code&state={state}", follow_redirects=False)
    assert cb.status_code == 302
    assert "uxb_session" in cb.cookies

    me = client.get("/auth/me").json()
    assert me["authenticated"] is True
    assert me["user"]["login"] == "PiPiGaui"

    # 4. Authorized to start benchmark & submit real score
    start = client.post("/api/v1/bench/start", json={"mode": "overall"})
    assert start.status_code == 200
    assert start.json()["authorized"] is True

    created = client.post(
        "/api/v1/submissions",
        json={
            "schema_version": "1.0",
            "mode": "overall",
            "client_version": "web-2.0",
            "os": {"family": "macOS", "version": "27.3", "page_size_bytes": 4096},
            "hardware": {
                "dt_compatible": ["K114cAP", "lenovo,baldur", "qcom,sm8850"],
                "cpu_cores": 8,
                "ram_mb": 16384,
                "gpu_name": "Adreno 840v2",
                "gpu_backend": "NativeMetal",
                "isa_features": ["neon", "dotprod", "i8mm", "bf16", "aes", "sha3"],
            },
            "scores": {"cpu_single": 3380, "cpu_multi": 10620, "memory": 8420, "gpu": 14250},
        },
    )
    assert created.status_code == 201
    run = created.json()
    assert run["soc"]["id"] == "SM8850P"
    assert run["author"]["login"] == "PiPiGaui"
    assert run["author"]["board_repo"] == "PiPiGaui/UniXNU-baldur"
    assert run["author"]["adapted_board"] == "baldur"
    assert run["adaptation"]["checks"]["metal"] == "ok"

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

    # Safari on UniXNU macOS masks WebGL renderer to "Apple GPU" -> links logged-in UniXNU-baldur repo
    res_safari = resolve_soc(
        SocResolveRequest(
            gpu_renderer="Apple GPU",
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

    full = compute_scores(cpu_single=2000, cpu_multi=6000, memory=5000, gpu=8000, cpu_cores=8, gpu_backend="NativeMetal")
    no_metal = compute_scores(cpu_single=2000, cpu_multi=6000, memory=5000, gpu=None, cpu_cores=8, gpu_backend="None")
    assert full.overall and no_metal.overall
    assert no_metal.overall < full.overall * 0.6
    assert no_metal.adaptation_checks["metal"] == "missing"
