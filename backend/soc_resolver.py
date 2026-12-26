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
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?x1[\-\s]*85", re.I), "X1E-80-100", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?x1[\-\s]*45", re.I), "X1P-42-100", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?840|baldur\s*native\s*metal|gen80200", re.I), "SM8850", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?830", re.I), "SM8750", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?829", re.I), "SM8845", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?825", re.I), "SM8735", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?810", re.I), "SM7635", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?750", re.I), "SM8650", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?740", re.I), "SM8550", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?735", re.I), "SM8635", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?732", re.I), "SM7675", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?730", re.I), "SM8475", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?725", re.I), "SM7475", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?690", re.I), "SC8280XP", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?660", re.I), "SM8350", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?650", re.I), "SM8250", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?640", re.I), "SM8150", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?630", re.I), "SDM845", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?540", re.I), "MSM8998", "Qualcomm"),
    (re.compile(r"adreno\s*(?:\(tm\)\s*|™\s*)?(?:a)?512", re.I), "SDM660", "Qualcomm"),
    (re.compile(r"maleoon\s*920", re.I), "Kirin 9020", "HiSilicon"),
    (re.compile(r"maleoon\s*910", re.I), "Kirin 9000S", "HiSilicon"),
    (re.compile(r"immortalis[\s\-]*g925", re.I), "MT6991", "MediaTek"),
    (re.compile(r"immortalis[\s\-]*g720", re.I), "MT6989", "MediaTek"),
    (re.compile(r"mali[\s\-]*g78", re.I), "GS101", "Google"),
    (re.compile(r"mali[\s\-]*g76", re.I), "exynos9825", "Samsung"),
    (re.compile(r"mali[\s\-]*g57", re.I), "MT6833", "MediaTek"),
    (re.compile(r"mali[\s\-]*g52", re.I), "UMS512", "Unisoc"),
]

MODEL_TOKEN_RE = re.compile(r"\b([A-Z]{2,5}\d{3,5}[A-Z0-9]{0,4}|\d{5}[A-Z]{2,4}\d{1,3}[A-Z]?|SM-[A-Z]\d{3}[A-Z0-9]*|CPH\d{4}|PG[A-Z]\d{3}|PK[A-Z]\d{3}|2\d{6}[A-Z0-9]{2,4})\b")
IOREG_COMPAT_LINE_RE = re.compile(r'"compatible"\s*=\s*<([^>]+)>', re.I)
IOREG_MODEL_LINE_RE = re.compile(r'"model"\s*=\s*<([^>]+)>', re.I)
QUOTED_STR_RE = re.compile(r'"([^"]+)"')


def parse_ioreg_text(text: str) -> tuple[list[str], str]:
    """Parse raw macOS `ioreg -rd1 -c IOPlatformExpertDevice` output into (dt_compatible, dt_model)."""
    if not text or not text.strip():
        return [], ""
    compat: list[str] = []
    model = ""
    m_compat = IOREG_COMPAT_LINE_RE.search(text)
    if m_compat:
        compat = [s.strip() for s in QUOTED_STR_RE.findall(m_compat.group(1)) if s.strip()]
    else:
        # Also accept comma/newline separated raw compatible strings like: Mac17,11, lenovo,baldur, qcom,sm8850
        for tok in re.split(r"[\r\n]+", text.strip()):
            t = tok.strip().strip('"').strip("'")
            if "," in t and len(t) <= 64 and not t.startswith('"model"'):
                compat.append(t)
    m_model = IOREG_MODEL_LINE_RE.search(text)
    if m_model:
        found_models = [s.strip() for s in QUOTED_STR_RE.findall(m_model.group(1)) if s.strip()]
        if found_models:
            model = found_models[0]
    return compat[:32], model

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
        self.devices_by_model: dict[str, dict[str, Any]] = {}
        self.devices_list: list[dict[str, Any]] = devices_raw.get("devices", [])
        for dev in self.devices_list:
            board = (dev.get("board") or "").strip().lower()
            if board:
                self.devices_by_board[board] = dev
            title_blob = f"{dev.get('title', '')} {dev.get('title_zh', '')}"
            for tok in MODEL_TOKEN_RE.findall(title_blob):
                t_up = tok.upper()
                if t_up not in self.socs and t_up not in self.devices_by_model:
                    self.devices_by_model[t_up] = dev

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


