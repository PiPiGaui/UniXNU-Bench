#!/usr/bin/env python3
"""Sync UniXNU devices.toml into soc-db/devices.json for UniXNU-Bench."""

from __future__ import annotations

import argparse
import json
import tomllib
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

DEFAULT_URL = "https://raw.githubusercontent.com/UniXNU/UniXNU/main/devices.toml"

# Supplemental local/community boards that refine SoC variants (e.g. SM8850 -> SM8850P)
CURATED_OVERRIDES: dict[str, dict] = {
    "baldur": {
        "board": "baldur",
        "title": "Lenovo Legion Tab Y700 Gen 5 (TB323FU / baldur)",
        "title_zh": "联想拯救者 Y700 五代（TB323FU / baldur）",
        "soc": "SM8850P",
        "os_profiles": ["macos-27.3-26C5035r", "ipados-27.0.1-24A446"],
        "repositories": ["UniXNU/UniXNU-baldur"],
        "compatible_hints": ["lenovo,baldur", "qcom,sm8850"],
    },
    "bitra": {
        "soc": "SM8250-AC",
    },
}


def load_toml_bytes(source: str | None) -> tuple[bytes, str]:
    if source and Path(source).is_file():
        path = Path(source).resolve()
        return path.read_bytes(), str(path)
    url = source or DEFAULT_URL
    with urllib.request.urlopen(url, timeout=20) as resp:
        return resp.read(), url


def build_device_catalog(raw: bytes, source_label: str) -> dict:
    parsed = tomllib.loads(raw.decode("utf-8"))
    entries = parsed.get("device", [])

    by_board: dict[str, dict] = {}
    for entry in entries:
        board = (entry.get("board") or entry.get("name") or "").strip().lower()
        if not board:
            continue
        soc = (entry.get("soc") or "").strip()
        title = (entry.get("title") or board).strip()
        title_zh = (entry.get("title_zh") or title).strip()
        repo = (entry.get("repository") or "").strip()
        os_profile = (entry.get("os_profile") or "").strip()
        record_state = (entry.get("record_state") or "").strip()

        if board not in by_board:
            by_board[board] = {
                "board": board,
                "title": title,
                "title_zh": title_zh,
                "soc": soc or "UNKNOWN",
                "os_profiles": [],
                "repositories": [],
                "port_count": 0,
                "has_available_record": False,
            }

        item = by_board[board]
        item["port_count"] += 1
        if soc and (item["soc"] == "UNKNOWN" or len(soc) > len(item["soc"])):
            item["soc"] = soc
        if repo and repo not in item["repositories"]:
            item["repositories"].append(repo)
        if os_profile and os_profile not in item["os_profiles"]:
            item["os_profiles"].append(os_profile)
        if record_state == "available":
            item["has_available_record"] = True
        # Prefer UniXNU org entries for canonical naming
        if repo.startswith("UniXNU/"):
            item["title"] = title
            item["title_zh"] = title_zh

    for board_key, override in CURATED_OVERRIDES.items():
        if board_key in by_board:
            by_board[board_key].update({k: v for k, v in override.items() if v})
        else:
            by_board[board_key] = {
                "board": board_key,
                "title": override.get("title", board_key),
                "title_zh": override.get("title_zh", override.get("title", board_key)),
                "soc": override.get("soc", "UNKNOWN"),
                "os_profiles": override.get("os_profiles", []),
                "repositories": override.get("repositories", []),
                "port_count": 1,
                "has_available_record": True,
            }

    devices = sorted(by_board.values(), key=lambda x: (-x["port_count"], x["board"]))
    unique_socs = sorted({d["soc"] for d in devices if d["soc"] and d["soc"] != "UNKNOWN"})

    return {
        "schema_version": 1,
        "synced_at": datetime.now(timezone.utc).isoformat(),
        "source": source_label,
        "total_port_entries": len(entries),
        "unique_boards": len(devices),
        "unique_socs": len(unique_socs),
        "devices": devices,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Sync UniXNU devices.toml into soc-db/devices.json")
    parser.add_argument(
        "--source",
        default=None,
        help="Path to local devices.toml or raw HTTPS URL (defaults to upstream UniXNU/UniXNU main)",
    )
    parser.add_argument(
        "--output",
        default=str(Path(__file__).resolve().parent.parent / "soc-db" / "devices.json"),
        help="Destination JSON path",
    )
    args = parser.parse_args()

    raw, label = load_toml_bytes(args.source)
    catalog = build_device_catalog(raw, label)
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(
        f"Synced {catalog['total_port_entries']} port entries -> "
        f"{catalog['unique_boards']} boards, {catalog['unique_socs']} SoCs into {out}"
    )


if __name__ == "__main__":
    main()
