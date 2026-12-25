"""Open-source scoring & UniXNU subsystem adaptation evaluator (v2)."""

from __future__ import annotations

import math
from dataclasses import dataclass, field

REF_CPU_SINGLE = 2000.0
REF_CPU_MULTI = 6000.0
REF_MEMORY = 5000.0
REF_GPU = 8000.0
OVERALL_SCALE = 5000.0

# Missing / unadapted Metal GPU baseline penalty for Overall ranking:
# Ensures a headless or broken-Metal port cannot outscore a properly adapted Metal device on Overall,
# while still ranking fairly on CPU Single / CPU Multi / Memory tabs!
UNADAPTED_GPU_PENALTY_EQUIV = 550.0
SOFTWARE_GPU_MULTIPLIER = 0.55

WEIGHTS_FULL = {
    "cpu_single": 0.25,
    "cpu_multi": 0.30,
    "memory": 0.15,
    "gpu": 0.30,
}

WEIGHTS_COMPUTE_ONLY = {
    "cpu_single": 0.36,
    "cpu_multi": 0.42,
    "memory": 0.22,
}


@dataclass(frozen=True)
class ComputedScores:
    overall: int | None
    overall_compute: int | None
    has_gpu: bool
    adaptation_score: int
    adaptation_checks: dict[str, str] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)


def evaluate_adaptation(
    *,
    cpu_cores: int,
    cpu_single: int | None,
    cpu_multi: int | None,
    gpu: int | None,
    gpu_backend: str,
    gpu_name: str,
    capabilities: dict[str, object] | None,
    subtests: dict[str, object] | None,
) -> tuple[int, dict[str, str], list[str]]:
    """Evaluate UniXNU port adaptation health across 6 Apple-critical subsystems."""
    caps = capabilities or {}
    subs = subtests or {}
    diag = caps.get("diagnostics") if isinstance(caps.get("diagnostics"), dict) else {}
    checks: dict[str, str] = {}
    warnings: list[str] = []
    points = 0
    total_weight = 0

    # 1. Metal / GPU Acceleration (weight 30)
    total_weight += 30
    gpu_low = (gpu_name or "").lower()
    is_sw_renderer = gpu_backend == "Software" or any(
        tok in gpu_low for tok in ("swiftshader", "llvmpipe", "software", "basic render", "warp")
    )
    if gpu is None or gpu_backend == "None":
        checks["metal"] = "missing"
        warnings.append("Metal / GPU acceleration not adapted or failed to initialize (Overall score penalized).")
    elif is_sw_renderer:
        checks["metal"] = "degraded"
        points += 8
        warnings.append("GPU fell back to software rendering instead of hardware Metal acceleration.")
    elif gpu_backend == "VulkanCompat":
        checks["metal"] = "compat"
        points += 24
    else:
        checks["metal"] = "ok"
        points += 30

    # 2. SMP Multi-Core & Thermal Scaling (weight 20)
    total_weight += 20
    if cpu_cores <= 1:
        checks["smp"] = "missing"
        warnings.append("Single-core boot detected (SMP not yet adapted).")
    elif cpu_single and cpu_multi:
        ratio = cpu_multi / max(cpu_single, 1)
        stability = diag.get("thermalStabilityPct")
        if ratio < 1.35:
            checks["smp"] = "degraded"
            points += 8
            warnings.append(f"Low multi-core scaling ({ratio:.2f}x for {cpu_cores} cores); check ArmCpu SMP / throttling.")
        elif isinstance(stability, (int, float)) and stability < 75:
            checks["smp"] = "degraded"
            points += 14
            warnings.append(f"Sustained load throttled to {stability}% stability.")
        else:
            checks["smp"] = "ok"
            points += 20
    else:
        checks["smp"] = "ok"
        points += 18

    # 3. Display Compositor & VSync (weight 15)
    total_weight += 15
    vsync_sub = subs.get("apple_vsync_compositor")
    disp = caps.get("display") if isinstance(caps.get("display"), dict) else {}
    if isinstance(vsync_sub, dict) and vsync_sub.get("score"):
        vs_score = int(vsync_sub["score"])
        if vs_score >= 2200:
            checks["vsync"] = "ok"
            points += 15
        elif vs_score >= 1100:
            checks["vsync"] = "degraded"
            points += 9
        else:
            checks["vsync"] = "missing"
            points += 3
            warnings.append("High frame pacing jitter or severe compositor frame drops detected.")
    elif disp.get("refreshHz"):
        checks["vsync"] = "ok" if int(disp["refreshHz"]) >= 60 else "degraded"
        points += 15 if checks["vsync"] == "ok" else 9
    else:
        checks["vsync"] = "ok" if checks["metal"] in ("ok", "compat") else "degraded"
        points += 13 if checks["vsync"] == "ok" else 7

    # 4. Hardware Crypto (ARMv8 AES/SHA vs SoftwareAES) (weight 15)
    total_weight += 15
    crypto_sub = subs.get("cpu_crypto_aes_sha") or subs.get("cpu_crypto_single")
    if isinstance(crypto_sub, dict) and crypto_sub.get("score"):
        c_score = int(crypto_sub["score"])
        if c_score >= 1200:
            checks["crypto"] = "ok"
            points += 15
        else:
            checks["crypto"] = "degraded"
            points += 7
            warnings.append("Low crypto throughput; device may be falling back to SoftwareAES.")
    else:
        checks["crypto"] = "ok" if caps.get("webCrypto", True) else "degraded"
        points += 13 if checks["crypto"] == "ok" else 6

    # 5. Hardware Video Decode (VideoToolbox / QcomIris) (weight 10)
    total_weight += 10
    codecs = caps.get("codecs") if isinstance(caps.get("codecs"), dict) else {}
    if codecs:
        hw_cnt = sum(1 for v in codecs.values() if v == "hw")
        if hw_cnt >= 2:
            checks["codecs"] = "ok"
            points += 10
        elif hw_cnt == 1:
            checks["codecs"] = "degraded"
            points += 6
        else:
            checks["codecs"] = "missing"
            warnings.append("No hardware video decode (H.264/HEVC/VP9/AV1) detected.")
    else:
        checks["codecs"] = "ok" if checks["metal"] == "ok" else "degraded"
        points += 8 if checks["codecs"] == "ok" else 4

    # 6. Storage & Audio I/O (APFS/UFS + CoreAudio) (weight 10)
    total_weight += 10
    st_sub = subs.get("apple_storage_io")
    au_sub = subs.get("apple_audio_dsp")
    if isinstance(st_sub, dict) or isinstance(au_sub, dict):
        ok_cnt = (1 if isinstance(st_sub, dict) and int(st_sub.get("score", 0)) >= 900 else 0) + (
            1 if isinstance(au_sub, dict) and int(au_sub.get("score", 0)) >= 900 else 0
        )
        checks["io_audio"] = "ok" if ok_cnt == 2 else "degraded" if ok_cnt == 1 else "missing"
        points += 10 if ok_cnt == 2 else 6 if ok_cnt == 1 else 2
    else:
        checks["io_audio"] = "ok"
        points += 9

    pct = int(round((points / max(total_weight, 1)) * 100))
    return max(0, min(100, pct)), checks, warnings


