# UniXNU-Bench Open Scoring Specification (v1)

UniXNU-Bench uses a transparent, deterministic scoring model so any community member can reproduce and verify leaderboard calculations.

## Core Categories

1. **CPU Single-Core (`cpu_single`)**: Geometric mean of single-thread workloads (Integer ALU/Branch, FP64/FP32 Matrix, ARMv8 Crypto AES/SHA, NEON SIMD, Compression/Parsing).
2. **CPU Multi-Core (`cpu_multi`)**: Geometric mean of all-core parallel workloads across every online P/E core.
3. **Memory (`memory`)**: Geometric mean of Sequential Read, Sequential Write, Stream Copy bandwidth (GB/s), and Random Pointer-Chase Latency (inverse ns).
4. **GPU (`gpu`, optional)**: Metal Compute (FP32 / FP16 / Tile Memory) + Raster / Fillrate throughput. Set to `null` for early bring-up devices running without GPU acceleration.
5. **Overall / Composite (`overall`)**: Weighted geometric mean normalized against fixed v1 reference baselines:

| Axis | Reference Baseline ($R_i$) | Full Weight (with GPU) | Compute-Only Weight (without GPU) |
| --- | --- | --- | --- |
| `cpu_single` | `2000` | `0.25` | `0.36` |
| `cpu_multi` | `6000` | `0.30` | `0.42` |
| `memory` | `5000` | `0.15` | `0.22` |
| `gpu` | `8000` | `0.30` | `—` |

### Formula

- **Full Composite Score (with GPU)**:
  $$\text{Overall}_{\text{full}} = \text{round}\!\left(5000 \cdot \left(\frac{S}{2000}\right)^{0.25} \cdot \left(\frac{M}{6000}\right)^{0.30} \cdot \left(\frac{\text{Mem}}{5000}\right)^{0.15} \cdot \left(\frac{G}{8000}\right)^{0.30}\right)$$
- **Compute-Only Composite Score (no GPU)**:
  $$\text{Overall}_{\text{compute}} = \text{round}\!\left(5000 \cdot \left(\frac{S}{2000}\right)^{0.36} \cdot \left(\frac{M}{6000}\right)^{0.42} \cdot \left(\frac{\text{Mem}}{5000}\right)^{0.22}\right)$$

The server **always recomputes** `overall` from the submitted category scores (never trusts client-claimed overall scores) and clearly distinguishes `Full` vs `Compute-Only` runs on the leaderboard.
