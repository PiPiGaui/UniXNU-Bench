"""SQLite3 (WAL) database layer for UniXNU-Bench (real verified submissions + GitHub OAuth sessions)."""

from __future__ import annotations

import hmac
import json
import re
import secrets
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator

from .anticheat import (
    CHALLENGE_ITERS,
    MIN_HEARTBEATS,
    MIN_RUN_DURATION_SEC,
    PROOF_VERSION,
    audit_submission_integrity,
    compute_bound_proof_hash,
    compute_challenge_hash,
    server_recompute_scores,
)
from .config import settings
from .models import SocResolveRequest, SubmissionCreate
from .scoring import compute_scores
from .soc_resolver import get_catalog, resolve_soc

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
    extreme_score INTEGER,
    cpu_extreme INTEGER,
    gpu_extreme INTEGER,
    overall_score INTEGER,
    overall_compute INTEGER,
    has_gpu INTEGER NOT NULL DEFAULT 0,
    adaptation_score INTEGER NOT NULL DEFAULT 85,
    adaptation_json TEXT NOT NULL DEFAULT '{}',

    hardware_json TEXT NOT NULL,
    subtests_json TEXT NOT NULL,
    resolution_json TEXT NOT NULL,
    warnings_json TEXT NOT NULL,
    verified_hw INTEGER NOT NULL DEFAULT 0,
    probe_source TEXT NOT NULL DEFAULT 'browser_unverified',
    integrity_status TEXT NOT NULL DEFAULT 'ok',
    integrity_flags_json TEXT NOT NULL DEFAULT '[]',
    run_duration_sec REAL NOT NULL DEFAULT 0,
    is_superseded INTEGER NOT NULL DEFAULT 0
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
    account_created_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bench_tickets (
    ticket TEXT PRIMARY KEY,
    github_id INTEGER NOT NULL,
    github_login TEXT NOT NULL DEFAULT '',
    session_hash TEXT NOT NULL DEFAULT '',
    browser_ua_hash TEXT NOT NULL DEFAULT '',
    client_ip TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL,
    nonce TEXT NOT NULL DEFAULT '',
    challenge_iters INTEGER NOT NULL DEFAULT 3000,
    expected_hash TEXT NOT NULL DEFAULT '',
    proof_version INTEGER NOT NULL DEFAULT 1,
    min_duration_sec REAL NOT NULL DEFAULT 11.0,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    consumed_at TEXT NOT NULL DEFAULT '',
    heartbeats_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS banned_users (
    github_id INTEGER PRIMARY KEY,
    github_login TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '',
    banned_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bucket TEXT NOT NULL,
    actor_key TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_lookup ON rate_events(bucket, actor_key, created_at);

CREATE TABLE IF NOT EXISTS probe_sessions (
    token TEXT PRIMARY KEY,
    github_id INTEGER NOT NULL,
    github_login TEXT NOT NULL,
    session_hash TEXT NOT NULL DEFAULT '',
    browser_ua_hash TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    verified_at TEXT NOT NULL DEFAULT '',
    os_json TEXT NOT NULL DEFAULT '{}',
    hardware_json TEXT NOT NULL DEFAULT '{}',
    resolution_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS device_auth_codes (
    device_code TEXT PRIMARY KEY,
    user_code TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending',
    github_id INTEGER NOT NULL DEFAULT 0,
    github_login TEXT NOT NULL DEFAULT '',
    session_cookie TEXT NOT NULL DEFAULT '',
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
    "extreme": "extreme_score",
    "newest": "created_at",
}


_SAFARI_VER_RE = re.compile(r"Version/(\d+\.\d+(?:\.\d+)?)", re.I)
_ANDROID_FROZEN_UA_RE = re.compile(r"Android\s+10;\s*K\b", re.I)


def _fix_frozen_browser_os_version(os_family: str, os_version: str, user_agent: str, verified_hw: bool) -> str:
    """Correct frozen Safari 26+/27+ (iOS/iPadOS 18_6/18_7, macOS 10_15_7) and Chrome 'Android 10; K' placeholders."""
    ver = str(os_version or "").strip()
    if verified_hw or not user_agent:
        return ver
    if os_family in ("iOS", "iPadOS") and (not ver or ver.startswith(("18.6", "18.7"))):
        m = _SAFARI_VER_RE.search(user_agent)
        if m and int(m.group(1).split(".")[0]) >= 26:
            return m.group(1)
    elif os_family == "macOS" and (not ver or ver == "10.15.7"):
        m = _SAFARI_VER_RE.search(user_agent)
        if m and int(m.group(1).split(".")[0]) >= 26:
            return m.group(1)
    elif os_family == "Android" and ver == "10" and _ANDROID_FROZEN_UA_RE.search(user_agent):
        return ""
    return ver


def normalize_bench_version(client_version: str) -> str:
    raw = (client_version or "").strip()
    if not raw:
        return "v1.0"
    for prefix in ("web-", "native-", "cli-"):
        if raw.lower().startswith(prefix):
            ver = raw[len(prefix):].strip()
            return ver if ver.startswith("v") else f"v{ver}"
    return raw if raw.startswith("v") else f"v{raw}"


def _version_sort_key(client_version: str) -> tuple[int, ...]:
    ver = normalize_bench_version(client_version).lstrip("vV")
    nums = [int(p) for p in re.findall(r"\d+", ver)]
    return tuple(nums) if nums else (0,)


def _dedupe_rows_latest_version(rows: list[sqlite3.Row], sort_col: str, *, include_mode: bool = False) -> list[sqlite3.Row]:
    """Keep only the newest-version (then highest-scoring) row per (user, soc, board, os, verified_hw)."""
    winners: dict[tuple[Any, ...], tuple[tuple[Any, ...], sqlite3.Row]] = {}
    for r in rows:
        board_key = str(r["adapted_board"] or r["board_codename"] or "").strip().lower()
        key: tuple[Any, ...] = (
            int(r["github_id"]),
            str(r["soc_id"] or "").strip().lower(),
            board_key,
            str(r["os_family"] or "").strip().lower(),
            int(r["verified_hw"] or 0),
        )
        if include_mode:
            key = (*key, str(r["run_mode"] or "").strip().lower())
        ver_key = _version_sort_key(str(r["client_version"] or ""))
        if sort_col == "created_at":
            rank_key: tuple[Any, ...] = (ver_key, str(r["created_at"] or ""), int(r["overall_score"] or 0))
        else:
            score_val = r[sort_col]
            rank_key = (
                ver_key,
                float(score_val) if score_val is not None else -1.0,
                float(r["overall_score"] or 0),
                str(r["created_at"] or ""),
            )
        prev = winners.get(key)
        if prev is None or rank_key > prev[0]:
            winners[key] = (rank_key, r)
    deduped = [item[1] for item in winners.values()]
    if sort_col == "created_at":
        deduped.sort(key=lambda r: (str(r["created_at"] or ""), int(r["overall_score"] or 0)), reverse=True)
    else:
        deduped.sort(
            key=lambda r: (
                float(r[sort_col]) if r[sort_col] is not None else -1.0,
                float(r["overall_score"] or 0),
                str(r["created_at"] or ""),
            ),
            reverse=True,
        )
    return deduped


def _row_is_unixnu(row: sqlite3.Row) -> bool:
    if int(row["is_unixnu"] or 0) == 1:
        return True
    try:
        res = json.loads(row["resolution_json"] or "{}")
        return str(res.get("platform_type") or "") == "unixnu"
    except Exception:
        return False


def _row_is_desktop(row: sqlite3.Row) -> bool:
    if int(row["is_unixnu"] or 0) != 0:
        return False
    pt = ""
    try:
        res = json.loads(row["resolution_json"] or "{}")
        pt = str(res.get("platform_type") or "")
    except Exception:
        pt = ""
    if pt in ("hackintosh", "windows_x64", "woa", "linux"):
        return True
    if pt == "apple_stock" and str(row["os_family"] or "") == "macOS":
        return True
    if not pt and str(row["os_family"] or "") in ("macOS", "Windows", "Linux"):
        return True
    return False


class Database:
    def __init__(self, db_path: Path | None = None) -> None:
        self.db_path = db_path or settings.db_path

    def init(self) -> None:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as conn:
            conn.executescript(SCHEMA_SQL)
            def _ensure_col(table: str, col: str, ddl: str) -> None:
                cols = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
                if col not in cols:
                    try:
                        conn.execute(f"ALTER TABLE {table} ADD COLUMN {ddl}")
                    except sqlite3.OperationalError as exc:
                        if "duplicate column name" not in str(exc).lower():
                            raise

            _ensure_col("submissions", "board_repo", "board_repo TEXT NOT NULL DEFAULT ''")
            _ensure_col("submissions", "board_repo_url", "board_repo_url TEXT NOT NULL DEFAULT ''")
            _ensure_col("submissions", "adapted_board", "adapted_board TEXT NOT NULL DEFAULT ''")
            _ensure_col("submissions", "verified_hw", "verified_hw INTEGER NOT NULL DEFAULT 0")
            _ensure_col("submissions", "probe_source", "probe_source TEXT NOT NULL DEFAULT 'browser_unverified'")
            _ensure_col("submissions", "integrity_status", "integrity_status TEXT NOT NULL DEFAULT 'ok'")
            _ensure_col("submissions", "integrity_flags_json", "integrity_flags_json TEXT NOT NULL DEFAULT '[]'")
            _ensure_col("submissions", "run_duration_sec", "run_duration_sec REAL NOT NULL DEFAULT 0")
            _ensure_col("submissions", "is_superseded", "is_superseded INTEGER NOT NULL DEFAULT 0")
            _ensure_col("submissions", "extreme_score", "extreme_score INTEGER")
            _ensure_col("submissions", "cpu_extreme", "cpu_extreme INTEGER")
            _ensure_col("submissions", "gpu_extreme", "gpu_extreme INTEGER")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_sub_verified ON submissions(verified_hw)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_sub_integrity ON submissions(integrity_status, is_superseded)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_sub_extreme ON submissions(extreme_score DESC)")
            _ensure_col("sessions", "unixnu_repos_json", "unixnu_repos_json TEXT NOT NULL DEFAULT '[]'")
            _ensure_col("sessions", "account_created_at", "account_created_at TEXT NOT NULL DEFAULT ''")
            _ensure_col("probe_sessions", "session_hash", "session_hash TEXT NOT NULL DEFAULT ''")
            _ensure_col("probe_sessions", "browser_ua_hash", "browser_ua_hash TEXT NOT NULL DEFAULT ''")
            _ensure_col("bench_tickets", "github_login", "github_login TEXT NOT NULL DEFAULT ''")
            _ensure_col("bench_tickets", "session_hash", "session_hash TEXT NOT NULL DEFAULT ''")
            _ensure_col("bench_tickets", "browser_ua_hash", "browser_ua_hash TEXT NOT NULL DEFAULT ''")
            _ensure_col("bench_tickets", "client_ip", "client_ip TEXT NOT NULL DEFAULT ''")
            _ensure_col("bench_tickets", "nonce", "nonce TEXT NOT NULL DEFAULT ''")
            _ensure_col("bench_tickets", "challenge_iters", "challenge_iters INTEGER NOT NULL DEFAULT 3000")
            _ensure_col("bench_tickets", "expected_hash", "expected_hash TEXT NOT NULL DEFAULT ''")
            _ensure_col("bench_tickets", "proof_version", "proof_version INTEGER NOT NULL DEFAULT 1")
            _ensure_col("bench_tickets", "min_duration_sec", "min_duration_sec REAL NOT NULL DEFAULT 11.0")
            _ensure_col("bench_tickets", "consumed_at", "consumed_at TEXT NOT NULL DEFAULT ''")
            _ensure_col("bench_tickets", "heartbeats_json", "heartbeats_json TEXT NOT NULL DEFAULT '[]'")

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
                    token_hash, github_id, login, name, avatar_url, profile_url, unixnu_repos_json, account_created_at, created_at, expires_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    token_hash,
                    user["github_id"],
                    user["login"],
                    user["name"],
                    user["avatar_url"],
                    user["profile_url"],
                    repos_json,
                    str(user.get("account_created_at") or ""),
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
                "account_created_at": row["account_created_at"] if "account_created_at" in row.keys() else "",
                "unixnu_repos": json.loads(row["unixnu_repos_json"] or "[]"),
            }

    def touch_session(self, token_hash: str, new_expires_at: str) -> None:
        with self.connect() as conn:
            conn.execute(
                "UPDATE sessions SET expires_at = ? WHERE token_hash = ?",
                (new_expires_at, token_hash),
            )

    def delete_session(self, token_hash: str) -> None:
        with self.connect() as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))

    # ---- Device Authorization Flow (Headless Linux / GPU Servers / CLI) ----
    def create_device_auth(self) -> dict[str, Any]:
        now = datetime.now(timezone.utc)
        device_code = f"dev_{secrets.token_urlsafe(20)}"
        alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        raw_u = "".join(secrets.choice(alphabet) for _ in range(8))
        user_code = f"{raw_u[:4]}-{raw_u[4:]}"
        expires_at = (now + timedelta(minutes=10)).isoformat()
        with self.connect() as conn:
            conn.execute("DELETE FROM device_auth_codes WHERE expires_at < ?", (now.isoformat(),))
            conn.execute(
                """
                INSERT INTO device_auth_codes (device_code, user_code, status, created_at, expires_at)
                VALUES (?, ?, 'pending', ?, ?)
                """,
                (device_code, user_code, now.isoformat(), expires_at),
            )
        return {
            "device_code": device_code,
            "user_code": user_code,
            "status": "pending",
            "expires_at": expires_at,
        }

    def approve_device_auth(
        self,
        *,
        user_code: str,
        github_id: int,
        github_login: str,
        session_cookie_value: str,
    ) -> bool:
        now_iso = datetime.now(timezone.utc).isoformat()
        with self.connect() as conn:
            row = conn.execute(
                "SELECT device_code FROM device_auth_codes WHERE user_code = ? AND status = 'pending' AND expires_at >= ?",
                (user_code, now_iso),
            ).fetchone()
            if not row:
                return False
            conn.execute(
                """
                UPDATE device_auth_codes
                SET status = 'approved', github_id = ?, github_login = ?, session_cookie = ?
                WHERE device_code = ?
                """,
                (int(github_id), github_login, session_cookie_value, row["device_code"]),
            )
            return True

    def poll_device_auth(self, device_code: str) -> dict[str, Any] | None:
        now_iso = datetime.now(timezone.utc).isoformat()
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM device_auth_codes WHERE device_code = ? AND expires_at >= ?",
                (device_code, now_iso),
            ).fetchone()
            if not row:
                return None
            if row["status"] == "approved" and row["session_cookie"]:
                out = {
                    "status": "approved",
                    "github_login": row["github_login"],
                    "session_cookie": row["session_cookie"],
                }
                # Single-claim: clear stored raw cookie after server claims it
                conn.execute("DELETE FROM device_auth_codes WHERE device_code = ?", (device_code,))
                return out
            return {"status": row["status"], "user_code": row["user_code"], "expires_at": row["expires_at"]}

    # ---- SQLite Sliding-Window Rate Limiter & Banlist ----
    def check_rate_limit(self, bucket: str, actor_key: str, *, max_hits: int, window_sec: int, record: bool = True) -> tuple[bool, int]:
        if not actor_key:
            return True, 0
        now = datetime.now(timezone.utc)
        cutoff = (now - timedelta(seconds=window_sec)).isoformat()
        stale = (now - timedelta(days=2)).isoformat()
        with self.connect() as conn:
            conn.execute("DELETE FROM rate_events WHERE created_at < ?", (stale,))
            rows = conn.execute(
                "SELECT created_at FROM rate_events WHERE bucket = ? AND actor_key = ? AND created_at >= ? ORDER BY created_at ASC",
                (bucket, actor_key, cutoff),
            ).fetchall()
            if len(rows) >= max_hits:
                oldest = datetime.fromisoformat(rows[0]["created_at"])
                retry = max(1, int((oldest + timedelta(seconds=window_sec) - now).total_seconds()))
                return False, retry
            if record:
                conn.execute(
                    "INSERT INTO rate_events (bucket, actor_key, created_at) VALUES (?, ?, ?)",
                    (bucket, actor_key, now.isoformat()),
                )
        return True, 0

    def get_ban(self, github_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM banned_users WHERE github_id = ?", (int(github_id),)).fetchone()
            return dict(row) if row else None

    def ban_user(self, *, github_id: int, github_login: str = "", reason: str = "", purge_runs: bool = False) -> dict[str, Any]:
        now = datetime.now(timezone.utc).isoformat()
        with self.connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO banned_users (github_id, github_login, reason, banned_at) VALUES (?, ?, ?, ?)",
                (int(github_id), github_login, reason.strip(), now),
            )
            conn.execute("DELETE FROM sessions WHERE github_id = ?", (int(github_id),))
            if purge_runs:
                conn.execute("DELETE FROM submissions WHERE github_id = ?", (int(github_id),))
        return {"banned": True, "github_id": int(github_id), "github_login": github_login, "reason": reason.strip(), "banned_at": now}

    def unban_user(self, github_id: int) -> bool:
        with self.connect() as conn:
            cur = conn.execute("DELETE FROM banned_users WHERE github_id = ?", (int(github_id),))
            return cur.rowcount > 0

    def list_banned_users(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute("SELECT * FROM banned_users ORDER BY banned_at DESC").fetchall()
            return [dict(r) for r in rows]

    # ---- Anti-Cheat Benchmark Tickets (Nonce Challenge + Wall-Clock Gate + Progressive Heartbeats) ----
    def issue_bench_ticket(
        self,
        github_id: int,
        mode: str,
        *,
        github_login: str = "",
        session_hash: str = "",
        browser_ua_hash: str = "",
        client_ip: str = "",
    ) -> dict[str, Any]:
        now = datetime.now(timezone.utc)
        ticket = f"tkt_{secrets.token_urlsafe(18)}"
        nonce = secrets.token_hex(16)
        iters = CHALLENGE_ITERS
        expected_hash = compute_challenge_hash(nonce, iters)
        min_dur = float(MIN_RUN_DURATION_SEC.get(mode, 12.0))
        expires = (now + timedelta(minutes=15)).isoformat()
        with self.connect() as conn:
            conn.execute("DELETE FROM bench_tickets WHERE expires_at < ?", (now.isoformat(),))
            conn.execute(
                """
                INSERT INTO bench_tickets (
                    ticket, github_id, github_login, session_hash, browser_ua_hash, client_ip,
                    mode, nonce, challenge_iters, expected_hash, proof_version, min_duration_sec,
                    created_at, expires_at, consumed_at, heartbeats_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '[]')
                """,
                (
                    ticket, github_id, github_login, session_hash, browser_ua_hash, client_ip,
                    mode, nonce, iters, expected_hash, PROOF_VERSION, min_dur,
                    now.isoformat(), expires,
                ),
            )
        return {
            "ticket": ticket,
            "nonce": nonce,
            "challenge_iters": iters,
            "proof_version": PROOF_VERSION,
            "min_duration_sec": min_dur,
            "expires_at": expires,
            "mode": mode,
        }

    def record_bench_heartbeat(
        self,
        *,
        ticket: str,
        github_id: int,
        session_hash: str = "",
        browser_ua_hash: str = "",
        stage: str,
        step_key: str,
    ) -> dict[str, Any] | None:
        now = datetime.now(timezone.utc)
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM bench_tickets WHERE ticket = ? AND consumed_at = '' AND expires_at >= ?",
                (ticket, now.isoformat()),
            ).fetchone()
            if not row or int(row["github_id"]) != int(github_id):
                return None
            if session_hash and row["session_hash"] and row["session_hash"] != session_hash:
                return None
            if browser_ua_hash and row["browser_ua_hash"] and row["browser_ua_hash"] != browser_ua_hash:
                return None
            hbs = json.loads(row["heartbeats_json"] or "[]")
            if len(hbs) < 40:
                hbs.append({"ts": now.isoformat(), "stage": stage[:24], "step": step_key[:40]})
                conn.execute(
                    "UPDATE bench_tickets SET heartbeats_json = ? WHERE ticket = ?",
                    (json.dumps(hbs), ticket),
                )
            return {"ok": True, "heartbeats": len(hbs)}

    def verify_and_consume_bench_ticket(
        self,
        *,
        ticket: str,
        github_id: int,
        mode: str,
        proof_hash: str,
        subtests: dict[str, Any] | None = None,
        session_hash: str = "",
        browser_ua_hash: str = "",
    ) -> float:
        now = datetime.now(timezone.utc)
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM bench_tickets WHERE ticket = ?",
                (ticket,),
            ).fetchone()
            if not row:
                raise ValueError("Missing or invalid benchmark session ticket — please start the benchmark from the page.")
            if row["consumed_at"]:
                raise ValueError("Benchmark ticket was already used (single-use anti-replay).")
            if row["expires_at"] < now.isoformat():
                raise ValueError("Benchmark ticket expired (> 15 min) — please run again.")
            if int(row["github_id"]) != int(github_id):
                raise ValueError("Benchmark ticket belongs to a different GitHub user.")
            if row["mode"] != mode:
                raise ValueError("Benchmark mode does not match the issued session ticket.")
            if session_hash and row["session_hash"] and row["session_hash"] != session_hash:
                raise ValueError("Benchmark ticket belongs to a different browser session.")
            if browser_ua_hash and row["browser_ua_hash"] and row["browser_ua_hash"] != browser_ua_hash:
                raise ValueError("Benchmark ticket belongs to a different browser User-Agent.")

            created = datetime.fromisoformat(row["created_at"])
            elapsed_sec = max(0.0, (now - created).total_seconds())
            min_dur = float(row["min_duration_sec"] or 0.0)
            if elapsed_sec < min_dur:
                raise ValueError(
                    f"Benchmark completed too quickly ({elapsed_sec:.1f}s < required {min_dur:.0f}s) — anti-cheat wall-clock gate rejected."
                )

            expected = str(row["expected_hash"] or "")
            if expected:
                proof_ver = int(row["proof_version"] or 1) if "proof_version" in row.keys() else 1
                target = (
                    compute_bound_proof_hash(expected, mode, subtests or {})
                    if proof_ver >= 2
                    else expected.lower()
                )
                if not hmac.compare_digest(proof_hash.strip().lower(), target.lower()):
                    raise ValueError(
                        "Verifiable compute proof checksum mismatch — payload tampered or benchmark workload was not genuinely executed."
                    )

            hbs = json.loads(row["heartbeats_json"] or "[]")
            min_hb = int(MIN_HEARTBEATS.get(mode, 2))
            if min_dur > 0 and len(hbs) < min_hb:
                raise ValueError(
                    f"Missing progressive execution heartbeats ({len(hbs)} < {min_hb}) — scripted submission blocked."
                )

            conn.execute(
                "UPDATE bench_tickets SET consumed_at = ? WHERE ticket = ?",
                (now.isoformat(), ticket),
            )
            return round(elapsed_sec, 1)

    # ---- Terminal Hardware Attestation Probe Sessions (Single-Use, Browser-Session Bound) ----
    def create_probe_session(
        self,
        *,
        github_id: int,
        github_login: str,
        session_hash: str = "",
        browser_ua_hash: str = "",
    ) -> dict[str, Any]:
        now = datetime.now(timezone.utc)
        token = f"uxp_{secrets.token_hex(10)}"
        expires = (now + timedelta(minutes=5)).isoformat()
        with self.connect() as conn:
            conn.execute("DELETE FROM probe_sessions WHERE expires_at < ?", (now.isoformat(),))
            conn.execute(
                """
                INSERT INTO probe_sessions (
                    token, github_id, github_login, session_hash, browser_ua_hash, status, created_at, expires_at
                ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
                """,
                (token, github_id, github_login, session_hash, browser_ua_hash, now.isoformat(), expires),
            )
        return {
            "token": token,
            "status": "pending",
            "created_at": now.isoformat(),
            "expires_at": expires,
        }

    def get_probe_session(
        self,
        token: str,
        *,
        github_id: int | None = None,
        session_hash: str | None = None,
        browser_ua_hash: str | None = None,
    ) -> dict[str, Any] | None:
        now_iso = datetime.now(timezone.utc).isoformat()
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM probe_sessions WHERE token = ? AND expires_at >= ?",
                (token, now_iso),
            ).fetchone()
            if not row:
                return None
            if github_id is not None and int(row["github_id"]) != int(github_id):
                return None
            stored_sh = row["session_hash"] if "session_hash" in row.keys() else ""
            if session_hash is not None and stored_sh and stored_sh != session_hash:
                return None
            stored_ua = row["browser_ua_hash"] if "browser_ua_hash" in row.keys() else ""
            if browser_ua_hash is not None and stored_ua and stored_ua != browser_ua_hash:
                return None
            return {
                "token": row["token"],
                "github_id": int(row["github_id"]),
                "github_login": row["github_login"],
                "session_hash": stored_sh,
                "browser_ua_hash": stored_ua,
                "status": row["status"],
                "created_at": row["created_at"],
                "expires_at": row["expires_at"],
                "verified_at": row["verified_at"],
                "os": json.loads(row["os_json"] or "{}"),
                "hardware": json.loads(row["hardware_json"] or "{}"),
                "resolution": json.loads(row["resolution_json"] or "{}"),
            }

    def consume_probe_session(self, token: str) -> None:
        with self.connect() as conn:
            conn.execute(
                "UPDATE probe_sessions SET status = 'consumed' WHERE token = ?",
                (token,),
            )

    def complete_probe_session(
        self,
        token: str,
        *,
        os_info: dict[str, Any],
        hardware_info: dict[str, Any],
        resolution: dict[str, Any],
    ) -> dict[str, Any] | None:
        now = datetime.now(timezone.utc)
        new_expires = (now + timedelta(minutes=10)).isoformat()
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM probe_sessions WHERE token = ? AND status = 'pending' AND expires_at >= ?",
                (token, now.isoformat()),
            ).fetchone()
            if not row:
                return None
            conn.execute(
                """
                UPDATE probe_sessions
                SET status = 'verified',
                    verified_at = ?,
                    expires_at = ?,
                    os_json = ?,
                    hardware_json = ?,
                    resolution_json = ?
                WHERE token = ?
                """,
                (
                    now.isoformat(),
                    new_expires,
                    json.dumps(os_info, ensure_ascii=False),
                    json.dumps(hardware_info, ensure_ascii=False),
                    json.dumps(resolution, ensure_ascii=False),
                    token,
                ),
            )
        return self.get_probe_session(token)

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
        session_hash: str = "",
        browser_ua_hash: str = "",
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

        # Tamper-proof server-side hardware attestation when probe_token is provided
        verified_hw = False
        probe_source = "browser_unverified"
        eff_os = payload.os.model_dump()
        eff_hw = payload.hardware.model_dump()

        if payload.probe_token.strip():
            tok = payload.probe_token.strip()
            ps = self.get_probe_session(
                tok,
                github_id=gh_id,
                session_hash=session_hash or None,
                browser_ua_hash=browser_ua_hash or None,
            )
            if not ps or ps["status"] != "verified":
                raise ValueError("Terminal hardware probe session is invalid, expired, already used, or belongs to a different browser.")

            # Anti-smurfing OS-class cross-check across Apple, Windows, Android, HarmonyOS & Linux
            browser_ua_low = (payload.hardware.user_agent or "").lower()
            probe_os_fam = str((ps["os"] or {}).get("family") or "Other")
            if probe_os_fam in ("macOS", "iPadOS", "iOS") and any(k in browser_ua_low for k in ("windows nt", "win64", "x11; linux", "cros ", "android", "openharmony")):
                raise ValueError("Browser OS does not match Apple/UniXNU/Hackintosh terminal probe — cross-device submission blocked.")
            if probe_os_fam == "Windows" and browser_ua_low and not any(k in browser_ua_low for k in ("windows", "win64", "win32")):
                raise ValueError("Browser OS does not match Windows terminal probe — cross-device submission blocked.")
            if probe_os_fam == "Android" and "android" not in browser_ua_low and any(k in browser_ua_low for k in ("windows nt", "win64", "macintosh", "iphone", "ipad")):
                raise ValueError("Browser OS does not match Android terminal probe — cross-device submission blocked.")
            if probe_os_fam == "HarmonyOS" and any(k in browser_ua_low for k in ("windows nt", "win64", "macintosh", "iphone", "ipad")):
                raise ValueError("Browser OS does not match HarmonyOS terminal probe — cross-device submission blocked.")
            if probe_os_fam == "Linux" and any(k in browser_ua_low for k in ("windows nt", "win64", "macintosh", "iphone", "ipad")):
                raise ValueError("Browser OS does not match Linux terminal probe — cross-device submission blocked.")

            probe_token_to_consume = tok
            verified_hw = True
            probe_source = "terminal_probe"
            p_os = ps["os"]
            p_hw = ps["hardware"]
            eff_os = {
                "family": p_os.get("family") or eff_os["family"],
                "version": p_os.get("version") or eff_os["version"],
                "build": p_os.get("build") or eff_os["build"],
                "kernel_version": p_os.get("kernel_version") or eff_os["kernel_version"],
                "page_size_bytes": 16384 if p_os.get("page_size_bytes") == 16384 else 4096,
                "spoofed_model": p_os.get("spoofed_model") or eff_os["spoofed_model"],
            }
            # Preserve browser benchmark telemetry (display Hz, WebGL caps, diagnostics) while locking true hardware identity
            merged_caps = dict(eff_hw.get("capabilities") or {})
            if p_hw.get("metal_plugins"):
                merged_caps["metal_plugins"] = p_hw["metal_plugins"]
            if p_hw.get("io_providers"):
                merged_caps["io_providers"] = p_hw["io_providers"]
            if p_hw.get("metal_info"):
                merged_caps["metal_info"] = p_hw["metal_info"]
            if p_hw.get("shader_translation"):
                merged_caps["shader_translation"] = p_hw["shader_translation"]
            eff_hw = {
                **eff_hw,
                "arch": p_hw.get("arch") or eff_hw.get("arch", ""),
                "cpu_brand": p_hw.get("cpu_brand") or eff_hw.get("cpu_brand", ""),
                "is_hackintosh": bool(p_hw.get("is_hackintosh") or eff_hw.get("is_hackintosh")),
                "dt_compatible": p_hw.get("dt_compatible") or [],
                "dt_model": p_hw.get("dt_model") or "",
                "cpu_compatibles": p_hw.get("cpu_compatibles") or [],
                "arm_io_compatibles": p_hw.get("arm_io_compatibles") or [],
                "isa_features": p_hw.get("isa_features") or [],
                "cpu_cores": int(p_hw.get("cpu_cores") or eff_hw["cpu_cores"]),
                "ram_mb": int(p_hw.get("ram_mb") or eff_hw["ram_mb"]),
                "gpu_name": p_hw.get("gpu_name") or eff_hw["gpu_name"],
                "gpu_renderer": p_hw.get("gpu_renderer") or eff_hw["gpu_renderer"],
                "gpu_count": max(int(p_hw.get("gpu_count") or 1), int(eff_hw.get("gpu_count") or 1)),
                "vram_gb": max(int(p_hw.get("vram_gb") or 0), int(eff_hw.get("vram_gb") or 0)),
                "gpu_backend": (
                    p_hw["gpu_backend"]
                    if p_hw.get("gpu_backend") in ("NativeMetal", "Software", "CUDA", "MultiGPU-CUDA")
                    else eff_hw["gpu_backend"]
                ),
                "capabilities": merged_caps,
                # Ignore any client-claimed overrides on verified hardware runs
                "claimed_soc": "",
                "claimed_device": "",
                "ioreg_text": "",
            }

        resolution = resolve_soc(
            SocResolveRequest(
                dt_compatible=eff_hw["dt_compatible"],
                dt_model=eff_hw["dt_model"],
                ioreg_text="" if verified_hw else eff_hw.get("ioreg_text", ""),
                cpu_compatibles=eff_hw["cpu_compatibles"],
                arm_io_compatibles=eff_hw["arm_io_compatibles"],
                midr_el1=eff_hw["midr_el1"],
                isa_features=eff_hw["isa_features"],
                gpu_renderer=eff_hw["gpu_renderer"],
                gpu_name=eff_hw["gpu_name"],
                user_agent=eff_hw["user_agent"],
                ua_model=eff_hw.get("ua_model", ""),
                os_family=eff_os["family"],
                board_hint="" if verified_hw else (str(chosen_repo_obj.get("board") or "") if chosen_repo_obj else payload.board_name.strip()),
                soc_hint="" if verified_hw else (str(chosen_repo_obj.get("soc_hint") or "") if chosen_repo_obj else ""),
                kernel_version=eff_os["kernel_version"],
                page_size_bytes=eff_os["page_size_bytes"],
                arch=eff_hw.get("arch", ""),
                cpu_brand=eff_hw.get("cpu_brand", ""),
                is_hackintosh=bool(eff_hw.get("is_hackintosh")),
                claimed_soc="" if verified_hw else eff_hw["claimed_soc"],
                claimed_device="" if verified_hw else eff_hw["claimed_device"],
            )
        )
        # Validate ticket presence and measured subtests BEFORE consuming one-time ticket or probe session
        if not payload.bench_ticket.strip():
            raise ValueError("Missing benchmark ticket — run /api/v1/bench/start first.")
        raw_subtests = {k: v.model_dump() for k, v in payload.scores.subtests.items()}
        if not raw_subtests:
            raise ValueError("Missing measured subtests — raw subtest telemetry is required.")

        # Require server-verified terminal probe for verified_hw; never trust client-claimed "native-*" strings.
        # Require server-issued ticket + wall-clock time gate + compute proof + heartbeats for every submission.
        run_duration_sec = self.verify_and_consume_bench_ticket(
            ticket=payload.bench_ticket.strip(),
            github_id=gh_id,
            mode=payload.mode,
            proof_hash=payload.proof_hash.strip(),
            subtests=raw_subtests,
            session_hash=session_hash,
            browser_ua_hash=browser_ua_hash,
        )
        if verified_hw and probe_source == "terminal_probe" and payload.probe_token.strip():
            self.consume_probe_session(payload.probe_token.strip())

        # Server-side canonical score recomputation (ignores forged client score fields)
        srv_1t, srv_nt, srv_mem, srv_gpu, srv_ex, srv_ex_cpu, srv_ex_gpu, subtests_dict = server_recompute_scores(
            client_cpu_single=payload.scores.cpu_single,
            client_cpu_multi=payload.scores.cpu_multi,
            client_memory=payload.scores.memory,
            client_gpu=payload.scores.gpu,
            client_extreme=payload.scores.extreme,
            subtests=raw_subtests,
        )

        computed = compute_scores(
            cpu_single=srv_1t,
            cpu_multi=srv_nt,
            memory=srv_mem,
            gpu=srv_gpu or srv_ex_gpu,
            cpu_cores=eff_hw["cpu_cores"],
            gpu_backend=eff_hw["gpu_backend"],
            gpu_name=eff_hw["gpu_name"] or eff_hw["gpu_renderer"],
            capabilities=eff_hw["capabilities"],
            subtests=subtests_dict,
        )

        integrity = audit_submission_integrity(
            cpu_single=srv_1t,
            cpu_multi=srv_nt,
            memory=srv_mem,
            gpu=srv_gpu or srv_ex_gpu,
            cpu_cores=int(eff_hw["cpu_cores"]),
            gpu_count=int(eff_hw.get("gpu_count") or 1),
            browser_cores=payload.hardware.browser_cores,
            subtests=subtests_dict,
        )

        all_warnings = list(dict.fromkeys([*resolution.warnings, *computed.warnings, *integrity.flags]))
        run_id = custom_id or f"uxb_{secrets.token_hex(5)}"
        timestamp = created_at or datetime.now(timezone.utc).isoformat()
        gpu_name = (
            str(eff_hw["gpu_name"]).strip()
            or str(eff_hw["gpu_renderer"]).strip()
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

        board_repo = str(chosen_repo_obj["repo"]) if chosen_repo_obj else ""
        board_repo_url = str(chosen_repo_obj["url"]) if chosen_repo_obj else ""
        adapted_board = (
            str(chosen_repo_obj["board"])
            if chosen_repo_obj
            else (resolution.board_codename if resolution.board_codename != "unknown" else "")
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
                    extreme_score, cpu_extreme, gpu_extreme,
                    overall_score, overall_compute, has_gpu, adaptation_score, adaptation_json,
                    hardware_json, subtests_json, resolution_json, warnings_json,
                    verified_hw, probe_source,
                    integrity_status, integrity_flags_json, run_duration_sec, is_superseded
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
                    ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, ?,
                    ?, ?, ?, 0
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
                    eff_os["family"],
                    str(eff_os["version"]).strip(),
                    str(eff_os["build"]).strip(),
                    str(eff_os["kernel_version"]).strip(),
                    int(eff_os["page_size_bytes"]),
                    str(eff_os["spoofed_model"]).strip(),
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
                    int(eff_hw["cpu_cores"]),
                    int(eff_hw["ram_mb"]),
                    gpu_name,
                    str(eff_hw["gpu_backend"]),
                    srv_1t,
                    srv_nt,
                    srv_mem,
                    srv_gpu,
                    srv_ex,
                    srv_ex_cpu,
                    srv_ex_gpu,
                    computed.overall,
                    computed.overall_compute,
                    1 if computed.has_gpu else 0,
                    computed.adaptation_score,
                    json.dumps(computed.adaptation_checks, ensure_ascii=False),
                    json.dumps(eff_hw, ensure_ascii=False),
                    json.dumps(subtests_dict, ensure_ascii=False),
                    json.dumps(resolution.model_dump(), ensure_ascii=False),
                    json.dumps(all_warnings, ensure_ascii=False),
                    1 if verified_hw else 0,
                    probe_source,
                    integrity.status,
                    json.dumps(integrity.flags, ensure_ascii=False),
                    run_duration_sec,
                ),
            )
            if integrity.status == "ok":
                self._dedupe_user_device_runs(
                    conn,
                    github_id=gh_id,
                    soc_id=resolution.soc_id,
                    board_key=adapted_board or resolution.board_codename,
                    run_mode=payload.mode,
                    bench_version=normalize_bench_version(payload.client_version.strip()),
                    verified_hw=1 if verified_hw else 0,
                )

        return self.get_submission(run_id)  # type: ignore[return-value]

    @staticmethod
    def _dedupe_user_device_runs(
        conn: sqlite3.Connection,
        *,
        github_id: int,
        soc_id: str,
        board_key: str,
        run_mode: str,
        bench_version: str,
        verified_hw: int,
    ) -> None:
        """Keep only the single highest-scoring active run per (user, soc, board, mode, version, verified_hw) to prevent board flooding."""
        sort_col = SORT_COLUMNS.get(run_mode, "overall_score")
        rows = conn.execute(
            f"""
            SELECT id, client_version, adapted_board, board_codename, COALESCE({sort_col}, overall_score, 0) AS rank_score, created_at
            FROM submissions
            WHERE github_id = ? AND soc_id = ? AND run_mode = ? AND verified_hw = ? AND integrity_status = 'ok'
            ORDER BY rank_score DESC, created_at DESC
            """,
            (github_id, soc_id, run_mode, verified_hw),
        ).fetchall()
        matching = [
            r
            for r in rows
            if normalize_bench_version(r["client_version"]) == bench_version
            and (r["adapted_board"] or r["board_codename"]) == board_key
        ]
        if len(matching) <= 1:
            return
        winner_id = matching[0]["id"]
        loser_ids = [r["id"] for r in matching[1:]]
        conn.execute("UPDATE submissions SET is_superseded = 0 WHERE id = ?", (winner_id,))
        conn.executemany("UPDATE submissions SET is_superseded = 1 WHERE id = ?", [(lid,) for lid in loser_ids])

    def list_flagged_submissions(self, limit: int = 50) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM submissions WHERE integrity_status = 'flagged' ORDER BY created_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
        out = []
        for r in rows:
            s = self._row_to_summary(r)
            s["integrity_flags"] = json.loads(r["integrity_flags_json"] or "[]")
            s["run_duration_sec"] = r["run_duration_sec"] if "run_duration_sec" in r.keys() else 0
            out.append(s)
        return out

    def approve_submission(self, run_id: str) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM submissions WHERE id = ?", (run_id,)).fetchone()
            if not row:
                return None
            conn.execute("UPDATE submissions SET integrity_status = 'ok', is_superseded = 0 WHERE id = ?", (run_id,))
            self._dedupe_user_device_runs(
                conn,
                github_id=int(row["github_id"]),
                soc_id=row["soc_id"],
                board_key=row["adapted_board"] or row["board_codename"],
                run_mode=row["run_mode"],
                bench_version=normalize_bench_version(row["client_version"]),
                verified_hw=int(row["verified_hw"]),
            )
        return self.get_submission(run_id)

    @staticmethod
    def _row_to_summary(row: sqlite3.Row) -> dict[str, Any]:
        try:
            res_blob = json.loads(row["resolution_json"] or "{}")
        except Exception:
            res_blob = {}
        try:
            hw_blob = json.loads(row["hardware_json"] or "{}")
        except Exception:
            hw_blob = {}
        platform_type = str(res_blob.get("platform_type") or "")
        if not platform_type:
            if row["is_unixnu"]:
                platform_type = "unixnu"
            elif row["os_family"] in ("macOS", "iPadOS", "iOS"):
                platform_type = "apple_stock"
            elif row["os_family"] == "Android":
                platform_type = "android"
            elif row["os_family"] == "HarmonyOS":
                platform_type = "harmonyos"
            elif row["os_family"] == "Windows":
                arch_v = str(hw_blob.get("arch") or "").lower()
                platform_type = "woa" if arch_v in ("arm64", "aarch64", "arm") else "windows_x64"
            elif row["os_family"] == "Linux":
                platform_type = "linux"
            else:
                platform_type = "other"
        soc_info = get_catalog().get_soc_info(row["soc_id"])
        soc_name = row["soc_name"]
        soc_name_zh = row["soc_name_zh"]
        if soc_info:
            if not soc_name or soc_name == row["soc_id"]:
                soc_name = soc_info.get("name") or soc_name
            if not soc_name_zh or soc_name_zh == row["soc_id"]:
                soc_name_zh = soc_info.get("name_zh") or soc_name_zh
        verified_flag = bool(row["verified_hw"]) if "verified_hw" in row.keys() else False
        eff_os_ver = _fix_frozen_browser_os_version(
            row["os_family"],
            row["os_version"],
            str(hw_blob.get("user_agent") or ""),
            verified_flag,
        )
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
            "bench_version": normalize_bench_version(row["client_version"]),
            "notes": row["notes"],
            "os": {
                "family": row["os_family"],
                "version": eff_os_ver,
                "build": row["os_build"],
                "page_size_bytes": row["page_size_bytes"],
                "spoofed_model": row["spoofed_model"],
            },
            "soc": {
                "id": row["soc_id"],
                "name": soc_name,
                "name_zh": soc_name_zh,
                "vendor": row["soc_vendor"],
                "confidence": row["soc_confidence"],
                "method": row["soc_method"],
                "isa_check": row["isa_check"],
                "is_unixnu": bool(row["is_unixnu"]),
                "platform_type": platform_type,
            },
            "device": {
                "board": row["board_codename"],
                "name": row["device_name"],
                "name_zh": row["device_name_zh"],
                "cpu_cores": row["cpu_cores"],
                "ram_mb": row["ram_mb"],
                "gpu_name": row["gpu_name"],
                "gpu_backend": row["gpu_backend"],
                "gpu_count": int(hw_blob.get("gpu_count") or 1),
                "vram_gb": int(hw_blob.get("vram_gb") or 0),
                "arch": str(hw_blob.get("arch") or ""),
            },
            "scores": {
                "overall": row["overall_score"],
                "overall_compute": row["overall_compute"],
                "cpu_single": row["cpu_single"],
                "cpu_multi": row["cpu_multi"],
                "memory": row["memory_score"],
                "gpu": row["gpu_score"],
                "extreme": row["extreme_score"] if "extreme_score" in row.keys() else None,
                "cpu_extreme": row["cpu_extreme"] if "cpu_extreme" in row.keys() else None,
                "gpu_extreme": row["gpu_extreme"] if "gpu_extreme" in row.keys() else None,
                "has_gpu": bool(row["has_gpu"]),
            },
            "adaptation": {
                "score": row["adaptation_score"],
                "checks": json.loads(row["adaptation_json"] or "{}"),
            },
            "verified_hw": bool(row["verified_hw"]) if "verified_hw" in row.keys() else False,
            "probe_source": row["probe_source"] if "probe_source" in row.keys() else "browser_unverified",
            "integrity_status": row["integrity_status"] if "integrity_status" in row.keys() else "ok",
            "run_duration_sec": row["run_duration_sec"] if "run_duration_sec" in row.keys() else 0,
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
        scope: str = "all",
        os_family: str | None = None,
        soc_id: str | None = None,
        page_size: int | None = None,
        gpu_backend: str | None = None,
        gpu_only: bool = False,
        verified_only: bool = True,
        bench_version: str | None = None,
        q: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        sort_col = SORT_COLUMNS.get(category, "overall_score")
        base_where: list[str] = [
            "integrity_status = 'ok'",
            "is_superseded = 0",
            "github_id NOT IN (SELECT github_id FROM banned_users)",
        ]
        if category in ("overall", "cpu_single", "cpu_multi", "memory", "gpu", "extreme"):
            base_where.append(f"{sort_col} IS NOT NULL")

        unixnu_expr = "(is_unixnu = 1 OR COALESCE(json_extract(resolution_json, '$.platform_type'), '') = 'unixnu')"
        desktop_expr = (
            "(is_unixnu = 0 AND ("
            "COALESCE(json_extract(resolution_json, '$.platform_type'), '') IN ('hackintosh', 'windows_x64', 'woa', 'linux') "
            "OR (COALESCE(json_extract(resolution_json, '$.platform_type'), '') = 'apple_stock' AND os_family = 'macOS') "
            "OR (COALESCE(json_extract(resolution_json, '$.platform_type'), '') = '' AND os_family IN ('macOS', 'Windows', 'Linux'))"
            "))"
        )

        scope_where = list(base_where)
        if scope == "unixnu":
            scope_where.append(unixnu_expr)
        elif scope == "desktop":
            scope_where.append(desktop_expr)

        where = list(scope_where)
        params: list[Any] = []
        if verified_only:
            where.append("verified_hw = 1")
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
        if bench_version and bench_version != "all":
            bv = bench_version.strip().lower().lstrip("v")
            where.append("(LOWER(client_version) = ? OR LOWER(client_version) LIKE ?)")
            params.extend([f"v{bv}", f"%-{bv}"])
        if q and q.strip():
            like = f"%{q.strip().lower()}%"
            where.append(
                "(LOWER(device_name) LIKE ? OR LOWER(device_name_zh) LIKE ? OR "
                "LOWER(board_codename) LIKE ? OR LOWER(adapted_board) LIKE ? OR LOWER(board_repo) LIKE ? OR "
                "LOWER(soc_id) LIKE ? OR LOWER(soc_name) LIKE ? OR LOWER(soc_name_zh) LIKE ? OR "
                "LOWER(github_login) LIKE ? OR LOWER(gpu_name) LIKE ?)"
            )
            params.extend([like] * 10)

        scope_totals_where = [*base_where, *(["verified_hw = 1"] if verified_only else [])]
        scope_totals_sql = f"WHERE {' AND '.join(scope_totals_where)}"
        scope_sql = f"WHERE {' AND '.join(scope_where)}"
        where_sql = f"WHERE {' AND '.join(where)}" if where else ""
        order_sql = f"ORDER BY {sort_col} DESC, COALESCE(overall_score, 0) DESC, created_at DESC"
        dedupe_across_versions = not (bench_version and bench_version != "all")
        include_mode = category == "newest"

        with self.connect() as conn:
            ver_rows = conn.execute(
                "SELECT DISTINCT client_version FROM submissions WHERE integrity_status = 'ok' AND is_superseded = 0"
            ).fetchall()
            if dedupe_across_versions:
                filtered_rows = _dedupe_rows_latest_version(
                    conn.execute(f"SELECT * FROM submissions {where_sql} {order_sql}", params).fetchall(),
                    sort_col,
                    include_mode=include_mode,
                )
                scope_all_rows = _dedupe_rows_latest_version(
                    conn.execute(f"SELECT * FROM submissions {scope_sql}").fetchall(),
                    sort_col,
                    include_mode=include_mode,
                )
                scope_total_rows = _dedupe_rows_latest_version(
                    conn.execute(f"SELECT * FROM submissions {scope_totals_sql}").fetchall(),
                    sort_col,
                    include_mode=include_mode,
                )
                total = len(filtered_rows)
                verified_total = sum(1 for r in scope_all_rows if int(r["verified_hw"] or 0) == 1)
                unverified_total = sum(1 for r in scope_all_rows if int(r["verified_hw"] or 0) == 0)
                unixnu_total = sum(1 for r in scope_total_rows if _row_is_unixnu(r))
                desktop_total = sum(1 for r in scope_total_rows if _row_is_desktop(r))
                all_total = len(scope_total_rows)
                max_scores = {
                    "overall": max((int(r["overall_score"]) for r in filtered_rows if r["overall_score"] is not None), default=1),
                    "cpu_single": max((int(r["cpu_single"]) for r in filtered_rows if r["cpu_single"] is not None), default=1),
                    "cpu_multi": max((int(r["cpu_multi"]) for r in filtered_rows if r["cpu_multi"] is not None), default=1),
                    "memory": max((int(r["memory_score"]) for r in filtered_rows if r["memory_score"] is not None), default=1),
                    "gpu": max((int(r["gpu_score"]) for r in filtered_rows if r["gpu_score"] is not None), default=1),
                    "extreme": max((int(r["extreme_score"]) for r in filtered_rows if r["extreme_score"] is not None), default=1),
                }
                rows = filtered_rows[offset : offset + limit]
            else:
                total = int(conn.execute(f"SELECT COUNT(*) AS cnt FROM submissions {where_sql}", params).fetchone()["cnt"])
                counts_row = conn.execute(
                    "SELECT SUM(CASE WHEN verified_hw = 1 THEN 1 ELSE 0 END) AS verified_cnt, "
                    f"SUM(CASE WHEN verified_hw = 0 THEN 1 ELSE 0 END) AS unverified_cnt FROM submissions {scope_sql}"
                ).fetchone()
                scope_row = conn.execute(
                    f"SELECT COUNT(*) AS all_cnt, "
                    f"SUM(CASE WHEN {unixnu_expr} THEN 1 ELSE 0 END) AS unixnu_cnt, "
                    f"SUM(CASE WHEN {desktop_expr} THEN 1 ELSE 0 END) AS desktop_cnt "
                    f"FROM submissions {scope_totals_sql}"
                ).fetchone()
                max_row = conn.execute(
                    f"""
                    SELECT
                        MAX(overall_score) AS overall,
                        MAX(cpu_single) AS cpu_single,
                        MAX(cpu_multi) AS cpu_multi,
                        MAX(memory_score) AS memory,
                        MAX(gpu_score) AS gpu,
                        MAX(extreme_score) AS extreme
                    FROM submissions {where_sql}
                    """,
                    params,
                ).fetchone()
                verified_total = int(counts_row["verified_cnt"] or 0)
                unverified_total = int(counts_row["unverified_cnt"] or 0)
                unixnu_total = int(scope_row["unixnu_cnt"] or 0)
                desktop_total = int(scope_row["desktop_cnt"] or 0)
                all_total = int(scope_row["all_cnt"] or 0)
                max_scores = {
                    "overall": max_row["overall"] or 1,
                    "cpu_single": max_row["cpu_single"] or 1,
                    "cpu_multi": max_row["cpu_multi"] or 1,
                    "memory": max_row["memory"] or 1,
                    "gpu": max_row["gpu"] or 1,
                    "extreme": max_row["extreme"] or 1,
                }
                rows = conn.execute(
                    f"SELECT * FROM submissions {where_sql} {order_sql} LIMIT ? OFFSET ?",
                    [*params, limit, offset],
                ).fetchall()

        available_versions = sorted(
            {settings.bench_version, *(normalize_bench_version(r["client_version"]) for r in ver_rows)},
            key=_version_sort_key,
            reverse=True,
        )

        items = []
        for idx, row in enumerate(rows, start=offset + 1):
            entry = self._row_to_summary(row)
            entry["rank"] = idx
            items.append(entry)

        return {
            "category": category,
            "scope": scope,
            "scope_totals": {
                "unixnu": unixnu_total,
                "desktop": desktop_total,
                "all": all_total,
            },
            "current_version": settings.bench_version,
            "available_versions": available_versions,
            "verified_only": verified_only,
            "verified_total": verified_total,
            "unverified_total": unverified_total,
            "total": int(total),
            "limit": limit,
            "offset": offset,
            "max_scores": max_scores,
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
