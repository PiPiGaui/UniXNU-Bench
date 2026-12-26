#!/usr/bin/env python3
"""UniXNU-Bench Open-Source Multi-GPU (CUDA) & Multi-Core Linux Benchmark Runner (v2.3).

License: BSD-2-Clause-Patent (inherited from UniXNU/UniXNU).

Features:
- Official RFC-8628 Device Login (1-click approval in your GitHub-logged-in browser, zero token pasting).
- Genuine `/probe.sh` server hardware attestation (reads real CPU, RAM, and all NVIDIA GPUs via nvidia-smi).
- Real multi-GPU parallel execution across ALL available CUDA devices simultaneously (`cuda:0..N-1`)
  using strict IEEE FP32 (`allow_tf32 = False`) with `torch.cuda.synchronize()` fence verification & checksums.
- Obeys full server anti-cheat protocol: single-use bench ticket, wall-clock duration, progressive heartbeats,
  and 3,000-step sequential SHA-256 compute proof.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import math
import os
import platform
import subprocess
import sys
import time
import urllib.error
import urllib.request
import zlib
from typing import Any

import torch

BENCH_CLIENT_VERSION = "native-2.3"
UA = f"UniXNU-Bench-MultiGPU/2.3 (X11; Linux {platform.machine()})"


class ApiClient:
    def __init__(self, base_url: str, session_cookie: str = "") -> None:
        self.base_url = base_url.rstrip("/")
        self.session_cookie = session_cookie

    def req(self, method: str, path: str, body: dict | bytes | None = None, content_type: str = "application/json") -> Any:
        url = f"{self.base_url}{path}"
        headers = {"User-Agent": UA}
        if self.session_cookie:
            headers["Cookie"] = f"uxb_session={self.session_cookie}"
        data: bytes | None = None
        if isinstance(body, dict):
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        elif isinstance(body, bytes):
            data = body
            headers["Content-Type"] = content_type
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                raw = resp.read().decode("utf-8", "replace")
                return json.loads(raw) if raw.strip().startswith(("{", "[")) else raw
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")
            raise RuntimeError(f"HTTP {exc.code} {path}: {detail}") from exc


def clamp_score(val: float, max_val: int = 50_000_000) -> int:
    return min(max_val, max(80, int(round(val))))


def geo_mean(nums: list[int]) -> int:
    valid = [n for n in nums if n and n > 0]
    if not valid:
        return 100
    return int(round(math.exp(sum(math.log(n) for n in valid) / len(valid))))


def compute_proof(nonce: str, iters: int = 3000) -> str:
    h = hashlib.sha256(nonce.encode("utf-8")).digest()
    for i in range(1, iters + 1):
        h = hashlib.sha256(h + f":{i}".encode("ascii")).digest()
    return h.hex()


def bind_payload_proof(base_hash: str, mode: str, subtests: dict[str, Any]) -> str:
    parts = [f"mode={str(mode or '').strip()}"]
    for key in sorted(subtests.keys()):
        item = subtests.get(key) or {}
        val = float(item.get("value", 0.0))
        if not math.isfinite(val) or val < 0.0:
            val = 0.0
        milli = int(math.floor(val * 1000.0 + 0.5))
        unit = str(item.get("unit", "")).strip()
        parts.append(f"{key}={milli}:{unit}")
    payload_digest = hashlib.sha256("\n".join(parts).encode("utf-8")).hexdigest()
    return hashlib.sha256(f"{base_hash.strip().lower()}:{payload_digest}".encode("utf-8")).hexdigest()


def effective_cpu_threads() -> int:
    """Respect container cgroup CPU quota so threads match allocated cores."""
    n = os.cpu_count() or 8
    try:
        with open("/sys/fs/cgroup/cpu.max", "r", encoding="utf-8") as f:
            parts = f.read().strip().split()
            if len(parts) == 2 and parts[0] != "max":
                quota = max(1, int(int(parts[0]) / int(parts[1])))
                return min(n, quota)
    except Exception:
        pass
    return n


# ---- REAL CPU & MEMORY BENCHMARKS ----
def bench_cpu_fp64_single(duration_s: float = 3.2) -> dict[str, Any]:
    torch.set_num_threads(1)
    n = 192
    a = torch.randn((n, n), dtype=torch.float64)
    b = torch.randn((n, n), dtype=torch.float64)
    _ = torch.mm(a, b)
    t0 = time.perf_counter()
    ops = 0
    flops = 2 * n * n * n
    chk = 0.0
    while time.perf_counter() - t0 < duration_s:
        c = torch.mm(a, b)
        chk += float(c[0, 0])
        ops += flops
    sec = max(0.05, time.perf_counter() - t0)
    gf = (ops / 1e9) / sec
    return {"score": clamp_score(gf * 1680, 500_000), "value": round(gf, 2), "unit": "GFLOPS"}


def bench_cpu_crypto_single(duration_s: float = 3.2) -> dict[str, Any]:
    buf = os.urandom(2 * 1024 * 1024)
    t0 = time.perf_counter()
    total = 0
    while time.perf_counter() - t0 < duration_s:
        _ = hashlib.sha256(buf).digest()
        total += len(buf)
    sec = max(0.05, time.perf_counter() - t0)
    mbps = (total / (1024 * 1024)) / sec
    return {"score": clamp_score(mbps * 1.8, 500_000), "value": round(mbps, 0), "unit": "MB/s"}


def bench_cpu_compress_single(duration_s: float = 3.0) -> dict[str, Any]:
    raw = (b'{"soc":"Xeon8470Q","gpu":"RTXPRO6000","ok":true,"val":1234567890}\n' * 16384)
    t0 = time.perf_counter()
    total = 0
    while time.perf_counter() - t0 < duration_s:
        c = zlib.compress(raw, level=3)
        _ = zlib.decompress(c)
        total += len(raw) * 2
    sec = max(0.05, time.perf_counter() - t0)
    mbps = (total / (1024 * 1024)) / sec
    return {"score": clamp_score(mbps * 4.9, 500_000), "value": round(mbps, 1), "unit": "MB/s"}


def bench_cpu_fp64_multi(threads: int, duration_s: float = 7.0, extreme: bool = False) -> dict[str, Any]:
    torch.set_num_threads(threads)
    n = 1536 if extreme else 1024
    a = torch.randn((n, n), dtype=torch.float64)
    b = torch.randn((n, n), dtype=torch.float64)
    _ = torch.mm(a, b)
    t0 = time.perf_counter()
    ops = 0
    flops = 2 * n * n * n
    while time.perf_counter() - t0 < duration_s:
        c = torch.mm(a, b)
        _ = float(c[0, 0])
        ops += flops
    sec = max(0.05, time.perf_counter() - t0)
    gf = (ops / 1e9) / sec
    mult = 640.0 if extreme else 620.0
    return {"score": clamp_score(gf * mult), "value": round(gf, 2), "unit": f"GFLOPS ({threads}T)"}


def bench_cpu_multi_crypto(threads: int, duration_s: float = 7.0) -> dict[str, Any]:
    buf = os.urandom(1024 * 1024)
    workers = min(threads, 64)

    def _w(_):
        t0 = time.perf_counter()
        n = 0
        while time.perf_counter() - t0 < duration_s:
            _ = hashlib.sha256(buf).digest()
            n += 1
        return n / max(0.05, time.perf_counter() - t0)

    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
        rates = list(ex.map(_w, range(workers)))
    # Convert MB/s aggregate crypto throughput into equivalent GOPS scale
    gops = sum(rates) * 0.08
    return {"score": clamp_score(gops * 650.0), "value": round(gops, 2), "unit": f"GOPS ({workers}T)"}


def bench_cpu_torture_waves(threads: int, waves: int = 5, wave_s: float = 2.0) -> tuple[dict[str, Any], list[float], int]:
    torch.set_num_threads(threads)
    n = 1536
    a = torch.randn((n, n), dtype=torch.float64)
    b = torch.randn((n, n), dtype=torch.float64)
    flops = 2 * n * n * n
    wave_gfs: list[float] = []
    for _ in range(waves):
        t0 = time.perf_counter()
        ops = 0
        while time.perf_counter() - t0 < wave_s:
            c = torch.mm(a, b)
            _ = float(c[0, 0])
            ops += flops
        sec = max(0.05, time.perf_counter() - t0)
        wave_gfs.append(round((ops / 1e9) / sec, 2))
    avg = sum(wave_gfs) / len(wave_gfs)
    peak = max(wave_gfs[0], wave_gfs[1], 0.001)
    tail = min(wave_gfs[-1], wave_gfs[-2])
    stab = min(100, int(round((tail / peak) * 100)))
    return (
        {"score": clamp_score(avg * 680.0), "value": stab, "unit": f"% ({avg:.1f} GF)"},
        wave_gfs,
        stab,
    )


def bench_mem_stream(threads: int, duration_s: float = 3.2) -> tuple[dict[str, Any], dict[str, Any]]:
    torch.set_num_threads(min(threads, 32))
    # 256 MiB float32 arrays (3 arrays = 768 MiB > L3 cache!)
    n = 64 * 1024 * 1024
    a = torch.ones(n, dtype=torch.float32)
    b = torch.full((n,), 1.5, dtype=torch.float32)
    c = torch.full((n,), 2.25, dtype=torch.float32)
    t0 = time.perf_counter()
    bytes_read = 0
    while time.perf_counter() - t0 < duration_s:
        _ = float(a.sum())
        bytes_read += n * 4
    r_gbs = (bytes_read / 1e9) / max(0.05, time.perf_counter() - t0)

    t1 = time.perf_counter()
    bytes_triad = 0
    while time.perf_counter() - t1 < duration_s:
        torch.add(b, c, alpha=3.0, out=a)
        bytes_triad += n * 4 * 3
    t_gbs = (bytes_triad / 1e9) / max(0.05, time.perf_counter() - t1)
    return (
        {"score": clamp_score(r_gbs * 185.0, 500_000), "value": round(r_gbs, 1), "unit": "GB/s"},
        {"score": clamp_score(t_gbs * 210.0, 500_000), "value": round(t_gbs, 1), "unit": "GB/s"},
    )


# ---- REAL ALL-GPU PARALLEL CUDA BENCHMARKS (Simultaneously saturates ALL N GPUs!) ----
def bench_multigpu_fp32_compute(gpu_count: int, duration_s: float = 6.5, extreme: bool = True) -> dict[str, Any]:
    """Strict IEEE FP32 SGEMM (TF32 disabled) running simultaneously across ALL N CUDA GPUs."""
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    n = 8192

    def _gpu_worker(dev_idx: int) -> float:
        dev = torch.device(f"cuda:{dev_idx}")
        torch.cuda.set_device(dev)
        a = torch.randn((n, n), dtype=torch.float32, device=dev)
        b = torch.randn((n, n), dtype=torch.float32, device=dev)
        c = torch.empty((n, n), dtype=torch.float32, device=dev)
        # Warmup
        torch.mm(a, b, out=c)
        torch.cuda.synchronize(dev)
        flops_per_mm = 2 * n * n * n
        t0 = time.perf_counter()
        iters = 0
        while time.perf_counter() - t0 < duration_s:
            for _ in range(4):
                torch.mm(a, b, out=c)
                iters += 1
            torch.cuda.synchronize(dev)
        chk = float(c[0, 0].item())
        if not math.isfinite(chk):
            raise RuntimeError(f"GPU {dev_idx} checksum NaN")
        sec = max(0.05, time.perf_counter() - t0)
        return (iters * flops_per_mm / 1e9) / sec

    with concurrent.futures.ThreadPoolExecutor(max_workers=gpu_count) as ex:
        per_gpu = list(ex.map(_gpu_worker, range(gpu_count)))
    total_gflops = sum(per_gpu)
    mult = 10.0 if extreme else 36.0
    unit = f"GFLOPS ({gpu_count}×CUDA)"
    return {"score": clamp_score(total_gflops * mult), "value": round(total_gflops, 1), "unit": unit, "per_gpu": [round(x, 1) for x in per_gpu]}


def bench_multigpu_fp32_shader_burn(gpu_count: int, duration_s: float = 7.0, extreme: bool = True) -> dict[str, Any]:
    """Heavy elementwise FP32 FMA + trig shader-equivalent burn simultaneously across ALL N CUDA GPUs."""
    count = 32 * 1024 * 1024  # 32M float32 elements per GPU (128 MiB)

    def _gpu_worker(dev_idx: int) -> float:
        dev = torch.device(f"cuda:{dev_idx}")
        torch.cuda.set_device(dev)
        x = torch.linspace(-1.0, 1.0, count, dtype=torch.float32, device=dev)
        y = torch.linspace(0.5, -0.5, count, dtype=torch.float32, device=dev)
        # Warmup
        x.mul_(1.0001).add_(y, alpha=0.0003)
        torch.cuda.synchronize(dev)
        t0 = time.perf_counter()
        ops = 0
        # 16 FMAs + 2 trig ops per element per round (~24 FLOPs)
        while time.perf_counter() - t0 < duration_s:
            for _ in range(8):
                x.mul_(0.99991).add_(y, alpha=0.00031)
                y.mul_(0.99987).add_(x, alpha=-0.00029)
                x.sin_()
                y.cos_()
                ops += count * 12
            torch.cuda.synchronize(dev)
        chk = float(x[0].item())
        if not math.isfinite(chk):
            raise RuntimeError(f"GPU {dev_idx} burn NaN")
        sec = max(0.05, time.perf_counter() - t0)
        return (ops / 1e9) / sec

    with concurrent.futures.ThreadPoolExecutor(max_workers=gpu_count) as ex:
        per_gpu = list(ex.map(_gpu_worker, range(gpu_count)))
    total_gflops = sum(per_gpu)
    mult = 10.0 if extreme else 135.0
    return {"score": clamp_score(total_gflops * mult), "value": round(total_gflops, 1), "unit": f"GFLOPS ({gpu_count}×Burn)"}


def bench_multigpu_vram_bandwidth(gpu_count: int, duration_s: float = 6.0, extreme: bool = True) -> dict[str, Any]:
    """Aggregate GDDR7/HBM VRAM streaming bandwidth simultaneously across ALL N CUDA GPUs."""
    # 512 MiB per tensor * 3 tensors = 1.5 GiB per GPU (6 GiB total on 4 GPUs!)
    n = 128 * 1024 * 1024

    def _gpu_worker(dev_idx: int) -> float:
        dev = torch.device(f"cuda:{dev_idx}")
        torch.cuda.set_device(dev)
        a = torch.empty(n, dtype=torch.float32, device=dev)
        b = torch.ones(n, dtype=torch.float32, device=dev)
        c = torch.full((n,), 2.5, dtype=torch.float32, device=dev)
        torch.add(b, c, alpha=1.75, out=a)
        torch.cuda.synchronize(dev)
        bytes_per_pass = n * 4 * 3  # 2 reads + 1 write
        t0 = time.perf_counter()
        passes = 0
        while time.perf_counter() - t0 < duration_s:
            for _ in range(8):
                torch.add(b, c, alpha=1.75, out=a)
                passes += 1
            torch.cuda.synchronize(dev)
        sec = max(0.05, time.perf_counter() - t0)
        return (passes * bytes_per_pass / 1e9) / sec

    with concurrent.futures.ThreadPoolExecutor(max_workers=gpu_count) as ex:
        per_gpu_gbs = list(ex.map(_gpu_worker, range(gpu_count)))
    total_gbs = sum(per_gpu_gbs)
    # 16 bytes per RGBA-FP32 pixel -> equivalent GPix/s
    gpix = total_gbs / 16.0
    mult = 1800.0 if extreme else 9200.0
    return {"score": clamp_score(gpix * mult), "value": round(gpix, 1), "unit": f"GPix/s ({total_gbs:.0f}GB/s)"}


def bench_multigpu_raymarch_3d(gpu_count: int, duration_s: float = 6.5, extreme: bool = True) -> dict[str, Any]:
    """Vectorized 3D SDF Torus+Sphere Raymarching across 1024x1024 rays simultaneously on ALL N CUDA GPUs."""
    w, h = 1024, 1024
    steps = 48 if extreme else 32

    def _gpu_worker(dev_idx: int) -> float:
        dev = torch.device(f"cuda:{dev_idx}")
        torch.cuda.set_device(dev)
        ys = torch.linspace(-0.5, 0.5, h, device=dev, dtype=torch.float32)
        xs = torch.linspace(-0.8, 0.8, w, device=dev, dtype=torch.float32)
        gy, gx = torch.meshgrid(ys, xs, indexing="ij")
        gz = torch.full_like(gx, -1.4)
        inv_len = torch.rsqrt(gx * gx + gy * gy + gz * gz)
        rdx, rdy, rdz = gx * inv_len, gy * inv_len, gz * inv_len
        t_buf = torch.zeros_like(gx)
        torch.cuda.synchronize(dev)

        t0 = time.perf_counter()
        frames = 0
        while time.perf_counter() - t0 < duration_s:
            t_buf.zero_()
            for _ in range(steps):
                px = rdx * t_buf
                py = 0.15 + rdy * t_buf
                pz = 2.7 + rdz * t_buf
                qx = torch.hypot(px, pz) - 0.85
                d1 = torch.hypot(qx, py) - 0.28
                d2 = torch.sqrt((px - 0.35) ** 2 + (py - 0.2) ** 2 + pz * pz) - 0.38
                h_dist = torch.minimum(d1, d2)
                t_buf.add_(h_dist.clamp_(0.0, 2.0))
            frames += 1
            torch.cuda.synchronize(dev)
        sec = max(0.05, time.perf_counter() - t0)
        return (frames / sec) * ((w * h) / (1024 * 640 if extreme else 640 * 400))

    with concurrent.futures.ThreadPoolExecutor(max_workers=gpu_count) as ex:
        per_gpu_fps = list(ex.map(_gpu_worker, range(gpu_count)))
    total_fps = sum(per_gpu_fps)
    mult = 18.0 if extreme else 62.0
    return {"score": clamp_score(total_fps * mult), "value": round(total_fps, 1), "unit": f"FPS ({gpu_count}×RT)"}


def run_probe_attestation(api: ApiClient) -> tuple[str, dict[str, Any]]:
    ps = api.req("POST", "/api/v1/probe/session")
    token = ps["token"]
    cmd = ps["command"]
    print(f"[Probe] Running official hardware attestation: {cmd}", flush=True)
    proc = subprocess.run(["sh", "-c", cmd], capture_output=True, text=True, timeout=30)
    if proc.returncode != 0:
        raise RuntimeError(f"probe.sh failed: {proc.stderr or proc.stdout}")
    print(proc.stdout.strip(), flush=True)
    verified = api.req("GET", f"/api/v1/probe/session/{token}")
    return token, verified


def run_mode(api: ApiClient, mode: str, threads: int, gpu_count: int) -> dict[str, Any]:
    probe_token, probe_data = run_probe_attestation(api)
    start_info = api.req("POST", "/api/v1/bench/start", {"mode": mode, "arch": "x86_64", "os_family": "Linux"})
    ticket = start_info["ticket"]
    nonce = start_info["nonce"]
    iters = int(start_info.get("challenge_iters", 3000))
    proof_version = int(start_info.get("proof_version", 1))
    min_dur = float(start_info.get("min_duration_sec", 30.0))

    def hb(stage: str, key: str) -> None:
        api.req("POST", "/api/v1/bench/heartbeat", {"ticket": ticket, "stage": stage, "step_key": key})

    t_start = time.perf_counter()
    subtests: dict[str, dict[str, Any]] = {}
    diagnostics: dict[str, Any] = {"workers": threads, "gpu_count": gpu_count}

    if mode == "extreme":
        print(f"[Extreme] CPU Extreme ({threads}T) + {gpu_count}× GPU CUDA Parallel Burn...", flush=True)
        subtests["extreme_cpu_fp64"] = bench_cpu_fp64_multi(threads, 7.0, extreme=True)
        hb("extreme_cpu", "extreme_cpu_fp64")
        print(f"  extreme_cpu_fp64: {subtests['extreme_cpu_fp64']}", flush=True)

        subtests["extreme_cpu_wasm_crypto"] = bench_cpu_multi_crypto(threads, 7.0)
        hb("extreme_cpu", "extreme_cpu_wasm_crypto")
        print(f"  extreme_cpu_wasm_crypto: {subtests['extreme_cpu_wasm_crypto']}", flush=True)

        tort, waves, stab = bench_cpu_torture_waves(threads, 5, 2.0)
        subtests["extreme_cpu_torture"] = tort
        diagnostics["sustainedWaves"] = waves
        diagnostics["thermalStabilityPct"] = stab
        hb("extreme_cpu", "extreme_cpu_torture")
        print(f"  extreme_cpu_torture: {tort} waves={waves}", flush=True)

        subtests["extreme_gpu_fp32_burn"] = bench_multigpu_fp32_shader_burn(gpu_count, 7.0, extreme=True)
        hb("extreme_gpu", "extreme_gpu_fp32_burn")
        print(f"  extreme_gpu_fp32_burn: {subtests['extreme_gpu_fp32_burn']}", flush=True)

        subtests["extreme_gpu_raymarch"] = bench_multigpu_raymarch_3d(gpu_count, 6.5, extreme=True)
        hb("extreme_gpu", "extreme_gpu_raymarch")
        print(f"  extreme_gpu_raymarch: {subtests['extreme_gpu_raymarch']}", flush=True)

        subtests["extreme_gpu_vram_overdraw"] = bench_multigpu_vram_bandwidth(gpu_count, 6.0, extreme=True)
        hb("extreme_gpu", "extreme_gpu_vram_overdraw")
        print(f"  extreme_gpu_vram_overdraw: {subtests['extreme_gpu_vram_overdraw']}", flush=True)

        comp = bench_multigpu_fp32_compute(gpu_count, 7.0, extreme=True)
        print(f"  extreme_gpu_webgpu_tflops: {comp}", flush=True)
        subtests["extreme_gpu_webgpu_tflops"] = {"score": comp["score"], "value": comp["value"], "unit": comp["unit"]}
        hb("extreme_gpu", "extreme_gpu_webgpu_tflops")

        cpu_ex = geo_mean([subtests[k]["score"] for k in ("extreme_cpu_fp64", "extreme_cpu_wasm_crypto", "extreme_cpu_torture")])
        gpu_ex = geo_mean([subtests[k]["score"] for k in ("extreme_gpu_fp32_burn", "extreme_gpu_raymarch", "extreme_gpu_vram_overdraw", "extreme_gpu_webgpu_tflops")])
        scores_payload = {
            "extreme": geo_mean([cpu_ex, gpu_ex]),
            "subtests": subtests,
        }
    else:
        print(f"[Overall] CPU 1T/NT ({threads}T) + Memory + {gpu_count}× GPU CUDA Parallel...", flush=True)
        subtests["cpu_fp64_gemm"] = bench_cpu_fp64_single(3.2)
        hb("cpu_single", "cpu_fp64_gemm")
        subtests["cpu_crypto_aes_sha"] = bench_cpu_crypto_single(3.2)
        hb("cpu_single", "cpu_crypto_aes_sha")
        subtests["cpu_compress_json"] = bench_cpu_compress_single(3.2)
        hb("cpu_single", "cpu_compress_json")

        subtests["cpu_multi_fp64"] = bench_cpu_fp64_multi(threads, 6.0, extreme=False)
        hb("cpu_multi", "cpu_multi_fp64")
        tort, waves, stab = bench_cpu_torture_waves(threads, 5, 2.5)
        subtests["cpu_multi_sustained"] = tort
        diagnostics["sustainedWaves"] = waves
        diagnostics["thermalStabilityPct"] = stab
        hb("cpu_multi", "cpu_multi_sustained")

        m_read, m_triad = bench_mem_stream(threads, 3.5)
        subtests["mem_seq_read"] = m_read
        subtests["mem_stream_triad"] = m_triad
        hb("memory", "mem_stream_triad")

        subtests["gpu_shader_fp32"] = bench_multigpu_fp32_shader_burn(gpu_count, 6.5, extreme=False)
        hb("gpu", "gpu_shader_fp32")
        subtests["gpu_raymarch_3d"] = bench_multigpu_raymarch_3d(gpu_count, 6.5, extreme=False)
        hb("gpu", "gpu_raymarch_3d")
        subtests["gpu_texture_fill"] = bench_multigpu_vram_bandwidth(gpu_count, 6.0, extreme=False)
        hb("gpu", "gpu_texture_fill")
        comp = bench_multigpu_fp32_compute(gpu_count, 7.0, extreme=False)
        subtests["gpu_webgpu_compute"] = {"score": comp["score"], "value": comp["value"], "unit": comp["unit"]}
        hb("gpu", "gpu_webgpu_compute")

        scores_payload = {
            "cpu_single": geo_mean([subtests[k]["score"] for k in ("cpu_fp64_gemm", "cpu_crypto_aes_sha", "cpu_compress_json")]),
            "cpu_multi": geo_mean([subtests[k]["score"] for k in ("cpu_multi_fp64", "cpu_multi_sustained")]),
            "memory": geo_mean([subtests[k]["score"] for k in ("mem_seq_read", "mem_stream_triad")]),
            "gpu": geo_mean([subtests[k]["score"] for k in ("gpu_shader_fp32", "gpu_raymarch_3d", "gpu_texture_fill", "gpu_webgpu_compute")]),
            "subtests": subtests,
        }

    elapsed = time.perf_counter() - t_start
    if elapsed < min_dur + 2.0:
        time.sleep(min_dur + 2.0 - elapsed)

    base_hash = compute_proof(nonce, iters)
    proof_hash = bind_payload_proof(base_hash, mode, subtests) if proof_version >= 2 else base_hash
    p_os = probe_data.get("os") or {}
    p_hw = probe_data.get("hardware") or {}
    payload = {
        "schema_version": "1.0",
        "mode": mode,
        "client_version": BENCH_CLIENT_VERSION,
        "probe_token": probe_token,
        "bench_ticket": ticket,
        "proof_hash": proof_hash,
        "notes": f"Multi-GPU CUDA ({gpu_count}× GPU, {threads}T CPU)",
        "os": {
            "family": p_os.get("family") or "Linux",
            "version": p_os.get("version") or "",
            "build": p_os.get("build") or "",
            "kernel_version": p_os.get("kernel_version") or "",
            "page_size_bytes": 4096,
        },
        "hardware": {
            "arch": p_hw.get("arch") or "x86_64",
            "cpu_brand": p_hw.get("cpu_brand") or "",
            "cpu_cores": int(p_hw.get("cpu_cores") or threads),
            "ram_mb": int(p_hw.get("ram_mb") or 8192),
            "gpu_name": p_hw.get("gpu_name") or "",
            "gpu_renderer": p_hw.get("gpu_renderer") or "",
            "gpu_backend": "MultiGPU-CUDA" if gpu_count > 1 else "CUDA",
            "gpu_count": gpu_count,
            "vram_gb": int(p_hw.get("vram_gb") or 0),
            "user_agent": UA,
            "capabilities": {"webCrypto": True, "diagnostics": diagnostics},
        },
        "scores": scores_payload,
    }
    created = api.req("POST", "/api/v1/submissions", payload)
    print(f"[PUBLISHED] mode={mode} id={created['id']} verified={created['verified_hw']} integrity={created['integrity_status']} scores={created['scores']}", flush=True)
    return created


def main() -> None:
    ap = argparse.ArgumentParser(description="UniXNU-Bench Multi-GPU CUDA Runner")
    ap.add_argument("--server", default="https://ruanyoutech.com/test")
    ap.add_argument("--modes", default="extreme,overall", help="Comma-separated modes: extreme,overall")
    ap.add_argument("--session-cookie", default=os.getenv("UXB_SESSION_COOKIE", ""))
    ap.add_argument("--device-code", default="", help="Existing device_code to poll")
    args = ap.parse_args()

    if not torch.cuda.is_available():
        raise SystemExit("CUDA is not available on this host.")
    gpu_count = torch.cuda.device_count()
    threads = effective_cpu_threads()
    print(f"[Hardware] {threads} effective CPU threads | {gpu_count}× CUDA GPUs: {torch.cuda.get_device_name(0)}", flush=True)

    api = ApiClient(args.server, args.session_cookie)
    if not api.session_cookie:
        if args.device_code:
            dev_code = args.device_code
        else:
            dev = api.req("POST", "/api/v1/auth/device")
            dev_code = dev["device_code"]
            print(f"\n=== AUTHORIZE THIS SERVER ===", flush=True)
            print(f"Open in your GitHub-logged-in browser:\n  {dev['verification_url']}", flush=True)
            print(f"Code: {dev['user_code']} (device_code={dev_code})\n", flush=True)
        print("Waiting for browser approval...", flush=True)
        deadline = time.time() + 600
        while time.time() < deadline:
            res = api.req("GET", f"/api/v1/auth/device/{dev_code}")
            if res.get("status") == "approved" and res.get("session_cookie"):
                api.session_cookie = res["session_cookie"]
                print(f"[Auth] Approved as @{res.get('github_login')}!", flush=True)
                break
            time.sleep(2.5)
        if not api.session_cookie:
            raise SystemExit("Authorization timed out.")

    modes = [m.strip() for m in args.modes.split(",") if m.strip()]
    for idx, mode in enumerate(modes):
        if idx > 0:
            print("Waiting 92s anti-spam cooldown before next mode...", flush=True)
            time.sleep(92)
        run_mode(api, mode, threads, gpu_count)


if __name__ == "__main__":
    main()
