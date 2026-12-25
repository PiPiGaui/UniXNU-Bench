"""Multi-layer real SoC resolver for UniXNU (IODeviceTree + WebGL/WebGPU GPU + devices.toml)."""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

from .config import settings
from .models import SocResolution, SocResolveRequest

APPLE_COMPAT_RE = re.compile(
    r"^(?:[A-Z]\d+[A-Za-z0-9]*AP|Mac\d+,\d+|iPad\d+,\d+|iPhone\d+,\d+|AppleARM.*|arm-io)$"
)

SOC_TOKEN_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"qcom,(sm\d{4}[a-z0-9\-]*)", re.I), "Qualcomm"),
    (re.compile(r"qcom,(sdm\d{3,4}[a-z0-9\-]*)", re.I), "Qualcomm"),
    (re.compile(r"qcom,(msm\d{4}[a-z0-9\-]*)", re.I), "Qualcomm"),
    (re.compile(r"mediatek,(mt\d{4}[a-z0-9]*)", re.I), "MediaTek"),
    (re.compile(r"samsung,(exynos\d{4}[a-z0-9]*)", re.I), "Samsung"),
    (re.compile(r"(?:google|samsung),(gs\d{3}[a-z0-9]*)", re.I), "Google"),
    (re.compile(r"(?:sprd|unisoc),(ums\d{3,4}[a-z0-9]*)", re.I), "Unisoc"),
    (re.compile(r"hisilicon,(kirin\d{3,4}[a-z0-9]*)", re.I), "HiSilicon"),
]

# WebGL / WebGPU renderer string -> real mobile ARM64 SoC inference (zero-install browser detection!)
GPU_RENDERER_TO_SOC: list[tuple[re.Pattern[str], str, str]] = [
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?840", re.I), "SM8850", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?830", re.I), "SM8750", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?829", re.I), "SM8845", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?825", re.I), "SM8735", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?810", re.I), "SM7635", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?750", re.I), "SM8650", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?740", re.I), "SM8550", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?735", re.I), "SM8635", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?732", re.I), "SM7675", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?730", re.I), "SM8475", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?725", re.I), "SM7475", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?660", re.I), "SM8350", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?650", re.I), "SM8250", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?640", re.I), "SM8150", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?630", re.I), "SDM845", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?540", re.I), "MSM8998", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*)?512", re.I), "SDM660", "Qualcomm"),
    (re.compile(r"immortalis[\s\-]*g925", re.I), "MT6991", "MediaTek"),
    (re.compile(r"mali[\s\-]*g78", re.I), "GS101", "Google"),
    (re.compile(r"mali[\s\-]*g76", re.I), "exynos9825", "Samsung"),
    (re.compile(r"mali[\s\-]*g57", re.I), "MT6833", "MediaTek"),
    (re.compile(r"mali[\s\-]*g52", re.I), "UMS512", "Unisoc"),
]

MIDR_PART_MAP: dict[tuple[int, int], str] = {
    (0x41, 0xD05): "Cortex-A55",
    (0x41, 0xD0B): "Cortex-A76",
    (0x41, 0xD0D): "Cortex-A77",
    (0x41, 0xD41): "Cortex-A78",
    (0x41, 0xD44): "Cortex-X1",
    (0x41, 0xD46): "Cortex-A510",
    (0x41, 0xD47): "Cortex-A710",
    (0x41, 0xD48): "Cortex-X2",
    (0x41, 0xD4D): "Cortex-A715",
    (0x41, 0xD4E): "Cortex-X3",
    (0x41, 0xD80): "Cortex-A520",
    (0x41, 0xD81): "Cortex-A720",
    (0x41, 0xD82): "Cortex-X4",
    (0x41, 0xD85): "Cortex-X925",
    (0x51, 0x001): "Qualcomm Oryon",
    (0x51, 0x002): "Qualcomm Oryon Gen 2/3",
}


class SocCatalog:
    def __init__(self, soc_db_dir: Path) -> None:
        socs_path = soc_db_dir / "socs.json"
        devices_path = soc_db_dir / "devices.json"

        socs_raw = json.loads(socs_path.read_text(encoding="utf-8")) if socs_path.exists() else {"socs": []}
        devices_raw = json.loads(devices_path.read_text(encoding="utf-8")) if devices_path.exists() else {"devices": []}

        self.socs: dict[str, dict[str, Any]] = {}
        self.socs_lower: dict[str, dict[str, Any]] = {}
        self.alias_to_soc: dict[str, str] = {}

        for item in socs_raw.get("socs", []):
            soc_id = item["id"]
            self.socs[soc_id] = item
            self.socs_lower[soc_id.lower()] = item
            for alias in item.get("compatible_aliases", []):
                self.alias_to_soc[alias.lower()] = soc_id

        self.devices_meta = {
            "synced_at": devices_raw.get("synced_at", ""),
            "total_port_entries": devices_raw.get("total_port_entries", 0),
            "unique_boards": devices_raw.get("unique_boards", 0),
            "unique_socs": devices_raw.get("unique_socs", 0),
        }
        self.devices_by_board: dict[str, dict[str, Any]] = {}
        self.devices_list: list[dict[str, Any]] = devices_raw.get("devices", [])
        for dev in self.devices_list:
            board = (dev.get("board") or "").strip().lower()
            if board:
                self.devices_by_board[board] = dev

    def get_soc_info(self, soc_id: str) -> dict[str, Any] | None:
        if not soc_id:
            return None
        return self.socs.get(soc_id) or self.socs_lower.get(soc_id.lower())


