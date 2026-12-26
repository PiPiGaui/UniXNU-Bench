"""Parser for raw terminal probe output (`probe.sh` & `probe.ps1`) across UniXNU, macOS/Hackintosh, iOS/iPadOS, Android, HarmonyOS, Windows/WoA, and Linux."""

from __future__ import annotations

import json
import re
from typing import Any

from .models import OsFamily, SocResolveRequest
from .soc_resolver import parse_ioreg_text, resolve_soc

SECTION_RE = re.compile(r"^===([A-Z0-9_]+)===\s*$")
QUOTED_STR_RE = re.compile(r'"([^"]+)"')
HEX_COMPAT_RE = re.compile(r'"compatible"\s*=\s*<([0-9a-fA-F\s]+)>')
HEX_MODEL_RE = re.compile(r'"model"\s*=\s*<([0-9a-fA-F\s]+)>')
PLIST_KV_RE = re.compile(r"<key>([^<]+)</key>\s*<string>([^<]*)</string>", re.S)
METAL_PLUGIN_RE = re.compile(r'"MetalPluginName"\s*=\s*"([^"]+)"')
IO_PROVIDER_RE = re.compile(r'"IOProviderClass"\s*=\s*"([^"]+)"')
AGX_CLASS_RE = re.compile(r'"IOClass"\s*=\s*"([^"]+)"')
MODEL_PROP_RE = re.compile(r'"model"\s*=\s*"([^"]+)"')

ARM_ISA_MAP = {
    "hw.optional.advsimd": "neon",
    "hw.optional.neon": "neon",
    "hw.optional.arm.feat_dotprod": "dotprod",
    "hw.optional.arm.feat_i8mm": "i8mm",
    "hw.optional.arm.feat_bf16": "bf16",
    "hw.optional.arm.feat_aes": "aes",
    "hw.optional.arm.feat_pmull": "aes",
    "hw.optional.arm.feat_sha3": "sha3",
    "hw.optional.arm.feat_sha256": "sha2",
    "hw.optional.arm.feat_sha512": "sha2",
    "hw.optional.arm.feat_fp16": "fp16",
    "hw.optional.arm.feat_sve2": "sve2",
    "hw.optional.arm.feat_lse": "lse",
    "hw.optional.arm.feat_crc32": "crc32",
    "hw.optional.armv8_crc32": "crc32",
    "hw.optional.armv8_1_atomics": "lse",
    "hw.optional.armv8_2_sha3": "sha3",
    "hw.optional.armv8_2_fhm": "fp16",
}


def _split_sections(raw: str) -> dict[str, str]:
    sections: dict[str, list[str]] = {}
    current = "ROOT"
    sections[current] = []
    for line in raw.replace("\r\n", "\n").split("\n"):
        m = SECTION_RE.match(line.strip())
        if m:
            current = m.group(1)
            sections.setdefault(current, [])
            continue
        sections.setdefault(current, []).append(line)
    return {k: "\n".join(v).strip() for k, v in sections.items()}


def _decode_ioreg_hex_strings(hex_blob: str) -> list[str]:
    clean = re.sub(r"\s+", "", hex_blob)
    if not clean or len(clean) % 2 != 0:
        return []
    try:
        raw = bytes.fromhex(clean)
    except ValueError:
        return []
    parts = [p.decode("utf-8", "ignore").strip() for p in raw.split(b"\x00")]
    return [p for p in parts if p and all(32 <= ord(ch) < 127 for ch in p)]


