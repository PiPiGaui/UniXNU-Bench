"""Runtime configuration loaded from environment variables."""

from __future__ import annotations

import logging
import os
import secrets
from dataclasses import dataclass
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
_logger = logging.getLogger("uvicorn.error")


def _load_session_secret() -> str:
    configured = os.getenv("SESSION_SECRET", "").strip()
    if configured:
        return configured
    _logger.warning(
        "SESSION_SECRET is not set; generating an ephemeral secret (sessions reset on restart or across workers)."
    )
    return secrets.token_hex(32)


def _resolve_frontend_dir() -> Path:
    explicit = os.getenv("UNIXNU_BENCH_FRONTEND_DIR", "").strip()
    if explicit:
        return Path(explicit)
    built = ROOT_DIR / "dist" / "frontend"
    if (built / "index.html").exists():
        return built
    return ROOT_DIR / "frontend"


@dataclass(frozen=True)
class Settings:
    host: str = os.getenv("UNIXNU_BENCH_HOST", "0.0.0.0")
    port: int = int(os.getenv("UNIXNU_BENCH_PORT", "8000"))
    db_path: Path = Path(
        os.getenv("UNIXNU_BENCH_DB_PATH", str(ROOT_DIR / "data" / "unixnu_bench.db"))
    )
    admin_token: str = os.getenv("UNIXNU_BENCH_ADMIN_TOKEN", "").strip()
    trusted_proxies: tuple[str, ...] = tuple(
        item.strip()
        for item in os.getenv("UNIXNU_BENCH_TRUSTED_PROXIES", "").split(",")
        if item.strip()
    )
    cors_origins: tuple[str, ...] = tuple(
        item.strip()
        for item in os.getenv("UNIXNU_BENCH_CORS_ORIGINS", "*").split(",")
        if item.strip()
    )

    # Subpath prefix when deployed behind reverse proxy (e.g. /test)
    base_path: str = os.getenv("UNIXNU_BENCH_BASE_PATH", "").strip().rstrip("/")

    # GitHub OAuth App settings (required to sign in and run/submit benchmarks)
    github_client_id: str = os.getenv("GITHUB_CLIENT_ID", "").strip()
    github_client_secret: str = os.getenv("GITHUB_CLIENT_SECRET", "").strip()
    github_callback_url: str = os.getenv("GITHUB_CALLBACK_URL", "").strip()
    session_secret: str = _load_session_secret()
    session_cookie_name: str = "uxb_session"
    session_ttl_seconds: int = 30 * 24 * 3600
    bench_version: str = "v2.3"

    soc_db_dir: Path = ROOT_DIR / "soc-db"
    frontend_dir: Path = _resolve_frontend_dir()

    @property
    def oauth_configured(self) -> bool:
        return bool(self.github_client_id and self.github_client_secret)


settings = Settings()
