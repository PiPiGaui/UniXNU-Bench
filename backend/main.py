"""FastAPI application for UniXNU-Bench (GitHub OAuth gated benchmarks + public leaderboard)."""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Header, HTTPException, Query, Request, Response, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import auth
from .config import settings
from .database import Database
from .models import RunMode, SocResolution, SocResolveRequest, SubmissionCreate
from .soc_resolver import get_catalog, resolve_soc

logger = logging.getLogger("uvicorn.error")
db = Database()


class BenchStartRequest(BaseModel):
    mode: RunMode = "overall"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    db.init()
    yield


app = FastAPI(
    title="UniXNU-Bench API",
    description=(
        "Open-source hardware benchmark & leaderboard for UniXNU "
        "(macOS, iPadOS, iOS on ARM64 hardware). GitHub OAuth required to run and submit benchmarks."
    ),
    version="2.0.0",
    docs_url=None,
    servers=[{"url": settings.base_path or "/"}],
    lifespan=lifespan,
)


@app.get("/docs", include_in_schema=False)
def custom_swagger_ui(request: Request) -> HTMLResponse:
    prefix = auth.get_base_prefix(request)
    return get_swagger_ui_html(openapi_url=f"{prefix}/openapi.json", title="UniXNU-Bench API Docs")

app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.cors_origins) or ["*"],
    allow_credentials=True,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)


# ---- System & Auth ----
@app.get("/healthz", tags=["system"])
def healthz() -> dict[str, Any]:
    return {
        "status": "ok",
        "submissions": db.count_submissions(),
        "oauth_configured": settings.oauth_configured,
    }


@app.get("/auth/me", tags=["auth"])
def auth_me(request: Request) -> dict[str, Any]:
    user = auth.get_session_user(db, request)
    return {
        "authenticated": user is not None,
        "oauth_configured": settings.oauth_configured,
        "callback_url": auth.build_callback_url(request),
        "user": user,
    }


@app.get("/auth/github/login", tags=["auth"])
def auth_github_login(request: Request) -> RedirectResponse:
    url = auth.create_oauth_login_url(db, request)
    return RedirectResponse(url=url, status_code=status.HTTP_302_FOUND)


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
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid or expired OAuth state")

    callback_url = auth.build_callback_url(request)
    user = await auth.exchange_code_for_github_user(code, callback_url)
    raw_session = auth.create_user_session(db, user)

    is_https = (request.headers.get("x-forwarded-proto") or request.url.scheme) == "https"
    resp = RedirectResponse(url=home_url, status_code=status.HTTP_302_FOUND)
    resp.set_cookie(
        key=settings.session_cookie_name,
        value=raw_session,
        max_age=settings.session_ttl_seconds,
        httponly=True,
        samesite="lax",
        secure=is_https,
        path="/",
    )
    return resp


@app.post("/auth/logout", tags=["auth"])
def auth_logout(request: Request, response: Response) -> dict[str, bool]:
    auth.revoke_session(db, request)
    response.delete_cookie(key=settings.session_cookie_name, path="/")
    return {"ok": True}


# ---- Benchmark Gating & Submissions (GitHub OAuth Required) ----
@app.post("/api/v1/bench/start", tags=["benchmark"])
async def api_bench_start(req: BenchStartRequest, request: Request) -> dict[str, Any]:
    user = await auth.require_github_user(db, request)
    ticket_info = db.issue_bench_ticket(user["github_id"], req.mode)
    return {"authorized": True, "user": user, **ticket_info}


@app.post("/api/v1/submissions", status_code=status.HTTP_201_CREATED, tags=["submissions"])
async def api_create_submission(payload: SubmissionCreate, request: Request) -> dict[str, Any]:
    user = await auth.require_github_user(db, request)
    return db.insert_submission(payload, github_user=user)


@app.delete("/api/v1/submissions/{run_id}", tags=["submissions"])
def api_delete_submission(
    run_id: str,
    x_admin_token: str | None = Header(default=None, alias="X-Admin-Token"),
) -> dict[str, Any]:
    if not settings.admin_token:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin deletion is disabled")
    if x_admin_token != settings.admin_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid admin token")
    deleted = db.delete_submission(run_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Benchmark run not found")
    return {"deleted": True, "id": run_id}


# ---- Public Leaderboard, Stats & SoC Catalog ----
@app.get("/api/v1/stats", tags=["leaderboard"])
def api_stats() -> dict[str, Any]:
    stats = db.get_stats()
    catalog = get_catalog()
    stats["catalog"] = {"known_socs": len(catalog.socs), **catalog.devices_meta}
    return stats


@app.get("/api/v1/leaderboard", tags=["leaderboard"])
def api_leaderboard(
    category: str = Query(default="overall", pattern="^(overall|cpu_single|cpu_multi|memory|gpu|newest)$"),
    os_family: str | None = Query(default=None),
    soc: str | None = Query(default=None),
    page_size: int | None = Query(default=None),
    gpu_backend: str | None = Query(default=None),
    gpu_only: bool = Query(default=False),
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    return db.query_leaderboard(
        category=category,
        os_family=os_family,
        soc_id=soc,
        page_size=page_size,
        gpu_backend=gpu_backend,
        gpu_only=gpu_only,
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


@app.get("/", include_in_schema=False)
def serve_index() -> FileResponse:
    index_file: Path = settings.frontend_dir / "index.html"
    if not index_file.exists():
        raise HTTPException(status_code=404, detail="Frontend bundle not found")
    return FileResponse(index_file)