def _parse_sysctl_block(text: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in text.splitlines():
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        key = k.strip().lower()
        val = v.strip()
        if key:
            out[key] = val
    return out


def _parse_sw_vers(text: str, plist_text: str) -> tuple[str, str, str]:
    name = ""
    ver = ""
    build = ""
    for line in text.splitlines():
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        kl = k.strip().lower()
        if kl == "productname":
            name = v.strip()
        elif kl == "productversion":
            ver = v.strip()
        elif kl == "buildversion":
            build = v.strip()
    if (not name or not ver) and plist_text:
        kv = {k.strip(): v.strip() for k, v in PLIST_KV_RE.findall(plist_text)}
        name = name or kv.get("ProductName", "")
        ver = ver or kv.get("ProductVersion", "")
        build = build or kv.get("ProductBuildVersion", "")
    return name, ver, build


def _parse_kv_lines(text: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in text.splitlines():
        if "=" not in line:
            continue
        k, v = line.split("=", 1)
        key = k.strip().lower()
        val = v.strip().strip('"').strip("'")
        if key and val:
            out[key] = val
    return out


def _infer_os_family(
    product_name: str,
    spoofed_model: str,
    uname_text: str,
    android_props: dict[str, str],
    harmony_props: dict[str, str],
    win_info: dict[str, str],
    linux_os: dict[str, str],
) -> OsFamily:
    if win_info:
        return "Windows"
    if harmony_props.get("const.ohos.fullname") or harmony_props.get("const.product.software.version") or "harmony" in (android_props.get("ro.build.display.id", "").lower()):
        return "HarmonyOS"

    pn = product_name.lower()
    sm = spoofed_model.lower()
    uname_tokens = uname_text.strip().split()
    sysname = uname_tokens[0].lower() if uname_tokens else ""
    # Strip nodename/hostname (token #2) so a Mac/Linux host named "Android-MacBook" is NEVER misclassified as Android!
    uname_no_host = " ".join([uname_tokens[0], *uname_tokens[2:]]) if len(uname_tokens) > 2 else uname_text

    # Check Apple / Darwin OSes before Android/Linux
    if "ipados" in pn or sm.startswith("ipad"):
        return "iPadOS"
    if "iphone" in pn or "ios" in pn or sm.startswith("iphone"):
        return "iOS"
    if "macos" in pn or "mac os" in pn or sm.startswith("mac") or sysname == "darwin":
        return "macOS"

    if android_props.get("ro.build.version.release") or (sysname == "linux" and "android" in uname_no_host.lower()):
        return "Android"
    if sysname == "linux" or linux_os:
        return "Linux"
    return "Other"


def parse_terminal_probe(raw_text: str) -> dict[str, Any]:
    """Parse raw `probe.sh` report into verified OS, hardware, and SoC resolution structures."""
    sec = _split_sections(raw_text)

    # Optional pre-parsed JSON from `unixnu-probe` binary (ideal for iOS/iPadOS)
    probe_json: dict[str, Any] = {}
    if sec.get("UNIXNU_PROBE_JSON"):
        try:
            loaded = json.loads(sec["UNIXNU_PROBE_JSON"])
            if isinstance(loaded, dict):
                probe_json = loaded
        except Exception:
            pass

    sysctl_map = _parse_sysctl_block(sec.get("SYSCTL", ""))
    sysctl_arm = _parse_sysctl_block(sec.get("SYSCTL_ARM", ""))
    android_props = _parse_kv_lines(sec.get("ANDROID_PROPS", ""))
    harmony_props = _parse_kv_lines(sec.get("HARMONY_PROPS", ""))
    win_info = _parse_kv_lines(sec.get("WINDOWS_INFO", ""))
    linux_os = _parse_kv_lines(sec.get("LINUX_OS", ""))
    hackintosh_raw = sec.get("HACKINTOSH", "")
    linux_cpuinfo = sec.get("LINUX_CPUINFO", "")
    linux_gpu = sec.get("LINUX_GPU", "").strip()
    uname_text = sec.get("UNAME", "")
    arch_raw = (
        win_info.get("arch")
        or (sec.get("ARCH", "").strip().splitlines()[0] if sec.get("ARCH", "").strip() else "")
        or android_props.get("ro.product.cpu.abi")
        or harmony_props.get("const.product.cpu.abilist", "").split(",")[0]
        or sysctl_map.get("hw.machine")
        or ""
    ).strip()
    prod_name, prod_ver, prod_build = _parse_sw_vers(
        sec.get("SW_VERS", ""),
        sec.get("SYSTEM_VERSION_PLIST", ""),
    )

    # 1. Extract IODeviceTree:/ compatible & model
    dt_compatible: list[str] = list(probe_json.get("dt_compatible") or [])
    dt_model = str(probe_json.get("dt_model") or "")
    ioreg_plat = sec.get("IOREG_PLATFORM", "")
    if not dt_compatible and ioreg_plat:
        dt_compatible, parsed_model = parse_ioreg_text(ioreg_plat)
        if not dt_model and parsed_model:
            dt_model = parsed_model
        if not dt_compatible:
            m_hex = HEX_COMPAT_RE.search(ioreg_plat)
            if m_hex:
                dt_compatible = _decode_ioreg_hex_strings(m_hex.group(1))
        if not dt_model:
            m_mhex = HEX_MODEL_RE.search(ioreg_plat)
            if m_mhex:
                decoded = _decode_ioreg_hex_strings(m_mhex.group(1))
                if decoded:
                    dt_model = decoded[0]

    # Linux / Android Termux fallback (/proc/device-tree/compatible + Android getprop)
    if not dt_compatible and sec.get("DT_COMPATIBLE"):
        dt_compatible = [line.strip() for line in sec["DT_COMPATIBLE"].splitlines() if line.strip()][:32]
    if not dt_model and sec.get("DT_MODEL"):
        dt_model = sec["DT_MODEL"].strip().splitlines()[0][:128]
    if android_props:
        # Add synthetic compatible entries from real Android ro.soc.model / ro.board.platform / ro.product.board
        a_soc = android_props.get("ro.soc.model") or android_props.get("ro.hardware.chipname") or android_props.get("ro.board.platform") or ""
        a_board = android_props.get("ro.product.board") or android_props.get("ro.product.device") or ""
        a_mfg = (android_props.get("ro.product.manufacturer") or "android").lower().replace(" ", "")
        if not dt_model and android_props.get("ro.product.model"):
            dt_model = f"{android_props.get('ro.product.manufacturer', '')} {android_props.get('ro.product.model', '')}".strip()[:128]
        if a_board and not any(a_board.lower() in c.lower() for c in dt_compatible):
            dt_compatible.append(f"{a_mfg},{a_board.lower()}")
        if a_soc and not any(a_soc.lower() in c.lower() for c in dt_compatible):
            low_soc = a_soc.lower()
            prefix = "qcom" if low_soc.startswith(("sm", "sdm", "msm", "qcs")) else "mediatek" if low_soc.startswith("mt") else "samsung" if low_soc.startswith("exynos") else "soc"
            dt_compatible.append(f"{prefix},{low_soc}")

    if harmony_props:
        h_model = f"{harmony_props.get('const.product.brand', '')} {harmony_props.get('const.product.model', '')}".strip()
        if not dt_model and h_model:
            dt_model = h_model[:128]
        h_hw = harmony_props.get("const.product.hardwareversion", "")
        if h_hw and not any(h_hw.lower() in c.lower() for c in dt_compatible):
            dt_compatible.append(f"hisilicon,{h_hw.lower()}")
    if win_info:
        w_mfg = win_info.get("manufacturer", "").strip()
        w_mod = win_info.get("model", "").strip()
        if not dt_model and (w_mfg or w_mod):
            dt_model = (w_mod if w_mfg.lower() in w_mod.lower() else f"{w_mfg} {w_mod}").strip()[:128]

    # 2. Extract CPU cores, RAM, page size, kernel version, spoofed model
    def _int_val(val: str | int | None, default: int) -> int:
        try:
            return int(str(val).strip())
        except Exception:
            return default

    cpu_cores = _int_val(
        probe_json.get("cpu_cores")
        or win_info.get("cpu_cores")
        or sysctl_map.get("hw.logicalcpu")
        or sysctl_map.get("hw.physicalcpu")
        or sysctl_map.get("hw.ncpu")
        or sec.get("LINUX_CORES"),
        8,
    )
    cpu_cores = max(1, min(256, cpu_cores))

    mem_bytes = _int_val(sysctl_map.get("hw.memsize"), 0)
    if probe_json.get("ram_mb"):
        ram_mb = _int_val(probe_json["ram_mb"], 8192)
    elif win_info.get("ram_mb"):
        ram_mb = _int_val(win_info["ram_mb"], 8192)
    elif mem_bytes > 0:
        ram_mb = max(512, round(mem_bytes / (1024 * 1024)))
    elif sec.get("LINUX_MEM_KB"):
        ram_mb = max(512, round(_int_val(sec["LINUX_MEM_KB"], 8388608) / 1024))
    else:
        ram_mb = 8192
    ram_mb = max(512, min(2097152, ram_mb))

    raw_page = _int_val(probe_json.get("page_size_bytes") or sysctl_map.get("hw.pagesize"), 4096)
    page_size_bytes = 16384 if raw_page == 16384 else 4096

    kernel_version = str(
        probe_json.get("kernel_version")
        or sysctl_map.get("kern.version")
        or (f"Windows NT {win_info.get('os_version', '')} ({arch_raw})".strip() if win_info else "")
        or (uname_text.splitlines()[0] if uname_text else "")
    )[:256]

    spoofed_model = str(
        probe_json.get("spoofed_model")
        or sysctl_map.get("hw.model")
        or dt_model
        or (dt_compatible[0] if dt_compatible else "")
    )[:64]

    os_family: OsFamily = probe_json.get("os_family") or _infer_os_family(
        prod_name, spoofed_model, uname_text, android_props, harmony_props, win_info, linux_os
    )
    win_ver_short = ""
    if win_info:
        cap = win_info.get("os_caption", "")
        bld = _int_val(win_info.get("os_build"), 0)
        if "11" in cap or bld >= 22000:
            win_ver_short = "11"
        elif "10" in cap:
            win_ver_short = "10"
        else:
            win_ver_short = win_info.get("os_version", "")

    harmony_ver = ""
    if harmony_props:
        m_hv = re.search(r"(\d+(?:\.\d+){0,2})", harmony_props.get("const.ohos.fullname", ""))
        harmony_ver = m_hv.group(1) if m_hv else ""

    os_version = str(
        probe_json.get("os_version")
        or win_ver_short
        or harmony_ver
        or android_props.get("ro.build.version.release")
        or prod_ver
        or linux_os.get("version_id")
        or sysctl_map.get("kern.osrelease")
        or ""
    )[:32]
    os_build = str(
        probe_json.get("os_build")
        or win_info.get("os_build")
        or android_props.get("ro.build.display.id")
        or prod_build
        or linux_os.get("pretty_name", "")[:32]
        or sysctl_map.get("kern.osversion")
        or ""
    )[:32]

    # 3. Extract ARM64 ISA features
    isa_set: set[str] = {str(x).lower() for x in (probe_json.get("isa_features") or []) if x}
    for k, v in sysctl_arm.items():
        if v.strip() == "1":
            mapped = ARM_ISA_MAP.get(k)
            if mapped:
                isa_set.add(mapped)
    isa_features = sorted(isa_set)

    # 4. Extract real GPU / MetalPluginName from IORegistry AGXAccelerator / IOAccelerator
    ioreg_gpu = sec.get("IOREG_GPU", "")
    metal_plugins = list(dict.fromkeys(METAL_PLUGIN_RE.findall(ioreg_gpu)))
    io_providers = list(dict.fromkeys(IO_PROVIDER_RE.findall(ioreg_gpu)))
    gpu_models = list(dict.fromkeys(MODEL_PROP_RE.findall(ioreg_gpu)))

    # Parse optional macOS/UniXNU system_profiler SPDisplaysDataType Metal capability summary
    metal_info: dict[str, str] = {}
    for line in sec.get("METAL_INFO", "").splitlines():
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        kl = k.strip().lower()
        val = v.strip()
        if not val:
            continue
        if kl in ("metal support", "metal", "metal family") and "metal_support" not in metal_info:
            metal_info["metal_support"] = val[:64]
        elif kl == "chipset model" and "chipset" not in metal_info:
            metal_info["chipset"] = val[:96]
        elif kl == "total number of cores" and "gpu_cores" not in metal_info:
            metal_info["gpu_cores"] = val[:24]

    # Parse native macOS/UniXNU legacy shader/framework translation availability
    shader_translation: dict[str, str] = {}
    st_raw = _parse_kv_lines(sec.get("SHADER_TRANSLATION", ""))
    for k, v in st_raw.items():
        if v in ("present", "missing"):
            shader_translation[k] = v

    gpu_name = ""
    gpu_backend = "None"
    gpu_count = 1
    vram_gb = 0
    if metal_plugins:
        plugin = metal_plugins[0]
        gpu_name = plugin
        if any(tok in plugin.lower() for tok in ("soft", "sw", "llvmpipe")):
            gpu_backend = "Software"
        else:
            gpu_backend = "NativeMetal"
    elif gpu_models:
        gpu_name = gpu_models[0]
        gpu_backend = "NativeMetal" if "apple" in gpu_name.lower() or "adreno" in gpu_name.lower() else "None"
    elif win_info.get("gpu_name"):
        gpu_name = win_info["gpu_name"][:180]
    elif linux_gpu:
        gpu_lines = [ln.strip() for ln in linux_gpu.splitlines() if ln.strip()]
        nv_entries: list[tuple[str, int]] = []
        for ln in gpu_lines:
            # nvidia-smi CSV: "NVIDIA RTX PRO 6000 Blackwell Server Edition, 97887" or name-only line
            if ":" not in ln[:10] and any(k in ln.lower() for k in ("nvidia", "rtx", "tesla", "h100", "h200", "b200", "a100", "l40", "quadro")):
                parts = [p.strip() for p in ln.rsplit(",", 1)]
                if len(parts) == 2 and parts[1].isdigit():
                    nv_entries.append((parts[0], int(parts[1])))
                else:
                    nv_entries.append((ln, 0))
        if nv_entries:
            gpu_count = len(nv_entries)
            total_mib = sum(m for _, m in nv_entries)
            vram_gb = round(total_mib / 1024) if total_mib > 0 else 0
            primary = nv_entries[0][0]
            vram_tag = f" ({vram_gb} GB VRAM)" if vram_gb > 0 else ""
            gpu_name = (f"{gpu_count}× {primary}{vram_tag}" if gpu_count > 1 else f"{primary}{vram_tag}")[:180]
        else:
            gpu_count = max(1, len(gpu_lines))
            primary = gpu_lines[0]
            gpu_name = (f"{gpu_count}× {primary}" if gpu_count > 1 else primary)[:180]

    cpu_compatibles: list[str] = list(probe_json.get("cpu_compatibles") or [])
    arm_io_compatibles: list[str] = list(probe_json.get("arm_io_compatibles") or [])

    # Extract CPU brand string across macOS/Hackintosh (sysctl), Windows (WMI), and Linux (/proc/cpuinfo)
    linux_cpu_model = ""
    for line in linux_cpuinfo.splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            if k.strip().lower() in ("model name", "hardware", "cpu model") and v.strip():
                linux_cpu_model = v.strip()
                break
    cpu_brand = (
        win_info.get("cpu_name")
        or sysctl_map.get("machdep.cpu.brand_string")
        or linux_cpu_model
        or ""
    ).strip()[:160]

    is_hackintosh = bool(
        os_family == "macOS"
        and (
            re.search(r"opencore|clover|virtualsmc|fakesmc|lilu|whatevergreen|applealc", hackintosh_raw, re.I)
            or "amd" in cpu_brand.lower()
        )
    )
    ua_model_hint = android_props.get("ro.product.model") or harmony_props.get("const.product.model") or ""
    claimed_android_soc = (
        android_props.get("ro.soc.model")
        or android_props.get("ro.hardware.chipname")
        or harmony_props.get("const.product.hardwareversion")
        or ""
    )

    resolution = resolve_soc(
        SocResolveRequest(
            dt_compatible=dt_compatible,
            dt_model=dt_model,
            cpu_compatibles=cpu_compatibles,
            arm_io_compatibles=arm_io_compatibles,
            isa_features=isa_features,
            gpu_renderer=" ".join([gpu_name, *metal_plugins, *io_providers, cpu_brand]).strip(),
            gpu_name=gpu_name,
            ua_model=ua_model_hint,
            os_family=os_family,
            kernel_version=kernel_version,
            page_size_bytes=page_size_bytes,
            arch=arch_raw,
            cpu_brand=cpu_brand,
            is_hackintosh=is_hackintosh,
            claimed_soc=claimed_android_soc if not dt_compatible else "",
        )
    )

    if resolution.gpu_hint and gpu_name and resolution.gpu_hint.lower() not in gpu_name.lower():
        gpu_name = f"{resolution.gpu_hint} ({gpu_name})"
    elif not gpu_name and resolution.gpu_hint and gpu_backend == "NativeMetal":
        gpu_name = resolution.gpu_hint

    os_info = {
        "family": os_family,
        "version": os_version,
        "build": os_build,
        "kernel_version": kernel_version,
        "page_size_bytes": page_size_bytes,
        "spoofed_model": spoofed_model,
    }
    hardware_info = {
        "arch": arch_raw,
        "cpu_brand": cpu_brand,
        "is_hackintosh": is_hackintosh,
        "dt_compatible": dt_compatible,
        "dt_model": dt_model,
        "cpu_compatibles": cpu_compatibles,
        "arm_io_compatibles": arm_io_compatibles,
        "isa_features": isa_features,
        "cpu_cores": cpu_cores,
        "ram_mb": ram_mb,
        "gpu_name": gpu_name,
        "gpu_renderer": " / ".join(x for x in [gpu_name, *io_providers] if x),
        "gpu_backend": gpu_backend,
        "gpu_count": gpu_count,
        "vram_gb": vram_gb,
        "metal_plugins": metal_plugins,
        "io_providers": io_providers,
        "metal_info": metal_info,
        "shader_translation": shader_translation,
    }

    return {
        "arch": arch_raw,
        "os": os_info,
        "hardware": hardware_info,
        "resolution": resolution.model_dump(),
        "has_device_tree": bool(dt_compatible),
    }