def _extract_cpu_from_brand(brand_text: str) -> tuple[str | None, str | None]:
    """Normalize CPU brand string from sysctl / /proc/cpuinfo / Windows WMI (Intel, AMD, Apple, Qualcomm, Kirin)."""
    raw = re.sub(r"\(R\)|\(TM\)|\(tm\)|CPU|Processor|with\s+Radeon.*|@\s*[\d.]+\s*GHz|\d+-Core", " ", brand_text or "", flags=re.I)
    clean = re.sub(r"\s+", " ", raw).strip()
    if not clean:
        return None, None
    m_apple = re.search(r"Apple\s+(M\d+(?:\s+(?:Pro|Max|Ultra))?|A\d+(?:\s+Pro)?)", clean, re.I)
    if m_apple:
        return f"Apple {m_apple.group(1).strip()}", "Apple"
    m_intel_ultra = re.search(r"Core\s+Ultra\s+(\d+\s+\d{3}[A-Z]{0,3})", clean, re.I)
    if m_intel_ultra:
        return f"Core Ultra {m_intel_ultra.group(1).strip()}", "Intel"
    m_intel_core = re.search(r"Core\s+(i[3579]-\d{4,5}[A-Z0-9]{0,3}|[357]\s+\d{3}[A-Z]{0,2})", clean, re.I)
    if m_intel_core:
        return f"Core {m_intel_core.group(1).strip()}", "Intel"
    m_xeon = re.search(r"Xeon\s+([A-Z0-9\-]+(?:\s+[A-Z0-9\-]+)?)", clean, re.I)
    if m_xeon:
        return f"Xeon {m_xeon.group(1).strip()}", "Intel"
    m_intel_n = re.search(r"Intel\s+(N\d{3,4}|Pentium\s+\S+|Celeron\s+\S+)", clean, re.I)
    if m_intel_n:
        return f"Intel {m_intel_n.group(1).strip()}", "Intel"
    m_ryzen_tr = re.search(r"Ryzen\s+Threadripper\s+(?:PRO\s+)?(\d{4}[A-Z]{0,3})", clean, re.I)
    if m_ryzen_tr:
        return f"Threadripper {m_ryzen_tr.group(1).strip()}", "AMD"
    m_ryzen = re.search(r"Ryzen\s+(?:AI\s+)?([3579]\s+(?:HX\s+|MAX\+?\s+|PRO\s+)?\d{3,4}[A-Z0-9]{0,4})", clean, re.I)
    if m_ryzen:
        ryzen_num = re.sub(r"\s+", " ", m_ryzen.group(1)).strip()
        return f"Ryzen {ryzen_num}", "AMD"
    m_epyc = re.search(r"EPYC\s+(\d{4}[A-Z0-9]{0,3})", clean, re.I)
    if m_epyc:
        return f"EPYC {m_epyc.group(1).strip()}", "AMD"
    m_qcom = re.search(r"(Snapdragon\s+(?:X\s+(?:Elite|Plus)(?:\s*-\s*X1[EP]\d{5})?|8cx\s+Gen\s+\d|8\s+(?:Elite|Gen\s+\d)|7\+?\s+Gen\s+\d)|X1[EP]\d{5})", clean, re.I)
    if m_qcom:
        return re.sub(r"\s+", " ", m_qcom.group(1)).strip(), "Qualcomm"
    m_kirin = re.search(r"(Kirin\s*\d{3,4}[A-Z0-9]*)", clean, re.I)
    if m_kirin:
        return m_kirin.group(1).strip(), "HiSilicon"
    if "intel" in clean.lower():
        return clean[:44], "Intel"
    if "amd" in clean.lower():
        return clean[:44], "AMD"
    return (clean[:44], "Unknown") if len(clean) >= 3 else (None, None)


def _extract_desktop_gpu_fallback(gpu_text: str) -> tuple[str | None, str | None]:
    """Identify concise desktop/laptop GPU label when running browser-only on x86/Windows/Linux/Hackintosh."""
    if not gpu_text:
        return None, None
    clean = re.sub(r"\(R\)|\(TM\)|™|®", "", gpu_text, flags=re.I)
    clean = re.sub(r"\s+", " ", clean).strip()
    m_nv = re.search(
        r"\b(RTX\s*\d{4}(?:\s*(?:Ti|SUPER|Laptop|Max-Q))?|GTX\s*\d{3,4}(?:\s*(?:Ti|SUPER))?|RTX\s*[A-Z]?\d{4}\s*Ada|GeForce\s+MX\s*\d{3}|Quadro\s+\S+)\b",
        clean,
        re.I,
    )
    if m_nv:
        return re.sub(r"\s+", " ", m_nv.group(1)).strip(), "NVIDIA"
    m_amd = re.search(
        r"\b(Radeon\s+RX\s*\d{3,4}(?:\s*(?:XTX|XT|GRE|M|S))?|Radeon\s+(?:Pro\s+\S+|Vega\s*\d+|\d{3,4}[MS]|Graphics))\b",
        clean,
        re.I,
    )
    if m_amd:
        return re.sub(r"\s+", " ", m_amd.group(1)).strip(), "AMD"
    m_intel = re.search(
        r"\b(Intel\s+Arc\s+(?:Pro\s+)?[A-Z]?\d{2,4}[A-Z]?|Intel\s+Arc\s+Graphics|Intel\s+Iris\s+(?:Xe|Plus(?:\s+\d{3,4})?)|Iris\s+Xe|Intel\s+UHD\s+Graphics(?:\s+\d{3,4})?|Intel\s+HD\s+Graphics(?:\s+\d{3,4})?)\b",
        clean,
        re.I,
    )
    if m_intel:
        return re.sub(r"\s+", " ", m_intel.group(1)).strip(), "Intel"
    return None, None


