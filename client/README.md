# UniXNU-Bench Native Apple-Framework Client (`client/`)

`unixnu_bench_native.mm` directly exercises real Apple subsystems on **UniXNU macOS, iPadOS, and iOS** so poorly adapted ports are immediately exposed:

- **`Metal.framework` + `IOSurface`**: Real `MTLCreateSystemDefaultDevice()`, Metal Shading Language (MSL) PSO compilation latency, FP32 Compute Kernel throughput, and **`IOSurface` zero-copy `MTLTexture` blit/coherency** (if Metal isn't adapted or crashes, `gpu` is reported as `null` and the leaderboard marks `Metal 未适配` with an Overall penalty).
- **`Accelerate.framework`**: Single-thread & N-thread `cblas_sgemm` (SIMD/NEON throughput).
- **`CommonCrypto`**: Hardware AES-256 + SHA-256 (exposes `SoftwareAES` fallback vs native ARMv8 Crypto).
- **`VideoToolbox.framework`**: Queries `VTIsHardwareDecodeSupported` across H.264 / HEVC / VP9 / AV1 (exposes `QcomIris` hardware video decode status).
- **4-Tier Cache Latency Staircase**: Real native C pointer-chasing across 32 KiB (L1), 512 KiB (L2), 4 MiB (L3), and 32 MiB (DRAM).
- **`IODeviceTree` Real SoC Probe**: Reads `IODeviceTree:/ compatible` via `dlopen(IOKit)` so the server accurately identifies `SM8850P / baldur`, `SM8550 / sheng`, `fuxi`, etc.

## Build & Upload

```bash
# On macOS with Xcode (builds both macOS and iOS/iPadOS arm64 binaries):
cd client
make macos
make ios

# Run on your UniXNU device and upload directly to your UniXNU-Bench server:
./unixnu-bench-macos --upload http://YOUR_SERVER:8000 --name your-nickname
```