@lru_cache(maxsize=1)
def get_catalog() -> SocCatalog:
    return SocCatalog(settings.soc_db_dir)


def decode_midr(hex_str: str) -> str | None:
    try:
        val = int(hex_str, 16)
    except ValueError:
        return None
    return MIDR_PART_MAP.get(((val >> 24) & 0xFF, (val >> 4) & 0xFFF))


def _normalize_soc_token(raw: str) -> str:
    clean = re.sub(r"-(?:mtp|qrd|cdp|hd|ufshc|smmu.*|gcc|tlmm|qmp.*|spmi.*)$", "", raw, flags=re.I)
    if clean.lower().startswith("exynos"):
        return clean.lower()
    return clean.upper()


def _extract_soc_from_strings(entries: list[str], catalog: SocCatalog) -> tuple[str | None, str | None, str]:
    for item in entries:
        low = item.strip().lower()
        if low in catalog.alias_to_soc:
            soc_id = catalog.alias_to_soc[low]
            info = catalog.get_soc_info(soc_id)
            return soc_id, (info["vendor"] if info else "Unknown"), f"alias:{low}"

    for item in entries:
        low = item.strip().lower()
        for regex, vendor in SOC_TOKEN_PATTERNS:
            m = regex.search(low)
            if m:
                token = _normalize_soc_token(m.group(1))
                info = catalog.get_soc_info(token)
                return (info["id"] if info else token), vendor, f"pattern:{item}"

    return None, None, ""


def _extract_soc_from_gpu(gpu_text: str, catalog: SocCatalog) -> tuple[str | None, str | None, str]:
    if not gpu_text:
        return None, None, ""
    for regex, soc_id, vendor in GPU_RENDERER_TO_SOC:
        if regex.search(gpu_text):
            info = catalog.get_soc_info(soc_id)
            return (info["id"] if info else soc_id), vendor, f"gpu:{regex.pattern}"
    # Fallback for desktop/Apple GPU labels during local browser testing
    m_apple = re.search(r"Apple\s+(M\d+(?:\s+(?:Pro|Max|Ultra))?|A\d+(?:\s+Pro)?)", gpu_text, re.I)
    if m_apple:
        label = m_apple.group(1).strip()
        return f"Apple {label}", "Apple", "gpu:apple"
    return None, None, ""


