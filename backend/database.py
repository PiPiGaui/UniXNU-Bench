"""SQLite3 (WAL) database layer for UniXNU-Bench (real verified submissions + GitHub OAuth sessions)."""

from __future__ import annotations

import json
import secrets
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator

from .config import settings
from .models import SocResolveRequest, SubmissionCreate
from .scoring import compute_scores
from .soc_resolver import resolve_soc

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS submissions (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    run_mode TEXT NOT NULL DEFAULT 'overall',
    submitter TEXT NOT NULL,
    github_id INTEGER NOT NULL DEFAULT 0,
    github_login TEXT NOT NULL DEFAULT '',
    github_avatar TEXT NOT NULL DEFAULT '',
    github_url TEXT NOT NULL DEFAULT '',
    board_repo TEXT NOT NULL DEFAULT '',
    board_repo_url TEXT NOT NULL DEFAULT '',
    adapted_board TEXT NOT NULL DEFAULT '',
    client_version TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',

    os_family TEXT NOT NULL,
    os_version TEXT NOT NULL,
    os_build TEXT NOT NULL DEFAULT '',
    kernel_version TEXT NOT NULL DEFAULT '',
    page_size_bytes INTEGER NOT NULL DEFAULT 4096,
    spoofed_model TEXT NOT NULL DEFAULT '',

    soc_id TEXT NOT NULL,
    soc_name TEXT NOT NULL,
    soc_name_zh TEXT NOT NULL,
    soc_vendor TEXT NOT NULL,
    board_codename TEXT NOT NULL,
    device_name TEXT NOT NULL,
    device_name_zh TEXT NOT NULL,
    spoofed_apple_board TEXT NOT NULL DEFAULT '',
    is_unixnu INTEGER NOT NULL DEFAULT 1,
    soc_confidence TEXT NOT NULL,
    soc_method TEXT NOT NULL,
    isa_check TEXT NOT NULL DEFAULT 'unverified',

    cpu_cores INTEGER NOT NULL,
    ram_mb INTEGER NOT NULL,
    gpu_name TEXT NOT NULL DEFAULT '',
    gpu_backend TEXT NOT NULL DEFAULT 'None',

    cpu_single INTEGER,
    cpu_multi INTEGER,
    memory_score INTEGER,
    gpu_score INTEGER,
    overall_score INTEGER,
    overall_compute INTEGER,
    has_gpu INTEGER NOT NULL DEFAULT 0,
    adaptation_score INTEGER NOT NULL DEFAULT 85,
    adaptation_json TEXT NOT NULL DEFAULT '{}',

    hardware_json TEXT NOT NULL,
    subtests_json TEXT NOT NULL,
    resolution_json TEXT NOT NULL,
    warnings_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_states (
    state TEXT PRIMARY KEY,
    expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    github_id INTEGER NOT NULL,
    login TEXT NOT NULL,
    name TEXT NOT NULL,
    avatar_url TEXT NOT NULL,
    profile_url TEXT NOT NULL,
    unixnu_repos_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bench_tickets (
    ticket TEXT PRIMARY KEY,
    github_id INTEGER NOT NULL,
    mode TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sub_overall ON submissions(overall_score DESC);
CREATE INDEX IF NOT EXISTS idx_sub_single ON submissions(cpu_single DESC);
CREATE INDEX IF NOT EXISTS idx_sub_multi ON submissions(cpu_multi DESC);
CREATE INDEX IF NOT EXISTS idx_sub_memory ON submissions(memory_score DESC);
CREATE INDEX IF NOT EXISTS idx_sub_gpu ON submissions(gpu_score DESC);
CREATE INDEX IF NOT EXISTS idx_sub_soc ON submissions(soc_id);
CREATE INDEX IF NOT EXISTS idx_sub_os ON submissions(os_family);
CREATE INDEX IF NOT EXISTS idx_sub_created ON submissions(created_at DESC);
"""

SORT_COLUMNS = {
    "overall": "overall_score",
    "cpu_single": "cpu_single",
    "cpu_multi": "cpu_multi",
    "memory": "memory_score",
    "gpu": "gpu_score",
    "newest": "created_at",
}


class Database:
    def __init__(self, db_path: Path | None = None) -> None:
        self.db_path = db_path or settings.db_path

    def init(self) -> None:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as conn:
            conn.executescript(SCHEMA_SQL)
            sub_cols = {row["name"] for row in conn.execute("PRAGMA table_info(submissions)").fetchall()}
            if "board_repo" not in sub_cols:
                conn.execute("ALTER TABLE submissions ADD COLUMN board_repo TEXT NOT NULL DEFAULT ''")
            if "board_repo_url" not in sub_cols:
                conn.execute("ALTER TABLE submissions ADD COLUMN board_repo_url TEXT NOT NULL DEFAULT ''")
            if "adapted_board" not in sub_cols:
                conn.execute("ALTER TABLE submissions ADD COLUMN adapted_board TEXT NOT NULL DEFAULT ''")
            ses_cols = {row["name"] for row in conn.execute("PRAGMA table_info(sessions)").fetchall()}
            if "unixnu_repos_json" not in ses_cols:
                conn.execute("ALTER TABLE sessions ADD COLUMN unixnu_repos_json TEXT NOT NULL DEFAULT '[]'")

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path), timeout=15.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    # ---- OAuth State, Sessions & Benchmark Tickets ----
    def save_oauth_state(self, state: str, expires_at: str) -> None:
        now = datetime.now(timezone.utc).isoformat()
        with self.connect() as conn:
            conn.execute("DELETE FROM oauth_states WHERE expires_at < ?", (now,))
            conn.execute("INSERT INTO oauth_states (state, expires_at) VALUES (?, ?)", (state, expires_at))

    def consume_oauth_state(self, state: str) -> bool:
        now = datetime.now(timezone.utc).isoformat()
        with self.connect() as conn:
            row = conn.execute(
                "SELECT state FROM oauth_states WHERE state = ? AND expires_at >= ?",
                (state, now),
            ).fetchone()
            conn.execute("DELETE FROM oauth_states WHERE state = ? OR expires_at < ?", (state, now))
            return row is not None

    def save_session(self, *, token_hash: str, user: dict[str, Any], expires_at: str) -> None:
        now = datetime.now(timezone.utc).isoformat()
        repos_json = json.dumps(user.get("unixnu_repos") or [], ensure_ascii=False)
        with self.connect() as conn:
            conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now,))
            conn.execute(
                """
                INSERT OR REPLACE INTO sessions (
                    token_hash, github_id, login, name, avatar_url, profile_url, unixnu_repos_json, created_at, expires_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    token_hash,
                    user["github_id"],
                    user["login"],
                    user["name"],
                    user["avatar_url"],
                    user["profile_url"],
                    repos_json,
                    now,
                    expires_at,
                ),
            )

    def get_valid_session(self, token_hash: str) -> dict[str, Any] | None:
        now = datetime.now(timezone.utc).isoformat()
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM sessions WHERE token_hash = ? AND expires_at >= ?",
                (token_hash, now),
            ).fetchone()
            if not row:
                return None
            return {
                "github_id": int(row["github_id"]),
                "login": row["login"],
                "name": row["name"],
                "avatar_url": row["avatar_url"],
                "profile_url": row["profile_url"],
                "unixnu_repos": json.loads(row["unixnu_repos_json"] or "[]"),
            }

    def delete_session(self, token_hash: str) -> None:
        with self.connect() as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))

    def issue_bench_ticket(self, github_id: int, mode: str) -> dict[str, str]:
        now = datetime.now(timezone.utc)
        ticket = f"tkt_{secrets.token_urlsafe(18)}"
        expires = (now + timedelta(minutes=15)).isoformat()
        with self.connect() as conn:
            conn.execute("DELETE FROM bench_tickets WHERE expires_at < ?", (now.isoformat(),))
            conn.execute(
                "INSERT INTO bench_tickets (ticket, github_id, mode, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
                (ticket, github_id, mode, now.isoformat(), expires),
            )
        return {"ticket": ticket, "expires_at": expires, "mode": mode}

    # ---- Submissions ----
    def count_submissions(self) -> int:
        with self.connect() as conn:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM submissions").fetchone()
            return int(row["cnt"]) if row else 0

    def insert_submission(
        self,
        payload: SubmissionCreate,
        *,
        github_user: dict[str, Any],
        custom_id: str | None = None,
        created_at: str | None = None,
    ) -> dict[str, Any]:
        gh_login = str(github_user["login"])
        gh_id = int(github_user["github_id"])
        gh_avatar = str(github_user.get("avatar_url") or "")
        gh_url = str(github_user.get("profile_url") or f"https://github.com/{gh_login}")

        # Pre-match user's adapted UniXNU-xxxx repository so Safari-masked Apple OS runs can resolve cleanly
        user_repos: list[dict[str, Any]] = list(github_user.get("unixnu_repos") or [])
        chosen_repo_obj: dict[str, Any] | None = None
        req_repo = payload.board_repo.strip().lower()
        if req_repo:
            chosen_repo_obj = next(
                (r for r in user_repos if r.get("repo", "").lower() == req_repo or r.get("repo_name", "").lower() == req_repo),
                None,
            )
        if not chosen_repo_obj and payload.board_name.strip():
            req_board = payload.board_name.strip().lower()
            chosen_repo_obj = next((r for r in user_repos if r.get("board", "").lower() == req_board), None)
        if not chosen_repo_obj and user_repos:
            chosen_repo_obj = user_repos[0]

        resolution = resolve_soc(
            SocResolveRequest(
                dt_compatible=payload.hardware.dt_compatible,
                dt_model=payload.hardware.dt_model,
                ioreg_text=payload.hardware.ioreg_text,
                cpu_compatibles=payload.hardware.cpu_compatibles,
                arm_io_compatibles=payload.hardware.arm_io_compatibles,
                midr_el1=payload.hardware.midr_el1,
                isa_features=payload.hardware.isa_features,
                gpu_renderer=payload.hardware.gpu_renderer,
                gpu_name=payload.hardware.gpu_name,
                user_agent=payload.hardware.user_agent,
                ua_model=payload.hardware.ua_model,
                os_family=payload.os.family,
                board_hint=str(chosen_repo_obj.get("board") or "") if chosen_repo_obj else payload.board_name.strip(),
                soc_hint=str(chosen_repo_obj.get("soc_hint") or "") if chosen_repo_obj else "",
                kernel_version=payload.os.kernel_version,
                page_size_bytes=payload.os.page_size_bytes,
                claimed_soc=payload.hardware.claimed_soc,
                claimed_device=payload.hardware.claimed_device,
            )
        )
        subtests_dict = {k: v.model_dump() for k, v in payload.scores.subtests.items()}
        computed = compute_scores(
            cpu_single=payload.scores.cpu_single,
            cpu_multi=payload.scores.cpu_multi,
            memory=payload.scores.memory,
            gpu=payload.scores.gpu,
            cpu_cores=payload.hardware.cpu_cores,
            gpu_backend=payload.hardware.gpu_backend,
            gpu_name=payload.hardware.gpu_name or payload.hardware.gpu_renderer,
            capabilities=payload.hardware.capabilities,
            subtests=subtests_dict,
        )

        all_warnings = list(dict.fromkeys([*resolution.warnings, *computed.warnings]))
        run_id = custom_id or f"uxb_{secrets.token_hex(5)}"
        timestamp = created_at or datetime.now(timezone.utc).isoformat()
        gpu_name = (
            payload.hardware.gpu_name.strip()
            or payload.hardware.gpu_renderer.strip()
            or (resolution.gpu_hint if computed.has_gpu else "")
        )

        # If IODeviceTree resolved a specific board, prefer the matching user repo
        if resolution.board_codename not in ("", "unknown"):
            exact_repo = next(
                (r for r in user_repos if r.get("board", "").lower() == resolution.board_codename.lower()),
                None,
            )
            if exact_repo:
                chosen_repo_obj = exact_repo

        board_repo = str(chosen_repo_obj["repo"]) if chosen_repo_obj else payload.board_repo.strip()
        board_repo_url = (
            str(chosen_repo_obj["url"])
            if chosen_repo_obj
            else (f"https://github.com/{board_repo}" if "/" in board_repo else "")
        )
        adapted_board = (
            str(chosen_repo_obj["board"])
            if chosen_repo_obj
            else (payload.board_name.strip() or (resolution.board_codename if resolution.board_codename != "unknown" else ""))
        )

        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO submissions (
                    id, created_at, run_mode, submitter, github_id, github_login, github_avatar, github_url,
                    board_repo, board_repo_url, adapted_board,
                    client_version, notes,
                    os_family, os_version, os_build, kernel_version, page_size_bytes, spoofed_model,
                    soc_id, soc_name, soc_name_zh, soc_vendor, board_codename,
                    device_name, device_name_zh, spoofed_apple_board, is_unixnu,
                    soc_confidence, soc_method, isa_check,
                    cpu_cores, ram_mb, gpu_name, gpu_backend,
                    cpu_single, cpu_multi, memory_score, gpu_score,
                    overall_score, overall_compute, has_gpu, adaptation_score, adaptation_json,
                    hardware_json, subtests_json, resolution_json, warnings_json
                ) VALUES (
                    ?, ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?,
                    ?, ?,
                    ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?, ?, ?
                )
                """,
                (
                    run_id,
                    timestamp,
                    payload.mode,
                    gh_login,
                    gh_id,
                    gh_login,
                    gh_avatar,
                    gh_url,
                    board_repo,
                    board_repo_url,
                    adapted_board,
                    payload.client_version.strip(),
                    payload.notes.strip(),
                    payload.os.family,
                    payload.os.version.strip(),
                    payload.os.build.strip(),
                    payload.os.kernel_version.strip(),
                    payload.os.page_size_bytes,
                    payload.os.spoofed_model.strip(),
                    resolution.soc_id,
                    resolution.soc_name,
                    resolution.soc_name_zh,
                    resolution.soc_vendor,
                    resolution.board_codename,
                    resolution.device_name,
                    resolution.device_name_zh,
                    resolution.spoofed_apple_board,
                    1 if resolution.is_unixnu else 0,
                    resolution.confidence,
                    resolution.method,
                    resolution.isa_check,
                    payload.hardware.cpu_cores,
                    payload.hardware.ram_mb,
                    gpu_name,
                    payload.hardware.gpu_backend,
                    payload.scores.cpu_single,
                    payload.scores.cpu_multi,
                    payload.scores.memory,
                    payload.scores.gpu,
                    computed.overall,
                    computed.overall_compute,
                    1 if computed.has_gpu else 0,
                    computed.adaptation_score,
                    json.dumps(computed.adaptation_checks, ensure_ascii=False),
                    json.dumps(payload.hardware.model_dump(), ensure_ascii=False),
                    json.dumps(subtests_dict, ensure_ascii=False),
                    json.dumps(resolution.model_dump(), ensure_ascii=False),
                    json.dumps(all_warnings, ensure_ascii=False),
                ),
            )

        return self.get_submission(run_id)  # type: ignore[return-value]

    @staticmethod
    def _row_to_summary(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "created_at": row["created_at"],
            "mode": row["run_mode"],
            "submitter": row["submitter"],
            "author": {
                "github_id": row["github_id"],
                "login": row["github_login"] or row["submitter"],
                "avatar_url": row["github_avatar"],
                "profile_url": row["github_url"],
                "board_repo": row["board_repo"] if "board_repo" in row.keys() else "",
                "board_repo_url": row["board_repo_url"] if "board_repo_url" in row.keys() else "",
                "adapted_board": row["adapted_board"] if "adapted_board" in row.keys() else "",
            },
            "client_version": row["client_version"],
            "notes": row["notes"],
            "os": {
                "family": row["os_family"],
                "version": row["os_version"],
                "build": row["os_build"],
                "page_size_bytes": row["page_size_bytes"],
                "spoofed_model": row["spoofed_model"],
            },
            "soc": {
                "id": row["soc_id"],
                "name": row["soc_name"],
                "name_zh": row["soc_name_zh"],
                "vendor": row["soc_vendor"],
                "confidence": row["soc_confidence"],
                "method": row["soc_method"],
                "isa_check": row["isa_check"],
                "is_unixnu": bool(row["is_unixnu"]),
            },
            "device": {
                "board": row["board_codename"],
                "name": row["device_name"],
                "name_zh": row["device_name_zh"],
                "cpu_cores": row["cpu_cores"],
                "ram_mb": row["ram_mb"],
                "gpu_name": row["gpu_name"],
                "gpu_backend": row["gpu_backend"],
            },
            "scores": {
                "overall": row["overall_score"],
                "overall_compute": row["overall_compute"],
                "cpu_single": row["cpu_single"],
                "cpu_multi": row["cpu_multi"],
                "memory": row["memory_score"],
                "gpu": row["gpu_score"],
                "has_gpu": bool(row["has_gpu"]),
            },
            "adaptation": {
                "score": row["adaptation_score"],
                "checks": json.loads(row["adaptation_json"] or "{}"),
            },
        }

    def get_submission(self, run_id: str) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM submissions WHERE id = ?", (run_id,)).fetchone()
            if not row:
                return None

            percentiles: dict[str, int | None] = {}
            for key, col in (
                ("overall", "overall_score"),
                ("cpu_single", "cpu_single"),
                ("cpu_multi", "cpu_multi"),
                ("memory", "memory_score"),
                ("gpu", "gpu_score"),
            ):
                val = row[col]
                if val is None:
                    percentiles[key] = None
                    continue
                denom = conn.execute(f"SELECT COUNT(*) AS cnt FROM submissions WHERE {col} IS NOT NULL").fetchone()["cnt"]
                lower = conn.execute(
                    f"SELECT COUNT(*) AS cnt FROM submissions WHERE {col} IS NOT NULL AND {col} <= ?",
                    (val,),
                ).fetchone()["cnt"]
                percentiles[key] = int(round((lower / max(denom, 1)) * 100))

        summary = self._row_to_summary(row)
        summary["os"]["kernel_version"] = row["kernel_version"]
        summary["hardware"] = json.loads(row["hardware_json"])
        summary["subtests"] = json.loads(row["subtests_json"])
        summary["resolution"] = json.loads(row["resolution_json"])
        summary["warnings"] = json.loads(row["warnings_json"])
        summary["percentiles"] = percentiles
        return summary

    def query_leaderboard(
        self,
        *,
        category: str = "overall",
        os_family: str | None = None,
        soc_id: str | None = None,
        page_size: int | None = None,
        gpu_backend: str | None = None,
        gpu_only: bool = False,
        q: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        sort_col = SORT_COLUMNS.get(category, "overall_score")
        where: list[str] = []
        params: list[Any] = []

        if category in ("overall", "cpu_single", "cpu_multi", "memory", "gpu"):
            where.append(f"{sort_col} IS NOT NULL")
        if os_family and os_family != "all":
            where.append("os_family = ?")
            params.append(os_family)
        if soc_id and soc_id != "all":
            where.append("LOWER(soc_id) = LOWER(?)")
            params.append(soc_id)
        if page_size in (4096, 16384):
            where.append("page_size_bytes = ?")
            params.append(page_size)
        if gpu_backend and gpu_backend != "all":
            where.append("gpu_backend = ?")
            params.append(gpu_backend)
        if gpu_only:
            where.append("gpu_score IS NOT NULL")
        if q and q.strip():
            like = f"%{q.strip().lower()}%"
            where.append(
                "(LOWER(device_name) LIKE ? OR LOWER(device_name_zh) LIKE ? OR "
                "LOWER(board_codename) LIKE ? OR LOWER(adapted_board) LIKE ? OR LOWER(board_repo) LIKE ? OR "
                "LOWER(soc_id) LIKE ? OR LOWER(soc_name) LIKE ? OR LOWER(soc_name_zh) LIKE ? OR "
                "LOWER(github_login) LIKE ? OR LOWER(gpu_name) LIKE ?)"
            )
            params.extend([like] * 10)

        where_sql = f"WHERE {' AND '.join(where)}" if where else ""
        order_sql = f"ORDER BY {sort_col} DESC, COALESCE(overall_score, 0) DESC, created_at DESC"

        with self.connect() as conn:
            total = conn.execute(f"SELECT COUNT(*) AS cnt FROM submissions {where_sql}", params).fetchone()["cnt"]
            max_row = conn.execute(
                f"""
                SELECT
                    MAX(overall_score) AS overall,
                    MAX(cpu_single) AS cpu_single,
                    MAX(cpu_multi) AS cpu_multi,
                    MAX(memory_score) AS memory,
                    MAX(gpu_score) AS gpu
                FROM submissions {where_sql}
                """,
                params,
            ).fetchone()
            rows = conn.execute(
                f"SELECT * FROM submissions {where_sql} {order_sql} LIMIT ? OFFSET ?",
                [*params, limit, offset],
            ).fetchall()

        items = []
        for idx, row in enumerate(rows, start=offset + 1):
            entry = self._row_to_summary(row)
            entry["rank"] = idx
            items.append(entry)

        return {
            "category": category,
            "total": int(total),
            "limit": limit,
            "offset": offset,
            "max_scores": {
                "overall": max_row["overall"] or 1,
                "cpu_single": max_row["cpu_single"] or 1,
                "cpu_multi": max_row["cpu_multi"] or 1,
                "memory": max_row["memory"] or 1,
                "gpu": max_row["gpu"] or 1,
            },
            "items": items,
        }

    def get_stats(self) -> dict[str, Any]:
        with self.connect() as conn:
            summary = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_runs,
                    COUNT(DISTINCT soc_id) AS benchmarked_socs,
                    COUNT(DISTINCT board_codename) AS benchmarked_boards
                FROM submissions
                """
            ).fetchone()
            champions: dict[str, Any] = {}
            for key, col, extra in (
                ("overall", "overall_score", "WHERE overall_score IS NOT NULL"),
                ("cpu_single", "cpu_single", "WHERE cpu_single IS NOT NULL"),
                ("cpu_multi", "cpu_multi", "WHERE cpu_multi IS NOT NULL"),
                ("memory", "memory_score", "WHERE memory_score IS NOT NULL"),
                ("gpu", "gpu_score", "WHERE gpu_score IS NOT NULL"),
            ):
                top = conn.execute(
                    f"SELECT * FROM submissions {extra} ORDER BY {col} DESC LIMIT 1"
                ).fetchone()
                champions[key] = self._row_to_summary(top) if top else None

        return {
            "total_runs": int(summary["total_runs"] or 0),
            "benchmarked_socs": int(summary["benchmarked_socs"] or 0),
            "benchmarked_boards": int(summary["benchmarked_boards"] or 0),
            "champions": champions,
        }

    def delete_submission(self, run_id: str) -> bool:
        with self.connect() as conn:
            cur = conn.execute("DELETE FROM submissions WHERE id = ?", (run_id,))
            return cur.rowcount > 0
