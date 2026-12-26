# UniXNU-Bench Open Scoring Specification (v2.3)

UniXNU-Bench uses a transparent, server-authoritative scoring model so any community member can reproduce and verify leaderboard calculations.

## Core Categories

1. **CPU Single-Core (`cpu_single`)**: Geometric mean of single-thread subtests (Integer ALU, FP64/FP32 or `cpu_fp32_accelerate_1t`, WASM, Crypto AES/SHA, Compression/Parsing, Raytrace).
2. **CPU Multi-Core (`cpu_multi`)**: Geometric mean of all-core parallel subtests (including `cpu_multi_accelerate` on native Apple clients).
3. **Memory (`memory`)**: Geometric mean of Sequential Read, Sequential Write, Stream Triad, Multi-thread BW, and Random Pointer-Chase Latency (`mem_cache_staircase`).
4. **GPU (`gpu`, optional)**: Geometric mean of GPU subtests (WebGL2/WebGPU workloads, or `gpu_metal_fp32`, `gpu_pso_compile`, and `gpu_iosurface_blit` on native Apple clients).
5. **Extreme (`extreme`, optional)**: Geometric mean of `cpu_extreme` and `gpu_extreme` stress workloads.
6. **Overall / Composite (`overall`)**: Weighted geometric mean normalized against fixed reference baselines and scaled by the subsystem adaptation factor.

| Axis | Reference Baseline ($R_i$) | Full Weight (with GPU) | Compute-Only Weight (without GPU) |
| --- | --- | --- | --- |
| `cpu_single` | `2000` | `0.25` | `0.36` |
| `cpu_multi` | `6000` | `0.30` | `0.42` |
| `memory` | `5000` | `0.15` | `0.22` |
| `gpu` | `8000` | `0.30` | `—` |

### Formula & Penalties

- **Compute-Only Composite Score (`overall_compute`)**:
  $$\text{Overall}_{\text{compute}} = \text{round}\!\left(5000 \cdot \left(\frac{S}{2000}\right)^{0.36} \cdot \left(\frac{M}{6000}\right)^{0.42} \cdot \left(\frac{\text{Mem}}{5000}\right)^{0.22}\right)$$
- **Full Composite Score (`overall`)**:
  - Missing GPU uses penalty equivalent `550.0`.
  - Software GPU fallback applies multiplier `0.55` to the submitted GPU score.
  - Adaptation health (`0..100` across Metal, SMP, VSync, Crypto, Video Decode, Storage/Audio) applies factor $A = 0.85 + 0.15 \cdot \frac{\text{adaptation\_score}}{100}$.
  $$\text{Overall}_{\text{full}} = \text{round}\!\left(5000 \cdot \left(\frac{S}{2000}\right)^{0.25} \cdot \left(\frac{M}{6000}\right)^{0.30} \cdot \left(\frac{\text{Mem}}{5000}\right)^{0.15} \cdot \left(\frac{G_{\text{eff}}}{8000}\right)^{0.30} \cdot A\right)$$

## Server-Side Verification

- Every submission (web and native) requires a single-use `bench_ticket`, progressive heartbeats, minimum wall-clock duration, and a sequential SHA-256 `proof_hash`.
- `verified_hw` is only granted from a server-verified `probe_token` session (never from client-claimed `client_version` prefixes).
- The server recomputes every subtest and category score from raw measured `value` fields and ignores forged client score fields.
