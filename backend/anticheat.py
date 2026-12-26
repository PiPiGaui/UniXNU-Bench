"""Server-side anti-cheat, verifiable compute challenge, rate-limit policy, and anomaly auditor."""

from __future__ import annotations

import hashlib
import math
from dataclasses import dataclass, field
from datetime import datetime, timezone
from statistics import median
from typing import Any

# Minimum real wall-clock seconds required per mode (generous margin for fast chips, blocks scripted instant submits)
MIN_RUN_DURATION_SEC: dict[str, float] = {
    "overall": 55.0,
    "cpu_single": 15.0,
    "cpu_multi": 18.0,
    "memory": 14.0,
    "gpu": 11.0,
    "extreme": 30.0,
}

# Minimum progressive stage heartbeats expected before submission
MIN_HEARTBEATS: dict[str, int] = {
    "overall": 6,
    "cpu_single": 3,
    "cpu_multi": 3,
    "memory": 3,
    "gpu": 2,
    "extreme": 4,
}

# Sequential SHA-256 chain iterations (fast ~3ms in CPython, strictly sequential Proof-of-Execution in JS)
CHALLENGE_ITERS = 3000

# Proof protocol version (v2 binds the sequential PoE hash to mode + measured subtest payload)
PROOF_VERSION = 2

# Anti-bot GitHub account age gate (bypassed if user owns any UniXNU-* adapted repository)
MIN_GITHUB_ACCOUNT_AGE_DAYS = 14