def _extract_soc_from_gpu(gpu_text: str, catalog: SocCatalog) -> tuple[str | None, str | None, str]:
    if not gpu_text:
        return None, None, ""
    for regex, soc_id, vendor in GPU_RENDERER_TO_SOC:
        if regex.search(gpu_text):
            info = catalog.get_soc_info(soc_id)
            return (info["id"] if info else soc_id), vendor, f"gpu:{regex.pattern}"
    # Fallback for real Apple Silicon Macs (AGXMetalG13/G14/G15/G16 + Apple M1/M2/M3/M4 brand string)
    m_apple = re.search(r"Apple\s+(M\d+(?:\s+(?:Pro|Max|Ultra))?|A\d+(?:\s+Pro)?)", gpu_text, re.I)
    if m_apple:
        label = m_apple.group(1).strip()
        return f"Apple {label}", "Apple", "gpu:apple"
    m_agx = re.search(r"\bAGXMetal(G1[3-7][A-Z]?)\b", gpu_text)
    if m_agx:
        agx_map = {
            "G13G": "Apple M1", "G13S": "Apple M1 Pro", "G13C": "Apple M1 Max", "G13D": "Apple M1 Ultra",
            "G14G": "Apple M2", "G14S": "Apple M2 Pro", "G14C": "Apple M2 Max", "G14D": "Apple M2 Ultra",
            "G15G": "Apple M3", "G15S": "Apple M3 Pro", "G15C": "Apple M3 Max", "G15D": "Apple M3 Ultra",
            "G16G": "Apple M4", "G16S": "Apple M4 Pro", "G16C": "Apple M4 Max", "G16X": "Apple M4 Max", "G16D": "Apple M4 Ultra",
        }
        code = m_agx.group(1).upper()
        chip = agx_map.get(code, f"Apple Silicon ({code})")
        return chip, "Apple", f"gpu:agx:{code}"
    m_xnu_t = re.search(r"\bRELEASE_ARM64_(T\d{4})\b", gpu_text, re.I)
    if m_xnu_t:
        t_map = {
            "T8103": "Apple M1", "T6000": "Apple M1 Pro", "T6001": "Apple M1 Max", "T6002": "Apple M1 Ultra",
            "T8112": "Apple M2", "T6020": "Apple M2 Pro", "T6021": "Apple M2 Max", "T6022": "Apple M2 Ultra",
            "T8122": "Apple M3", "T6030": "Apple M3 Pro", "T6031": "Apple M3 Max", "T6034": "Apple M3 Max",
            "T8132": "Apple M4", "T6040": "Apple M4 Pro", "T6041": "Apple M4 Max", "T6042": "Apple M4 Ultra",
        }
        tcode = m_xnu_t.group(1).upper()
        return t_map.get(tcode, f"Apple Silicon ({tcode})"), "Apple", f"kernel:{tcode}"
    return None, None, ""


def _match_device_from_ua(ua_model: str, user_agent: str, catalog: SocCatalog) -> dict[str, Any] | None:
    blob = f"{ua_model} {user_agent}".strip()
    if not blob:
        return None
    for tok in MODEL_TOKEN_RE.findall(blob):
        hit = catalog.devices_by_model.get(tok.upper())
        if hit:
            return hit
    return None


def _is_masked_apple_gpu(gpu_text: str) -> bool:
    low = gpu_text.strip().lower()
    if not low:
        return True
    if low in {"apple gpu", "apple inc.", "apple software renderer", "metal"}:
        return True
    if re.search(r"angle\s*\([^)]*apple gpu", low):
        return True
    # Safari/WebKit + WebGPU often reports "Apple GPU / adreno adreno adreno adreno" with no GPU model digits
    if "apple gpu" in low and not re.search(r"\b(?:adreno\s*\d{3}|m\d+|a\d+|rtx|rx\s*\d|gtx)\b", low):
        return True
    return False