def resolve_soc(req: SocResolveRequest) -> SocResolution:
    """Resolve true SoC via IODeviceTree -> devices.toml -> /arm-io -> WebGL/WebGPU GPU renderer -> claimed fallback."""
    catalog = get_catalog()
    warnings: list[str] = []

    compat_list = [c.strip() for c in req.dt_compatible if c and c.strip()]
    spoofed_apple = ""
    non_apple_compat: list[str] = []

    for idx, entry in enumerate(compat_list):
        low = entry.lower()
        if idx == 0 and APPLE_COMPAT_RE.match(entry):
            spoofed_apple = entry
            continue
        if low.startswith("apple,") or APPLE_COMPAT_RE.match(entry):
            continue
        non_apple_compat.append(entry)

    board_codename = ""
    board_entry: dict[str, Any] | None = None
    for entry in non_apple_compat:
        if "," not in entry:
            continue
        vendor, suffix = entry.split(",", 1)
        vendor_low = vendor.strip().lower()
        suffix_low = suffix.strip().lower()
        if suffix_low in catalog.devices_by_board:
            board_codename = suffix_low
            board_entry = catalog.devices_by_board[suffix_low]
            break
        if vendor_low not in {"qcom", "mediatek", "arm", "linux", "simple-bus"} and not board_codename:
            board_codename = suffix_low

    dt_soc_id, dt_vendor, dt_source = _extract_soc_from_strings(non_apple_compat, catalog)

    armio_soc_id: str | None = None
    armio_vendor: str | None = None
    armio_source = ""
    if not dt_soc_id and req.arm_io_compatibles:
        armio_soc_id, armio_vendor, armio_source = _extract_soc_from_strings(req.arm_io_compatibles, catalog)

    gpu_text = f"{req.gpu_renderer} {req.gpu_name}".strip()
    gpu_soc_id: str | None = None
    gpu_vendor: str | None = None
    if not dt_soc_id and not armio_soc_id and gpu_text:
        gpu_soc_id, gpu_vendor, _ = _extract_soc_from_gpu(gpu_text, catalog)

    resolved_soc_id = dt_soc_id or armio_soc_id or ""
    method_parts: list[str] = []
    confidence: str = "low"

    if board_entry and board_entry.get("soc") and board_entry["soc"] != "UNKNOWN":
        board_soc = board_entry["soc"]
        if not resolved_soc_id:
            resolved_soc_id = board_soc
            method_parts.append(f"devices.toml({board_codename})")
            confidence = "high"
        elif board_soc.lower().startswith(resolved_soc_id.lower()) or resolved_soc_id.lower().startswith(board_soc.lower()):
            if len(board_soc) > len(resolved_soc_id):
                resolved_soc_id = board_soc
                method_parts.append(f"IODeviceTree({dt_source or armio_source}) + devices.toml({board_codename})")
            else:
                method_parts.append(f"IODeviceTree({dt_source or armio_source}) + devices.toml({board_codename})")
            confidence = "high"
        else:
            method_parts.append(f"IODeviceTree({dt_source or armio_source})")
            confidence = "medium"
            warnings.append(
                f"Board '{board_codename}' maps to {board_soc}, but device tree reports {resolved_soc_id}."
            )
    elif dt_soc_id:
        method_parts.append(f"IODeviceTree({dt_source})")
        confidence = "high"
    elif armio_soc_id:
        method_parts.append(f"arm-io({armio_source})")
        confidence = "medium"
    elif req.claimed_soc.strip():
        claimed = req.claimed_soc.strip()
        info = catalog.get_soc_info(claimed)
        resolved_soc_id = info["id"] if info else claimed
        method_parts.append("WebGL + User Confirmed" if gpu_soc_id else "User Selected SoC")
        confidence = "medium" if gpu_soc_id else "low"
    elif gpu_soc_id:
        resolved_soc_id = gpu_soc_id
        method_parts.append("WebGL/GPU Auto-Detect")
        confidence = "medium"
    else:
        resolved_soc_id = "UNKNOWN"
        method_parts.append("Browser Generic")
        confidence = "low"
        warnings.append("Could not detect SoC automatically from browser GPU renderer; run local UniXNU probe for exact IODeviceTree ID.")

    decoded_midrs = [m for m in (decode_midr(x) for x in req.midr_el1) if m]
    if decoded_midrs:
        method_parts.append("MIDR_EL1")

    soc_info = catalog.get_soc_info(resolved_soc_id)
    soc_vendor = (soc_info["vendor"] if soc_info else None) or dt_vendor or armio_vendor or gpu_vendor or "Unknown"
    soc_name = soc_info["name"] if soc_info else resolved_soc_id
    soc_name_zh = soc_info["name_zh"] if soc_info else resolved_soc_id
    gpu_hint = soc_info["gpu"] if soc_info else ""
    core_layout_hint = soc_info["cores"] if soc_info else ""
    process_node = soc_info["process"] if soc_info else ""

    if board_entry:
        device_name = board_entry["title"]
        device_name_zh = board_entry.get("title_zh") or device_name
    elif req.claimed_device.strip():
        device_name = req.claimed_device.strip()
        device_name_zh = device_name
    elif req.dt_model and not APPLE_COMPAT_RE.match(req.dt_model.strip()):
        device_name = req.dt_model.strip()
        device_name_zh = device_name
    elif board_codename:
        device_name = f"{board_codename} ({resolved_soc_id})"
        device_name_zh = device_name
    elif resolved_soc_id != "UNKNOWN":
        device_name = f"{soc_name} Device"
        device_name_zh = f"{soc_name_zh} 设备"
    else:
        device_name = "Browser Test Device"
        device_name_zh = "当前浏览器设备"

    isa_check = "unverified"
    reported_isa = {f.strip().lower() for f in req.isa_features if f and f.strip()}
    if soc_info and reported_isa:
        expected = {f.lower() for f in soc_info.get("expected_isa", []) if f.lower() != "sve2"}
        if expected:
            matched = expected & reported_isa
            isa_check = "passed" if (len(matched) / len(expected)) >= 0.8 else "partial"

    is_mobile_non_apple_gpu = bool(gpu_soc_id and gpu_vendor not in {None, "Apple"})
    is_unixnu = bool(
        non_apple_compat
        or is_mobile_non_apple_gpu
        or "BCM2837" in req.kernel_version.upper()
        or "UNIXNU" in req.kernel_version.upper()
        or (req.page_size_bytes == 4096 and bool(compat_list))
    )
    if not is_unixnu and compat_list:
        warnings.append("Environment looks like stock Apple Silicon rather than UniXNU.")

    return SocResolution(
        soc_id=resolved_soc_id,
        soc_name=soc_name,
        soc_name_zh=soc_name_zh,
        soc_vendor=soc_vendor,
        board_codename=board_codename or "unknown",
        device_name=device_name,
        device_name_zh=device_name_zh,
        spoofed_apple_board=spoofed_apple,
        is_unixnu=is_unixnu,
        confidence=confidence,  # type: ignore[arg-type]
        method=" + ".join(method_parts),
        gpu_hint=gpu_hint,
        core_layout_hint=core_layout_hint,
        process_node=process_node,
        isa_check=isa_check,  # type: ignore[arg-type]
        warnings=warnings,
    )