# Rate limits (SQLite-backed across workers)
RATE_LIMITS = {
    "probe_create_user": (12, 3600),      # 12 probe sessions / user / hour
    "probe_report_ip": (30, 3600),        # 30 probe reports / IP / hour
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


def canonical_payload_string(mode: str, subtests: dict[str, Any]) -> str:
    """Deterministic UTF-8 representation of mode and measured subtests (key, milli-value, unit)."""
    parts = [f"mode={str(mode or '').strip()}"]
    for key in sorted(subtests.keys()):
        item = subtests.get(key) or {}
        try:
            val = float(item.get("value", 0.0))
        except (TypeError, ValueError):
            val = 0.0
        if not math.isfinite(val) or val < 0.0:
            val = 0.0
        milli = int(math.floor(val * 1000.0 + 0.5))
        unit = str(item.get("unit", "")).strip()
        parts.append(f"{key}={milli}:{unit}")
    return "\n".join(parts)


def compute_bound_proof_hash(base_hash: str, mode: str, subtests: dict[str, Any]) -> str:
    """Bind sequential PoE hash to the measured subtest payload to block in-transit tampering."""
    payload_digest = hashlib.sha256(canonical_payload_string(mode, subtests).encode("utf-8")).hexdigest()
    material = f"{base_hash.strip().lower()}:{payload_digest}"
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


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


def _clamp_score(val: float, max_val: int = 50000000) -> int:
    return min(max_val, max(80, int(round(val))))


def _geo_mean(nums: list[int]) -> int | None:
    valid = [n for n in nums if n and n > 0]
    if not valid:
        return None
    import math
    return int(round(math.exp(sum(math.log(n) for n in valid) / len(valid))))


# Canonical server-side subtest score formulas (recomputed from raw measured `value`, ignoring forged client scores)
# Uncapped ceilings so high-end x86/ARM64/desktop GPUs (RTX 5090, Threadripper, M4 Max, etc.) score freely.
def recompute_subtest_score(key: str, value: float, fallback_score: int, unit: str = "") -> int:
    import math
    import re

    v = float(value)
    if not math.isfinite(v) or v < 0.0:
        return 80
    if key == "cpu_int_sieve":
        return _clamp_score(v * 1.4, 500000)
    if key == "cpu_fp64_gemm":
        return _clamp_score(v * 1680.0, 500000)
    if key == "cpu_fp32_nbody":
        return _clamp_score(v * 580.0, 500000)
    if key == "cpu_fp32_accelerate_1t":
        return _clamp_score(v * 19.0, 500000)
    if key == "cpu_wasm_native":
        return _clamp_score(v * 0.46, 500000)
    if key == "cpu_crypto_aes_sha":
        return _clamp_score(v * 1.8, 500000)
    if key == "cpu_compress_json":
        return _clamp_score(v * 4.9, 500000)
    if key == "cpu_raytrace_1t":
        return _clamp_score(v * 105.0, 500000)
    if key == "cpu_multi_int_crypto":
        return _clamp_score(v * 1000.0 * 0.24)
    if key == "cpu_multi_fp64":
        return _clamp_score(v * 620.0)
    if key == "cpu_multi_accelerate":
        return _clamp_score(v * 13.0)
    if key == "cpu_multi_raytrace":
        return _clamp_score(v * 68.0)
    if key == "cpu_multi_compress":
        return _clamp_score(v * 6.5)
    if key == "cpu_multi_sustained":
        m_gf = re.search(r"([\d.]+)\s*GF\b", str(unit or ""), re.I)
        if m_gf:
            return _clamp_score(float(m_gf.group(1)) * 450.0, 1000000)
        return max(80, min(int(fallback_score), 50000))
    if key == "mem_seq_read":
        return _clamp_score(v * 185.0, 500000)
    if key == "mem_seq_write":
        return _clamp_score(v * 165.0, 500000)
    if key == "mem_stream_triad":
        return _clamp_score(v * 210.0, 500000)
    if key == "mem_cache_staircase":
        return _clamp_score(420000.0 / max(v, 5.0), 500000) if v > 0 else 80
    if key == "mem_multi_bw":
        return _clamp_score(v * 85.0, 500000)
    if key == "apple_storage_io":
        return _clamp_score(v * 14.0, 200000) if v > 0 else 400
    if key == "apple_audio_dsp":
        return _clamp_score(v * 68.0, 200000) if v > 0 else 300
    if key == "apple_vsync_compositor":
        return max(80, min(int(fallback_score), 12000))
    if key == "gpu_pso_compile":
        return _clamp_score(95000.0 / max(v, 1.0)) if v > 0 else 80
    if key == "gpu_shader_fp32":
        return _clamp_score(v * 135.0)
    if key == "gpu_raymarch_3d":
        return _clamp_score(v * 62.0)
    if key == "gpu_geometry_tris":
        return _clamp_score(v * 260.0)
    if key == "gpu_texture_fill":
        return _clamp_score(v * 9200.0)
    if key == "gpu_metal_fp32":
        return _clamp_score(v * 5.2)
    if key == "gpu_iosurface_blit":
        return _clamp_score(v * 160.0)
    if key == "gpu_webgpu_compute":
        return _clamp_score(v * 36.0)
    if key == "extreme_cpu_fp64":
        return _clamp_score(v * 640.0)
    if key == "extreme_cpu_wasm_crypto":
        return _clamp_score(v * 650.0)
    if key == "extreme_cpu_torture":
        m_gf = re.search(r"([\d.]+)\s*GF\b", str(unit or ""), re.I)
        if m_gf:
            return _clamp_score(float(m_gf.group(1)) * 680.0, 1000000)
        return max(80, min(int(fallback_score), 80000))
    if key == "extreme_gpu_fp32_burn":
        return _clamp_score(v * 10.0)
    if key == "extreme_gpu_raymarch":
        return _clamp_score(v * 18.0)
    if key == "extreme_gpu_vram_overdraw":
        return _clamp_score(v * 1800.0)
    if key == "extreme_gpu_webgpu_tflops":
        return _clamp_score(v * 10.0)
    return max(80, min(int(fallback_score), 100000))


CPU_1T_KEYS = {
    "cpu_int_sieve", "cpu_fp64_gemm", "cpu_fp32_nbody", "cpu_fp32_accelerate_1t",
    "cpu_wasm_native", "cpu_crypto_aes_sha", "cpu_compress_json", "cpu_raytrace_1t",
}
CPU_NT_KEYS = {
    "cpu_multi_int_crypto", "cpu_multi_fp64", "cpu_multi_accelerate",
    "cpu_multi_raytrace", "cpu_multi_compress", "cpu_multi_sustained",
}
MEM_KEYS = {
    "mem_seq_read", "mem_seq_write", "mem_stream_triad",
    "mem_cache_staircase", "mem_multi_bw",
}
GPU_KEYS = {
    "gpu_pso_compile", "gpu_shader_fp32", "gpu_raymarch_3d",
    "gpu_geometry_tris", "gpu_texture_fill", "gpu_metal_fp32",
    "gpu_iosurface_blit", "gpu_webgpu_compute",
}
EXTREME_CPU_KEYS = {
    "extreme_cpu_fp64", "extreme_cpu_wasm_crypto", "extreme_cpu_torture",
}
EXTREME_GPU_KEYS = {
    "extreme_gpu_fp32_burn", "extreme_gpu_raymarch", "extreme_gpu_vram_overdraw", "extreme_gpu_webgpu_tflops",
}


def server_recompute_scores(
    *,
    client_cpu_single: int | None,
    client_cpu_multi: int | None,
    client_memory: int | None,
    client_gpu: int | None,
    client_extreme: int | None = None,
    subtests: dict[str, dict[str, Any]],
) -> tuple[int | None, int | None, int | None, int | None, int | None, int | None, int | None, dict[str, dict[str, Any]]]:
    """Recompute every subtest & category score server-side from raw measured values so forged client scores are ignored."""
    if not subtests:
        return client_cpu_single, client_cpu_multi, client_memory, client_gpu, client_extreme, None, None, {}

    rebuilt: dict[str, dict[str, Any]] = {}
    b_1t: list[int] = []
    b_nt: list[int] = []
    b_mem: list[int] = []
    b_gpu: list[int] = []
    b_ex_cpu: list[int] = []
    b_ex_gpu: list[int] = []

    for k, item in subtests.items():
        val = float(item.get("value", 0))
        fb = int(item.get("score", 100))
        unit = str(item.get("unit", ""))
        sc = recompute_subtest_score(k, val, fb, unit)
        rebuilt[k] = {**item, "score": sc}
        if k in CPU_1T_KEYS:
            b_1t.append(sc)
        elif k in CPU_NT_KEYS:
            b_nt.append(sc)
        elif k in MEM_KEYS:
            b_mem.append(sc)
        elif k in GPU_KEYS:
            b_gpu.append(sc)
        elif k in EXTREME_CPU_KEYS:
            b_ex_cpu.append(sc)
        elif k in EXTREME_GPU_KEYS:
            b_ex_gpu.append(sc)

    ex_cpu = _geo_mean(b_ex_cpu) if b_ex_cpu else None
    ex_gpu = _geo_mean(b_ex_gpu) if b_ex_gpu else None
    ex_total: int | None = None
    if ex_cpu and ex_gpu:
        ex_total = _geo_mean([ex_cpu, ex_gpu])
    elif ex_cpu or ex_gpu:
        ex_total = ex_cpu or ex_gpu
    else:
        ex_total = client_extreme

    return (
        _geo_mean(b_1t) if b_1t else client_cpu_single,
        _geo_mean(b_nt) if b_nt else client_cpu_multi,
        _geo_mean(b_mem) if b_mem else client_memory,
        _geo_mean(b_gpu) if b_gpu else client_gpu,
        ex_total,
        ex_cpu,
        ex_gpu,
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
    gpu_count: int = 1,
    browser_cores: int | None,
    subtests: dict[str, dict[str, Any]],
) -> IntegrityAudit:
    """Detect physically impossible scores, clock-spoofing variance, and cross-machine core mismatches."""
    flags: list[str] = []
    g_cnt = max(1, int(gpu_count or 1))

    # 1. Impossible Multi / Single scaling
    if cpu_single and cpu_multi and cpu_single > 0:
        ratio = cpu_multi / cpu_single
        max_ratio = max(3.0, cpu_cores * 1.65)
        if ratio > max_ratio:
            flags.append(f"Impossible SMP scaling ({ratio:.1f}x on {cpu_cores} cores, limit {max_ratio:.1f}x)")

    # 2. Extreme subtest anomaly (single hand-edited / clock-spoofed subtest)
    for label, keyset, min_n, max_ratio in (
        ("CPU 1T", CPU_1T_KEYS, 4, 14.0),
        ("CPU NT", CPU_NT_KEYS, 3, 14.0),
        ("Memory", MEM_KEYS, 3, 18.0),
        ("GPU", GPU_KEYS, 3, 20.0),
    ):
        vals = [int(subtests[k]["score"]) for k in keyset if k in subtests]
        if len(vals) >= min_n:
            med = max(1.0, float(median(vals)))
            if max(vals) / med > max_ratio:
                flags.append(f"Abnormal {label} subtest outlier ({max(vals)} vs median {int(med)})")

    # 3. Sanity ceilings (scaled by GPU count so 4x/8x Blackwell/H200 clusters score freely while forged overflows get caught)
    if cpu_single and cpu_single > 150000:
        flags.append(f"CPU single score exceeds physical ceiling ({cpu_single})")
    if cpu_multi and cpu_multi > 5000000:
        flags.append(f"CPU multi score exceeds physical ceiling ({cpu_multi})")
    if memory and memory > 1000000:
        flags.append(f"Memory score exceeds physical ceiling ({memory})")
    if gpu and gpu > 2000000 * g_cnt:
        flags.append(f"GPU score exceeds physical ceiling ({gpu})")
    if "gpu_webgpu_compute" in subtests and float(subtests["gpu_webgpu_compute"].get("value", 0)) > 200000 * g_cnt:
        flags.append(f"GPU compute value exceeds realistic ceiling ({subtests['gpu_webgpu_compute'].get('value')} GFLOPS)")
    if "extreme_gpu_webgpu_tflops" in subtests and float(subtests["extreme_gpu_webgpu_tflops"].get("value", 0)) > 200000 * g_cnt:
        flags.append(f"Extreme GPU compute value exceeds realistic ceiling ({subtests['extreme_gpu_webgpu_tflops'].get('value')} GFLOPS)")
    if "mem_seq_read" in subtests and float(subtests["mem_seq_read"].get("value", 0)) > 3000:
        flags.append(f"Memory seq read exceeds physical bandwidth ceiling ({subtests['mem_seq_read'].get('value')} GB/s)")

    # 4. Browser logical cores vs terminal-verified cores mismatch (tolerant of SMT / browser clamping)
    if browser_cores and cpu_cores and browser_cores > int(cpu_cores * 2.1) + 4:
        flags.append(f"Browser reported {browser_cores} threads vs verified {cpu_cores} cores")

    return IntegrityAudit(status="flagged" if flags else "ok", flags=flags)