def resolve_soc(req: SocResolveRequest) -> SocResolution:
    """Resolve true SoC via IODeviceTree/ioreg -> devices.toml -> /arm-io -> WebGL/WebGPU -> UA model -> Repo link."""
    catalog = get_catalog()
    warnings: list[str] = []

    compat_list = [c.strip() for c in req.dt_compatible if c and c.strip()]
    dt_model = req.dt_model.strip()
    if not compat_list and req.ioreg_text.strip():
        parsed_compat, parsed_model = parse_ioreg_text(req.ioreg_text)
        compat_list = parsed_compat
        if not dt_model and parsed_model:
            dt_model = parsed_model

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

    gpu_text = f"{req.gpu_renderer} {req.gpu_name} {req.kernel_version}".strip()
    gpu_soc_id: str | None = None
    gpu_vendor: str | None = None
    if not dt_soc_id and not armio_soc_id and gpu_text:
        gpu_soc_id, gpu_vendor, _ = _extract_soc_from_gpu(gpu_text, catalog)

    brand_cpu_id: str | None = None
    brand_vendor: str | None = None
    if req.cpu_brand.strip():
        brand_cpu_id, brand_vendor = _extract_cpu_from_brand(req.cpu_brand)

    desktop_gpu_id: str | None = None
    desktop_gpu_vendor: str | None = None
    if not dt_soc_id and not armio_soc_id and not gpu_soc_id and not brand_cpu_id and gpu_text:
        desktop_gpu_id, desktop_gpu_vendor = _extract_desktop_gpu_fallback(gpu_text)

    ua_board_entry = None
    if not board_entry and (req.ua_model or req.user_agent):
        ua_board_entry = _match_device_from_ua(req.ua_model, req.user_agent, catalog)

    # Logged-in GitHub UniXNU-<board> repo auto-link when Safari/WebKit on macOS/iPadOS/iOS masks WebGL to "Apple GPU"
    repo_board_entry = None
    repo_board_key = req.board_hint.strip().lower()
    is_apple_os = req.os_family in {"macOS", "iPadOS", "iOS"}
    safari_masked = is_apple_os and _is_masked_apple_gpu(gpu_text)
    if is_apple_os and repo_board_key and repo_board_key in catalog.devices_by_board:
        repo_board_entry = catalog.devices_by_board[repo_board_key]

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
    elif brand_cpu_id:
        # If Qualcomm mobile CPU brand (e.g. WoA Snapdragon 7+ Gen 3) also has an exact catalog SoC via GPU (SM7675), prefer catalog ID
        if brand_vendor == "Qualcomm" and gpu_soc_id and catalog.get_soc_info(gpu_soc_id) and not catalog.get_soc_info(brand_cpu_id):
            resolved_soc_id = gpu_soc_id
            method_parts.append("Terminal CPU Probe + GPU SoC")
        else:
            resolved_soc_id = brand_cpu_id
            method_parts.append("Terminal CPU Probe (Hackintosh)" if req.is_hackintosh else "Terminal CPU Probe")
        confidence = "high"
    elif req.claimed_soc.strip():
        claimed = req.claimed_soc.strip()
        info = catalog.get_soc_info(claimed)
        resolved_soc_id = info["id"] if info else claimed
        method_parts.append("WebGL + User Confirmed" if gpu_soc_id else "User Selected SoC")
        confidence = "medium" if gpu_soc_id else "low"
    elif gpu_soc_id:
        resolved_soc_id = gpu_soc_id
        # Refine base SoC (e.g. SM8850 -> SM8850P) when UA model or UniXNU repo matches the same silicon family
        ref_entry = ua_board_entry or repo_board_entry
        if ref_entry and ref_entry.get("soc", "").lower().startswith(gpu_soc_id.lower()):
            resolved_soc_id = ref_entry["soc"]
            board_entry = ref_entry
            board_codename = ref_entry["board"]
            method_parts.append(f"WebGL/GPU + devices.toml({board_codename})")
        else:
            method_parts.append("WebGL/GPU Auto-Detect")
        confidence = "medium"
    elif ua_board_entry and ua_board_entry.get("soc") and ua_board_entry["soc"] != "UNKNOWN":
        board_entry = ua_board_entry
        board_codename = ua_board_entry["board"]
        resolved_soc_id = ua_board_entry["soc"]
        method_parts.append(f"Browser Model + devices.toml({board_codename})")
        confidence = "medium"
    elif safari_masked and (repo_board_entry or req.soc_hint.strip()):
        if repo_board_entry and repo_board_entry.get("soc") and repo_board_entry["soc"] != "UNKNOWN":
            board_entry = repo_board_entry
            board_codename = repo_board_entry["board"]
            resolved_soc_id = repo_board_entry["soc"]
        else:
            info = catalog.get_soc_info(req.soc_hint.strip())
            resolved_soc_id = info["id"] if info else req.soc_hint.strip().upper()
            board_codename = repo_board_key or board_codename
        method_parts.append(f"GitHub Repo (UniXNU-{board_codename or 'port'}) · Safari Masked GPU")
        confidence = "medium"
        warnings.append(
            "Safari/WebKit privacy-masks WebGL renderer to 'Apple GPU'; resolved via your linked UniXNU repo. "
            "Use Terminal Hardware Verification for exact IODeviceTree High confidence."
        )
    elif desktop_gpu_id:
        resolved_soc_id = desktop_gpu_id
        method_parts.append("Browser GPU Detect (Run Terminal Probe for CPU Model)")
        confidence = "low"
    else:
        resolved_soc_id = "UNKNOWN"
        method_parts.append("Safari Masked GPU" if safari_masked else "Browser Generic")
        confidence = "low"
        if safari_masked:
            warnings.append(
                "Safari/WebKit masks WebGL renderer to 'Apple GPU'. Use Terminal Hardware Verification to read exact SoC/CPU."
            )
        else:
            warnings.append(
                "Could not detect SoC/CPU automatically from browser GPU; run Terminal Hardware Verification for exact CPU & board ID."
            )

    decoded_midrs = [m for m in (decode_midr(x) for x in req.midr_el1) if m]
    if decoded_midrs:
        method_parts.append("MIDR_EL1")

    soc_info = catalog.get_soc_info(resolved_soc_id)
    soc_vendor = (
        (soc_info["vendor"] if soc_info else None)
        or dt_vendor
        or armio_vendor
        or brand_vendor
        or gpu_vendor
        or desktop_gpu_vendor
        or "Unknown"
    )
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
    elif dt_model and not APPLE_COMPAT_RE.match(dt_model):
        device_name = dt_model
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

    arch_low = (req.arch or "").strip().lower()
    is_x86_arch = arch_low in {"x86", "x86_64", "amd64", "x64", "i386", "i686"} or "X86_64" in req.kernel_version.upper()
    is_arm_arch = arch_low in {"arm", "arm64", "aarch64", "arm64-v8a"}
    is_mobile_non_apple_gpu = bool(gpu_soc_id and gpu_vendor not in {None, "Apple"})
    is_hackintosh = bool(
        req.os_family == "macOS"
        and (
            req.is_hackintosh
            or (brand_vendor == "AMD")
            or (is_x86_arch and desktop_gpu_vendor == "NVIDIA")
        )
    )
    is_unixnu = (
        False
        if (req.os_family in {"Android", "HarmonyOS", "Windows", "Linux", "Other"} or is_x86_arch or is_hackintosh)
        else bool(
            non_apple_compat
            or is_mobile_non_apple_gpu
            or bool(repo_board_entry and safari_masked)
            or "BCM2837" in req.kernel_version.upper()
            or "UNIXNU" in req.kernel_version.upper()
            or (req.page_size_bytes == 4096 and bool(compat_list))
        )
    )

    if is_unixnu:
        platform_type = "unixnu"
    elif is_hackintosh:
        platform_type = "hackintosh"
    elif req.os_family in {"macOS", "iPadOS", "iOS"}:
        platform_type = "apple_stock"
    elif req.os_family == "Windows":
        platform_type = "woa" if (is_arm_arch or soc_vendor == "Qualcomm" or is_mobile_non_apple_gpu) else "windows_x64"
    elif req.os_family == "HarmonyOS":
        platform_type = "harmonyos"
    elif req.os_family == "Android":
        platform_type = "android"
    elif req.os_family == "Linux":
        platform_type = "linux"
    else:
        platform_type = "other"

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
        platform_type=platform_type,
        confidence=confidence,  # type: ignore[arg-type]
        method=" + ".join(method_parts),
        gpu_hint=gpu_hint,
        core_layout_hint=core_layout_hint,
        process_node=process_node,
        isa_check=isa_check,  # type: ignore[arg-type]
        warnings=warnings,
    )
