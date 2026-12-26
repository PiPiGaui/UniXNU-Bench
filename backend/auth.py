"""GitHub OAuth2 authentication, UniXNU-xxxx repo auto-discovery, and SQLite session store."""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlencode

import httpx
from fastapi import HTTPException, Request, status

from .config import settings
from .database import Database
from .soc_resolver import get_catalog

GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize"
GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token"
GITHUB_USER_API_URL = "https://api.github.com/user"
GITHUB_USER_REPOS_URL = "https://api.github.com/users/{login}/repos"

UNIXNU_BOARD_REPO_RE = re.compile(r"^unixnu[-_]([a-z0-9][a-z0-9._-]{0,48})$", re.I)
NON_BOARD_SUFFIXES = {"bench", "docs", "tools", "common", "hephaestus", "kernel", "scripts"}
DESC_SOC_RE = re.compile(r"\b(SM\d{4}[A-Z0-9\-]*|SDM\d{3,4}|MSM\d{4}|MT\d{4}|GS\d{3}|Exynos\s*\d{4}|UMS\d{3,4})\b", re.I)


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _hash_token(raw: str) -> str:
    return hmac.new(settings.session_secret.encode("utf-8"), raw.encode("utf-8"), hashlib.sha256).hexdigest()


def get_base_prefix(request: Request) -> str:
    hdr = (request.headers.get("x-forwarded-prefix") or "").strip().rstrip("/")
    return hdr or settings.base_path


def build_callback_url(request: Request) -> str:
    if settings.github_callback_url:
        return settings.github_callback_url
    scheme = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    prefix = get_base_prefix(request)
    return f"{scheme}://{host}{prefix}/auth/github/callback"


def parse_unixnu_repos(raw_repos: list[dict[str, Any]], login: str) -> list[dict[str, str]]:
    """Extract UniXNU-<board> adapted repositories from a GitHub user's repos list."""
    catalog = get_catalog()
    login_low = login.lower()

    # Also collect any repos in UniXNU/devices.toml owned by this user
    catalog_by_repo: dict[str, dict[str, Any]] = {}
    for dev in catalog.devices_list:
        for repo in dev.get("repositories", []):
            if repo.lower().startswith(f"{login_low}/"):
                catalog_by_repo[repo.lower()] = dev

    found: list[dict[str, str]] = []
    seen: set[str] = set()

    for r in raw_repos:
        name = str(r.get("name") or "").strip()
        full_name = str(r.get("full_name") or f"{login}/{name}").strip()
        full_low = full_name.lower()
        if not name or full_low in seen:
            continue

        desc = str(r.get("description") or "").strip()
        html_url = str(r.get("html_url") or f"https://github.com/{full_name}").strip()

        board = ""
        soc_hint = ""
        if full_low in catalog_by_repo:
            dev = catalog_by_repo[full_low]
            board = str(dev.get("board") or "")
            soc_hint = str(dev.get("soc") or "")
        else:
            m = UNIXNU_BOARD_REPO_RE.match(name)
            if not m:
                continue
            cand = m.group(1).strip().lower()
            if cand in NON_BOARD_SUFFIXES or any(cand.endswith(f"-{s}") for s in NON_BOARD_SUFFIXES):
                continue
            board = cand
            if board in catalog.devices_by_board:
                soc_hint = str(catalog.devices_by_board[board].get("soc") or "")

        if not soc_hint and desc:
            ms = DESC_SOC_RE.search(desc)
            if ms:
                soc_hint = ms.group(1).replace(" ", "").upper()

        seen.add(full_low)
        found.append(
            {
                "repo": full_name,
                "repo_name": name,
                "board": board,
                "url": html_url,
                "description": desc[:180],
                "soc_hint": soc_hint,
            }
        )

    # Include catalog entries owned by this user even if not in the top page of repos
    for repo_low, dev in catalog_by_repo.items():
        if repo_low in seen:
            continue
        full_name = next((rp for rp in dev.get("repositories", []) if rp.lower() == repo_low), repo_low)
        name = full_name.split("/", 1)[-1]
        found.append(
            {
                "repo": full_name,
                "repo_name": name,
                "board": str(dev.get("board") or name),
                "url": f"https://github.com/{full_name}",
                "description": str(dev.get("title_zh") or dev.get("title") or ""),
                "soc_hint": str(dev.get("soc") or ""),
            }
        )

    return found[:12]


async def discover_unixnu_repos(
    login: str,
    access_token: str | None = None,
    *,
    client: httpx.AsyncClient | None = None,
) -> list[dict[str, str]]:
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "UniXNU-Bench",
    }
    if access_token:
        headers["Authorization"] = f"Bearer {access_token}"

    url = GITHUB_USER_REPOS_URL.format(login=login)
    params = {"per_page": 100, "sort": "pushed", "type": "owner"}
    try:
        if client is not None:
            resp = await client.get(url, headers=headers, params=params)
        else:
            async with httpx.AsyncClient(timeout=12.0) as own_client:
                resp = await own_client.get(url, headers=headers, params=params)
        if resp.status_code == 200 and isinstance(resp.json(), list):
            return parse_unixnu_repos(resp.json(), login)
    except Exception:
        pass
    # Fallback to UniXNU/devices.toml catalog match only
    return parse_unixnu_repos([], login)


