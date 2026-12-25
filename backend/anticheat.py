"""Server-side anti-cheat, verifiable compute challenge, rate-limit policy, and anomaly auditor."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from statistics import median
from typing import Any

X86_ARCH_TOKENS = {"x86", "x86_64", "amd64", "i386", "i686", "x64", "ia32"}
ARM_ARCH_TOKENS = {"arm", "arm64", "aarch64", "arm64-v8a", "armv8", "armv9"}
X86_KERNEL_RE = re.compile(r"\b(?:x86_64|amd64|i386|i686|release_x86_64|development_x86_64)\b", re.I)
X86_UA_RE = re.compile(r"\b(?:windows nt|win64|wow64|x86_64|amd64|i686|i386|x86)\b", re.I)
ARM_UA_RE = re.compile(r"\b(?:arm64|aarch64|armv8|armv9)\b", re.I)
ARM_GPU_RE = re.compile(
    r"(?:qualcomm|adreno|mali[\s\-]*[gt]|immortalis|xclipse|powervr|apple\s+(?:m\d|a\d|gpu)|agxmetal|nativeadrenometal|baldurnativemetal)",
    re.I,
)
X86_GPU_RE = re.compile(
    r"(?:nvidia\s+(?:geforce|rtx|gtx|quadro|tesla)|"
    r"intel\(r\)\s*(?:uhd|iris|hd|arc)|intel\s+(?:uhd|iris|hd|arc)\s+graphics|"
    r"amd\s+radeon|radeon\s+rx|mesa\s+intel|microsoft\s+basic\s+render)",
    re.I,
)


def detect_x86_reason(
    *,
    arch: str = "",
    user_agent: str = "",
    gpu_name: str = "",
    gpu_renderer: str = "",
    kernel_version: str = "",
    os_family: str = "",
) -> str | None:
    """Return a rejection reason if the device is x86/x86_64; return None for ARM64 (including WoA Adreno D3D11 & macOS Safari)."""
    a = (arch or "").strip().lower()
    if a in X86_ARCH_TOKENS:
        return f"检测到 x86 架构（{arch}），UniXNU-Bench 仅允许 ARM64 设备（UniXNU / Android ARM64 / Apple Silicon / WoA ARM64）运行跑分。"

    kv = (kernel_version or "").strip()
    if kv and X86_KERNEL_RE.search(kv):
        return "检测到 x86_64 内核，禁止 x86 设备运行跑分。"

    gpu_blob = f"{gpu_name} {gpu_renderer}".strip()
    is_arm_gpu = bool(gpu_blob and ARM_GPU_RE.search(gpu_blob))
    if gpu_blob and not is_arm_gpu and X86_GPU_RE.search(gpu_blob):
        return f"检测到桌面 x86 显卡环境（{gpu_blob[:64]}），禁止 x86 设备运行跑分。"

    ua = (user_agent or "").strip()
    if ua:
        # Allow explicit ARM64 arch, ARM64 UA, or ARM SoC GPU (e.g. Qualcomm Adreno 732 Direct3D11 on Windows on ARM!)
        is_arm_explicit = a in ARM_ARCH_TOKENS or bool(ARM_UA_RE.search(ua)) or is_arm_gpu
        if not is_arm_explicit and X86_UA_RE.search(ua):
            return "检测到 x86/Windows/Linux-x64 浏览器环境，禁止 x86 设备运行跑分（仅支持 ARM64）。"
        if os_family == "Android" and re.search(r"\b(?:x86_64|x86|i686)\b", ua, re.I) and not is_arm_explicit:
            return "检测到 Android x86 环境，仅支持 ARM64 安卓设备。"

    return None

# Minimum real wall-clock seconds required per mode (generous margin for fast chips, blocks scripted instant submits)
MIN_RUN_DURATION_SEC: dict[str, float] = {
    "overall": 55.0,
    "cpu_single": 15.0,
    "cpu_multi": 18.0,
    "memory": 14.0,
    "gpu": 11.0,
}

# Minimum progressive stage heartbeats expected before submission
MIN_HEARTBEATS: dict[str, int] = {
    "overall": 6,
    "cpu_single": 3,
    "cpu_multi": 3,
    "memory": 3,
    "gpu": 2,
}

# Sequential SHA-256 chain iterations (fast ~3ms in CPython, strictly sequential Proof-of-Execution in JS)
CHALLENGE_ITERS = 3000

# Anti-bot GitHub account age gate (bypassed if user owns any UniXNU-* adapted repository)
MIN_GITHUB_ACCOUNT_AGE_DAYS = 14

# Rate limits (SQLite-backed across workers)
RATE_LIMITS = {
    "probe_create_user": (12, 3600),      # 12 probe sessions / user / hour
    "bench_start_user": (10, 3600),       # 10 bench starts / user / hour
    "bench_start_ip": (20, 3600),         # 20 bench starts / IP / hour
    "submit_cooldown_user": (1, 90),      # max 1 submit / user / 90s
    "submit_daily_user": (12, 86400),     # max 12 submits / user / 24h
    "submit_daily_ip": (24, 86400),       # max 24 submits / IP / 24h
}


def compute_challenge_hash(nonce: str, iters: int = CHALLENGE_ITERS) -> str:
    """Deterministic sequential SHA-256 chain: H_0 = sha256(nonce), H_k = sha256(H_{k-1} + ':' + k)."""
    h = hashlib.sha256(nonce.encode("utf-8")).digest()
    for i in range(1, iters + 1):
        h = hashlib.sha256(h + f":{i}".encode("ascii")).digest()
    return h.hex()


def check_github_account_eligible(user: dict[str, Any]) -> tuple[bool, str]:
    """Reject brand-new throwaway GitHub accounts (< 14 days old) unless they own a UniXNU-xxxx repo."""
    if user.get("unixnu_repos"):
        return True, ""
    created_raw = str(user.get("account_created_at") or "").strip()
    if not created_raw:
        return True, ""
    try:
        dt = datetime.fromisoformat(created_raw.replace("Z", "+00:00"))
        age_days = (datetime.now(timezone.utc) - dt).total_seconds() / 86400.0
        if age_days < MIN_GITHUB_ACCOUNT_AGE_DAYS:
            return (
                False,
                f"GitHub 账号注册未满 {MIN_GITHUB_ACCOUNT_AGE_DAYS} 天（当前 {int(age_days)} 天）且未检测到 UniXNU-* 适配仓库，为防止批量小号刷榜暂限制提交。",
            )
    except Exception:
        pass
    return True, ""


def _clamp_score(val: float, max_val: int = 180000) -> int:
    return min(max_val, max(80, int(round(val))))


def _geo_mean(nums: list[int]) -> int | None:
    valid = [n for n in nums if n and n > 0]
    if not valid:
        return None
    import math
    return int(round(math.exp(sum(math.log(n) for n in valid) / len(valid))))


# Canonical server-side subtest score formulas (recomputed from raw measured `value`, ignoring forged client scores)
def recompute_subtest_score(key: str, value: float, fallback_score: int) -> int:
    v = max(0.0, float(value))
    if key == "cpu_int_sieve":
        return _clamp_score(v * 1.4, 50000)
    if key == "cpu_fp64_gemm":
        return _clamp_score(v * 1680.0, 50000)
    if key == "cpu_fp32_nbody":
        return _clamp_score(v * 580.0, 50000)
    if key == "cpu_wasm_native":
        return _clamp_score(v * 0.46, 50000)
    if key == "cpu_crypto_aes_sha":
        return _clamp_score(v * 1.8, 50000)
    if key == "cpu_compress_json":
        return _clamp_score(v * 4.9, 50000)
    if key == "cpu_raytrace_1t":
        return _clamp_score(v * 105.0, 50000)
    if key == "cpu_multi_int_crypto":
        return _clamp_score(v * 1000.0 * 0.24)
    if key == "cpu_multi_fp64":
        return _clamp_score(v * 620.0)
    if key == "cpu_multi_raytrace":
        return _clamp_score(v * 68.0)
    if key == "cpu_multi_compress":
        return _clamp_score(v * 6.5)
    if key == "mem_seq_read":
        return _clamp_score(v * 185.0, 100000)
    if key == "mem_seq_write":
        return _clamp_score(v * 165.0, 100000)
    if key == "mem_stream_triad":
        return _clamp_score(v * 210.0, 100000)
    if key == "mem_cache_staircase":
        return _clamp_score(420000.0 / max(v, 14.0), 100000)
    if key == "mem_multi_bw":
        return _clamp_score(v * 85.0, 100000)
    if key == "apple_storage_io":
        return _clamp_score(v * 14.0, 40000) if v > 0 else 400
    if key == "apple_audio_dsp":
        return _clamp_score(v * 68.0, 40000) if v > 0 else 300
    if key == "gpu_pso_compile":
        return _clamp_score(95000.0 / max(v, 2.5))
    if key == "gpu_shader_fp32":
        return _clamp_score(v * 135.0)
    if key == "gpu_raymarch_3d":
        return _clamp_score(v * 62.0)
    if key == "gpu_geometry_tris":
        return _clamp_score(v * 260.0)
    if key == "gpu_texture_fill":
        return _clamp_score(v * 9200.0)
    if key == "gpu_webgpu_compute":
        return _clamp_score(v * 36.0)
    # cpu_multi_sustained & apple_vsync_compositor have composite formulas -> bounded sanity clamp
    return max(80, min(fallback_score, 180000))


CPU_1T_KEYS = {
    "cpu_int_sieve", "cpu_fp64_gemm", "cpu_fp32_nbody", "cpu_wasm_native",
    "cpu_crypto_aes_sha", "cpu_compress_json", "cpu_raytrace_1t",
}
CPU_NT_KEYS = {
    "cpu_multi_int_crypto", "cpu_multi_fp64", "cpu_multi_raytrace",
    "cpu_multi_compress", "cpu_multi_sustained",
}
MEM_KEYS = {
    "mem_seq_read", "mem_seq_write", "mem_stream_triad",
    "mem_cache_staircase", "mem_multi_bw",
}
GPU_KEYS = {
    "gpu_pso_compile", "gpu_shader_fp32", "gpu_raymarch_3d",
    "gpu_geometry_tris", "gpu_texture_fill", "gpu_webgpu_compute",
}


def server_recompute_scores(
    *,
    client_cpu_single: int | None,
    client_cpu_multi: int | None,
    client_memory: int | None,
    client_gpu: int | None,
    subtests: dict[str, dict[str, Any]],
) -> tuple[int | None, int | None, int | None, int | None, dict[str, dict[str, Any]]]:
    """Recompute every subtest & category score server-side from raw measured values so forged client scores are ignored."""
    if not subtests:
        return client_cpu_single, client_cpu_multi, client_memory, client_gpu, {}

    rebuilt: dict[str, dict[str, Any]] = {}
    b_1t: list[int] = []
    b_nt: list[int] = []
    b_mem: list[int] = []
    b_gpu: list[int] = []

    for k, item in subtests.items():
        val = float(item.get("value", 0))
        fb = int(item.get("score", 100))
        sc = recompute_subtest_score(k, val, fb)
        rebuilt[k] = {**item, "score": sc}
        if k in CPU_1T_KEYS:
            b_1t.append(sc)
        elif k in CPU_NT_KEYS:
            b_nt.append(sc)
        elif k in MEM_KEYS:
            b_mem.append(sc)
        elif k in GPU_KEYS:
            b_gpu.append(sc)

    return (
        _geo_mean(b_1t) if b_1t else client_cpu_single,
        _geo_mean(b_nt) if b_nt else client_cpu_multi,
        _geo_mean(b_mem) if b_mem else client_memory,
        _geo_mean(b_gpu) if b_gpu else client_gpu,
        rebuilt,
    )


@dataclass
class IntegrityAudit:
    status: str = "ok"  # "ok" | "flagged"
    flags: list[str] = field(default_factory=list)


def audit_submission_integrity(
    *,
    cpu_single: int | None,
    cpu_multi: int | None,
    memory: int | None,
    gpu: int | None,
    cpu_cores: int,
    browser_cores: int | None,
    subtests: dict[str, dict[str, Any]],
) -> IntegrityAudit:
    """Detect physically impossible scores, clock-spoofing variance, and cross-machine core mismatches."""
    flags: list[str] = []

    # 1. Impossible Multi / Single scaling
    if cpu_single and cpu_multi and cpu_single > 0:
        ratio = cpu_multi / cpu_single
        max_ratio = max(2.5, cpu_cores * 1.45)
        if ratio > max_ratio:
            flags.append(f"Impossible SMP scaling ({ratio:.1f}x on {cpu_cores} cores, limit {max_ratio:.1f}x)")

    # 2. Extreme single-core subtest anomaly (e.g. one hand-edited/clock-spoofed subtest)
    s1_scores = [int(subtests[k]["score"]) for k in CPU_1T_KEYS if k in subtests]
    if len(s1_scores) >= 4:
        med = max(1.0, float(median(s1_scores)))
        if max(s1_scores) / med > 8.5:
            flags.append(f"Abnormal CPU 1T subtest outlier ({max(s1_scores)} vs median {int(med)})")

    # 3. Physical hard ceilings (far above even desktop/M4 Max hardware)
    if cpu_single and cpu_single > 15000:
        flags.append(f"CPU single score exceeds physical browser ceiling ({cpu_single})")
    if cpu_multi and cpu_multi > 160000:
        flags.append(f"CPU multi score exceeds physical ceiling ({cpu_multi})")
    if memory and memory > 45000:
        flags.append(f"Memory score exceeds physical ceiling ({memory})")
    if "gpu_webgpu_compute" in subtests and float(subtests["gpu_webgpu_compute"].get("value", 0)) > 4500:
        flags.append(f"WebGPU compute value exceeds realistic ceiling ({subtests['gpu_webgpu_compute'].get('value')} GFLOPS)")
    if "mem_seq_read" in subtests and float(subtests["mem_seq_read"].get("value", 0)) > 250:
        flags.append(f"Memory seq read exceeds physical bandwidth ceiling ({subtests['mem_seq_read'].get('value')} GB/s)")

    # 4. Browser logical cores vs terminal-verified cores mismatch (cross-device smurf signal)
    if browser_cores and cpu_cores and browser_cores > int(cpu_cores * 1.5) + 2:
        flags.append(f"Browser reported {browser_cores} threads vs verified {cpu_cores} cores")

    return IntegrityAudit(status="flagged" if flags else "ok", flags=flags)
