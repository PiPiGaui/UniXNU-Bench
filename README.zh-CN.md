# UniXNU-Bench

[English README](./README.md)

**UniXNU-Bench** 是脱胎于 [UniXNU](https://github.com/UniXNU/UniXNU) 生态的开源跨平台硬件跑分与真机核验榜单 —— **不限架构与系统**，全面支持 **UniXNU、白苹果、黑苹果（Hackintosh）、iPadOS / iOS、安卓、鸿蒙（HarmonyOS）、Windows（x64 与 WoA ARM64）与 Linux**，硬件能跑多少分就多少分。

## 核心特性

- **零假数据 + GitHub OAuth 强校验**：启动即为 100% 纯净空白真实榜单；用户必须通过 **GitHub OAuth** 登录后才能运行跑分并上传成绩，自动绑定真实 GitHub 头像与 `@用户名`（原生客户端可通过 `--github-token` 或 `GITHUB_TOKEN` 鉴权上传）。
- **25–26 项真实压力测试 + 6 项苹果生态适配红绿灯**：覆盖 CPU 单核（含内联真 WASM、AES-256-GCM + SHA-256）、CPU 多核（含 3 波稳态/降频测试）、内存与 4 级缓存阶梯延迟（L1/L2/L3/DRAM）、持久化存储 I/O、音频 DSP、Metal/GL 着色器 PSO 编译、3D SDF 光线步进、15 万三角形网格、CoreAnimation/VSync 帧抖动与 WebGPU Compute。未适配 Metal 或软件回退将真实扣分并标红。
- **全平台真机核验脚本（`/probe.sh` & `/probe.ps1`）**：支持 UniXNU `IODeviceTree:/ compatible` + `UniXNU/devices.toml`（已同步 **211** 款机型 / **73** 款 SoC）、白苹果 / 黑苹果 OpenCore 检测、Android `getprop`、鸿蒙 `param get`、Windows PowerShell WMI（x64 & WoA）与 Linux `/proc/cpuinfo`。
- **原生 Apple 框架客户端源码**：[`client/unixnu_bench_native.mm`](./client/unixnu_bench_native.mm) 直调 `Metal.framework`、`IOSurface`、`Accelerate`、`CommonCrypto`、`VideoToolbox` 与 `IODeviceTree`。

## 配置 GitHub OAuth 并部署

1. 打开 [GitHub Developer Settings → OAuth Apps](https://github.com/settings/developers) 新建一个 OAuth App：
   - **Homepage URL**：`https://你的域名`（本地测试用 `http://127.0.0.1:8000`）
   - **Authorization callback URL**：`https://你的域名/auth/github/callback`（本地测试用 `http://127.0.0.1:8000/auth/github/callback`）
2. 复制 `.env.example` 为 `.env`，填入 `GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET` 和随机 `SESSION_SECRET`。
3. 一键启动：

```bash
# Docker 部署
docker compose --env-file .env up -d --build

# 或本地 Python 启动
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn backend.main:app --host 0.0.0.0 --port 8000
```

## 开源协议

BSD-2-Clause-Patent（继承自 [UniXNU/UniXNU](https://github.com/UniXNU/UniXNU/blob/main/LICENSE) 主仓协议）— 详见 [`LICENSE`](./LICENSE)。