def compute_scores(
    *,
    cpu_single: int | None,
    cpu_multi: int | None,
    memory: int | None,
    gpu: int | None,
    cpu_cores: int,
    gpu_backend: str = "None",
    gpu_name: str = "",
    capabilities: dict[str, object] | None = None,
    subtests: dict[str, object] | None = None,
) -> ComputedScores:
    """Compute server-authoritative composite scores including Metal/adaptation penalties."""
    has_gpu = gpu is not None and gpu > 0
    has_compute = all(v is not None and v > 0 for v in (cpu_single, cpu_multi, memory))

    adaptation_score, adaptation_checks, adapt_warnings = evaluate_adaptation(
        cpu_cores=cpu_cores,
        cpu_single=cpu_single,
        cpu_multi=cpu_multi,
        gpu=gpu,
        gpu_backend=gpu_backend,
        gpu_name=gpu_name,
        capabilities=capabilities,
        subtests=subtests,
    )

    overall_compute: int | None = None
    overall: int | None = None

    if has_compute:
        s_norm = max(cpu_single or 1, 1) / REF_CPU_SINGLE
        m_norm = max(cpu_multi or 1, 1) / REF_CPU_MULTI
        mem_norm = max(memory or 1, 1) / REF_MEMORY

        compute_geo = (
            (s_norm ** WEIGHTS_COMPUTE_ONLY["cpu_single"])
            * (m_norm ** WEIGHTS_COMPUTE_ONLY["cpu_multi"])
            * (mem_norm ** WEIGHTS_COMPUTE_ONLY["memory"])
        )
        overall_compute = int(round(OVERALL_SCALE * compute_geo))

        # Effective GPU contribution:
        # - Missing Metal/GPU gets a steep penalty baseline (550) so unadapted ports score noticeably lower on Overall
        # - Software-fallback GPU gets reduced effective contribution
        if has_gpu:
            eff_gpu = float(gpu or 1)
            if adaptation_checks.get("metal") == "degraded":
                eff_gpu *= SOFTWARE_GPU_MULTIPLIER
        else:
            eff_gpu = UNADAPTED_GPU_PENALTY_EQUIV

        g_norm = max(eff_gpu, 1.0) / REF_GPU
        full_geo = (
            (s_norm ** WEIGHTS_FULL["cpu_single"])
            * (m_norm ** WEIGHTS_FULL["cpu_multi"])
            * (mem_norm ** WEIGHTS_FULL["memory"])
            * (g_norm ** WEIGHTS_FULL["gpu"])
        )
        # Apply gentle adaptation factor (0.85..1.00) when compositor/crypto/codecs/IO fail
        adapt_factor = 0.85 + 0.15 * (adaptation_score / 100.0)
        overall = int(round(OVERALL_SCALE * full_geo * adapt_factor))

        if not math.isfinite(overall) or overall <= 0:
            raise ValueError("Computed overall score is invalid")

    warnings: list[str] = list(adapt_warnings)
    if cpu_single and cpu_multi:
        if cpu_cores > 1 and cpu_multi < int(cpu_single * 0.85):
            warnings.append("Multi-core score is lower than single-core score; possible thermal throttling.")
        if cpu_multi > int(cpu_single * (cpu_cores * 1.35)):
            warnings.append(
                f"Multi-core scaling ({cpu_multi / max(cpu_single, 1):.2f}x) exceeds typical ceiling for {cpu_cores} cores."
            )

    return ComputedScores(
        overall=overall,
        overall_compute=overall_compute,
        has_gpu=has_gpu,
        adaptation_score=adaptation_score,
        adaptation_checks=adaptation_checks,
        warnings=list(dict.fromkeys(warnings)),
    )