def create_oauth_login_url(db: Database, request: Request) -> str:
    if not settings.oauth_configured:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="GitHub OAuth is not configured on this server (set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET).",
        )
    state = secrets.token_urlsafe(32)
    expires_at = (_now_utc() + timedelta(minutes=10)).isoformat()
    db.save_oauth_state(state, expires_at)

    params = {
        "client_id": settings.github_client_id,
        "redirect_uri": build_callback_url(request),
        "scope": "read:user",
        "state": state,
    }
    return f"{GITHUB_AUTHORIZE_URL}?{urlencode(params)}"


async def exchange_code_for_github_user(code: str, callback_url: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=15.0) as client:
        token_resp = await client.post(
            GITHUB_TOKEN_URL,
            headers={"Accept": "application/json"},
            data={
                "client_id": settings.github_client_id,
                "client_secret": settings.github_client_secret,
                "code": code,
                "redirect_uri": callback_url,
            },
        )
        token_resp.raise_for_status()
        token_data = token_resp.json()
        access_token = token_data.get("access_token")
        if not access_token:
            err = token_data.get("error_description") or token_data.get("error") or "OAuth token exchange failed"
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(err))

        return await fetch_github_user(access_token, client=client)


async def fetch_github_user(access_token: str, *, client: httpx.AsyncClient | None = None) -> dict[str, Any]:
    headers = {
        "Authorization": f"Bearer {access_token}",
        "Accept": "application/vnd.github+json",
        "User-Agent": "UniXNU-Bench",
    }
    if client is not None:
        resp = await client.get(GITHUB_USER_API_URL, headers=headers)
        own = None
    else:
        own = httpx.AsyncClient(timeout=15.0)
        resp = await own.get(GITHUB_USER_API_URL, headers=headers)

    try:
        if resp.status_code != 200:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid GitHub access token")
        data = resp.json()
        if not data.get("id") or not data.get("login"):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Incomplete GitHub user profile")
        login = str(data["login"])
        unixnu_repos = await discover_unixnu_repos(login, access_token, client=client or own)
        return {
            "github_id": int(data["id"]),
            "login": login,
            "name": str(data.get("name") or login),
            "avatar_url": str(data.get("avatar_url") or ""),
            "profile_url": str(data.get("html_url") or f"https://github.com/{login}"),
            "account_created_at": str(data.get("created_at") or ""),
            "unixnu_repos": unixnu_repos,
        }
    finally:
        if own is not None:
            await own.aclose()


def create_user_session(db: Database, user: dict[str, Any]) -> str:
    raw_token = secrets.token_urlsafe(36)
    token_hash = _hash_token(raw_token)
    expires_at = (_now_utc() + timedelta(seconds=settings.session_ttl_seconds)).isoformat()
    db.save_session(token_hash=token_hash, user=user, expires_at=expires_at)
    return raw_token


def get_session_token_hash(request: Request) -> str:
    raw_token = request.cookies.get(settings.session_cookie_name)
    if not raw_token:
        return ""
    return _hash_token(raw_token)


def get_browser_ua_hash(request: Request) -> str:
    ua = (request.headers.get("user-agent") or "").strip()
    return hashlib.sha256(ua.encode("utf-8")).hexdigest()[:24] if ua else ""


def _is_trusted_proxy(ip_str: str) -> bool:
    if not ip_str or not settings.trusted_proxies:
        return False
    try:
        addr = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    for entry in settings.trusted_proxies:
        try:
            if "/" in entry:
                if addr in ipaddress.ip_network(entry, strict=False):
                    return True
            elif addr == ipaddress.ip_address(entry):
                return True
        except ValueError:
            continue
    return False


def get_client_ip(request: Request) -> str:
    peer = (request.client.host if request.client else "").strip()
    if _is_trusted_proxy(peer):
        xff = (request.headers.get("x-forwarded-for") or "").strip()
        if xff:
            # Walk right-to-left skipping trusted proxies to avoid spoofed leftmost entries.
            for part in reversed([p.strip() for p in xff.split(",") if p.strip()]):
                if not _is_trusted_proxy(part):
                    return part[:64]
        xri = (request.headers.get("x-real-ip") or "").strip()
        if xri:
            return xri[:64]
    return peer[:64]


def get_session_user(db: Database, request: Request) -> dict[str, Any] | None:
    raw_token = request.cookies.get(settings.session_cookie_name)
    if not raw_token:
        return None
    token_hash = _hash_token(raw_token)
    return db.get_valid_session(token_hash)


def renew_session(db: Database, request: Request) -> str | None:
    raw_token = request.cookies.get(settings.session_cookie_name)
    if not raw_token:
        return None
    token_hash = _hash_token(raw_token)
    new_expires = (_now_utc() + timedelta(seconds=settings.session_ttl_seconds)).isoformat()
    db.touch_session(token_hash, new_expires)
    return raw_token


def revoke_session(db: Database, request: Request) -> None:
    raw_token = request.cookies.get(settings.session_cookie_name)
    if not raw_token:
        return
    db.delete_session(_hash_token(raw_token))


async def require_github_user(db: Database, request: Request) -> dict[str, Any]:
    """Authenticate either via GitHub OAuth session cookie OR GitHub Bearer token (for native CLI)."""
    user = get_session_user(db, request)
    if not user:
        auth_header = request.headers.get("authorization", "")
        if auth_header.lower().startswith("bearer "):
            token = auth_header.split(" ", 1)[1].strip()
            if token:
                user = await fetch_github_user(token)

    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="GitHub sign-in is required before running or submitting benchmarks.",
        )

    ban = db.get_ban(int(user["github_id"]))
    if ban:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"GitHub account @{user['login']} is suspended: {ban['reason'] or 'policy violation'}",
        )
    return user
