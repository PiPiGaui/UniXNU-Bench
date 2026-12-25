# UniXNU-Bench

[中文文档](./README.zh-CN.md)

**UniXNU-Bench** is an open-source, cross-platform hardware benchmark and verified leaderboard born out of [UniXNU](https://github.com/UniXNU/UniXNU) — open to **every architecture and OS**: **UniXNU**, **Apple Silicon & Intel Mac**, **Hackintosh**, **iPadOS / iOS**, **Android**, **HarmonyOS**, **Windows (x64 & WoA ARM64)**, and **Linux**.

## Highlights

- **Zero Fake Data + GitHub OAuth Required**: Starts with a 100% clean leaderboard. Users must sign in via **GitHub OAuth** before starting benchmarks or submitting scores (native CLI uploads support `--github-token` / `GITHUB_TOKEN`).
- **25–26 Real Workloads + 6-Subsystem Apple Adaptation Scorecard**: Benchmarks CPU Single/Multi (including native inline WASM, WebCrypto AES-256-GCM + SHA-256, 3-wave thermal stability), Memory + 4-Tier L1/L2/L3/DRAM Cache Staircase, Persistent Storage I/O, 48kHz Audio DSP, Metal/GL Shader PSO Compilation, 3D SDF Raymarching, 150K Triangle Mesh, CoreAnimation/VSync Frame Pacing, and WebGPU Compute. Missing Metal or software fallback applies a real penalty to the Overall score.
- **Cross-Platform Hardware Attestation (`/probe.sh` & `/probe.ps1`)**: Recovers true hardware identity across `IODeviceTree:/ compatible`, `UniXNU/devices.toml` (`211` boards / `73` SoCs), OpenCore/Hackintosh markers, Android `getprop`, HarmonyOS `param get`, Windows CIM/WMI (x64 & WoA), Linux `/proc/cpuinfo`, and WebGL/WebGPU renderers.
- **Native Apple Framework Client**: [`client/unixnu_bench_native.mm`](./client/unixnu_bench_native.mm) directly tests `Metal.framework`, `IOSurface`, `Accelerate`, `CommonCrypto`, `VideoToolbox`, and `IODeviceTree`.

## GitHub OAuth Setup & Deployment

1. Create a GitHub OAuth App at [GitHub Developer Settings](https://github.com/settings/developers):
   - **Authorization callback URL**: `https://your-domain.com/auth/github/callback` (or `http://127.0.0.1:8000/auth/github/callback` for local testing)
2. Copy `.env.example` to `.env` and fill in `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and a random `SESSION_SECRET`.
3. Launch:

```bash
# Docker
docker compose --env-file .env up -d --build

# Or local Python
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn backend.main:app --host 0.0.0.0 --port 8000
```

## License

BSD-2-Clause-Patent (inherited from [UniXNU/UniXNU](https://github.com/UniXNU/UniXNU/blob/main/LICENSE)) — see [`LICENSE`](./LICENSE).
