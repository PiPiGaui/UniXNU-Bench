/**
 * UniXNU Bench — Streamlined Single-Page Studio + Full 22-Subtest Benchmark + Leaderboard
 */

import { api } from "./api.js";
import { detectHardware } from "./detector.js";
import { executeBenchmark, BENCH_VERSION, BENCH_CLIENT_VERSION } from "./benchEngine.js";
import { escapeHtml, fmtNum, osBadgeHtml, platformBadgeHtml, pageBadgeHtml, gpuBackendBadgeHtml, renderRadarSvg, renderClusterTopology } from "./charts.js";

const TEXT = {
  zh: {
    title: "UniXNU 开放硬件跑分",
    sub: "不限架构与系统（UniXNU / 白苹果 / 黑苹果 / 安卓 / 鸿蒙 / Windows / WoA / Linux）· 硬件能跑多少分就多少分",
    detecting: "正在全面检测硬件、屏幕刷新率、编解码器与真实 SoC…",
    hwDetailBtn: "完整体检",
    editDevice: "修正机型",
    saveDevice: "确认",
    modeOverall: "综合跑分",
    modeExtreme: "极限性能",
    modeSingle: "CPU 单核",
    modeMulti: "CPU 多核",
    modeMemory: "内存与缓存",
    modeGpu: "GPU 图形",
    modeExtremeCpu: "CPU 极限",
    modeExtremeGpu: "显卡极限",
    startBtn: "开始跑分",
    ghLoginStart: "使用 GitHub 登录后开始跑分",
    ghLoginBtn: "GitHub 登录",
    ghLogoutBtn: "退出",
    ghRequiredHint: "为防刷榜与核验测试者身份，需要通过 GitHub OAuth 登录后才能运行测试并上榜",
    ghNotConfigured: "服务器尚未配置 GitHub OAuth 环境变量（GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET），配置完成后即可一键登录测试。",
    stopBtn: "停止测试",
    rerunBtn: "再测一次",
    publishBtn: "以 GitHub 身份上传上榜",
    publishing: "正在上传…",
    published: "已发布到排行榜！",
    hintByMode: {
      overall: "完整 25–26 项深度压测（每项 3–4 秒 + 5 波 12.5 秒全核稳态 · 通用 GPU + Metal + WebGPU 高载）· 约 100 秒",
      extreme: "极限性能压榨模式：CPU 极限（128×128 FP64 / 全核 WASM+加密 / 5 波烤机）+ 显卡极限（2K FP32 满载 / 112 步光追软阴影 / 48 层显存带宽 / WebGPU 16MB 算力 · 通用 + Metal）· 约 50 秒",
      cpu_single: "7 项单核深度测试（每项 3 秒，检验大小核调度锁核与峰值持续睿频）· 约 22 秒",
      cpu_multi: "5 项全核与调度压测（每项 3.6 秒 + 5 波 12.5 秒持续稳态与核间均衡度）· 约 28 秒",
      memory: "7 项内存与 I/O 深度测试（每项 3 秒+ · 4 级缓存阶梯 / 多核带宽 / 64M 存储 / 音频 DSP）· 约 22 秒",
      gpu: "6–7 项通用 GPU + Metal 高载压测（1K 自适应满载 FBO / 16 组 PSO / 3D 光线步进 / 240 帧 VSync / WebGPU）· 约 26 秒",
    },
    allOs: "全部",
    searchPlaceholder: "搜索机型、SoC 或提交者…",
    colRank: "排名",
    colDevice: "GitHub / 适配板子 / 芯片与系统",
    colScore: "得分",
    colSingle: "单核",
    colMulti: "多核",
    colMemory: "内存",
    colGpu: "GPU",
    emptyTitle: "排行榜暂无跑分记录",
    empty: "已清空全部示例数据 · 登录 GitHub 跑完第一轮实测即可成为首位上榜者",
    footer: "开源跨平台硬件跑分榜 · 支持 UniXNU / 白苹果 / 黑苹果 / Windows / WoA / 安卓 / 鸿蒙 / Linux",
    iodtBadge: "IODeviceTree 精确识别",
    repoBadge: "UniXNU 仓库关联",
    gpuBadge: "GPU 自动识别",
    browserBadge: "浏览器识别",
    modalHardware: "硬件与 SoC 识别详情",
    modalSubtests: "全部子项实测数据",
    modalRadar: "五维雷达图",
    spoofTag: "Apple 伪装层",
    realTag: "真实设备树",
    subtestsSummary: "查看全部实测子项明细",
    cacheTitle: "四级缓存阶梯延迟实测（Pointer-Chasing）",
    stabilityLabel: "持续稳态保持率",
  },
  en: {
    title: "UniXNU Open Hardware Benchmark",
    sub: "Open to every platform (UniXNU / Apple / Hackintosh / Android / HarmonyOS / Windows / WoA / Linux) — let your hardware speak",
    detecting: "Inspecting hardware, display Hz, video codecs, GPU limits & real SoC…",
    hwDetailBtn: "Full Specs",
    editDevice: "Edit Device",
    saveDevice: "Apply",
    modeOverall: "Overall",
    modeExtreme: "Extreme",
    modeSingle: "CPU Single",
    modeMulti: "CPU Multi",
    modeMemory: "Memory",
    modeGpu: "GPU",
    modeExtremeCpu: "CPU Extreme",
    modeExtremeGpu: "GPU Extreme",
    startBtn: "Start Benchmark",
    ghLoginStart: "Sign in with GitHub to Benchmark",
    ghLoginBtn: "GitHub Login",
    ghLogoutBtn: "Sign out",
    ghRequiredHint: "GitHub OAuth sign-in is required to run benchmarks and publish verified scores",
    ghNotConfigured: "GitHub OAuth is not configured on this server yet (set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET).",
    stopBtn: "Abort",
    rerunBtn: "Run Again",
    publishBtn: "Publish as GitHub User",
    publishing: "Publishing…",
    published: "Published to Leaderboard!",
    hintByMode: {
      overall: "Full 25–26 sustained workloads (3–4s each + 5-wave 12.5s stress · Universal GPU + Metal + WebGPU) · ~100s",
      extreme: "Extreme Burn-In: CPU Extreme (128×128 FP64 / WASM+Crypto / 5-Wave Torture) + GPU Extreme (2K FP32 Burn / 112-Step RT+AO / 48-Layer VRAM / WebGPU 16MB Compute) · ~50s",
      cpu_single: "7 Single-Core sustained tests (3s each · prime-core scheduler pinning & boost sustain) · ~22s",
      cpu_multi: "5 Multi-Core & scheduler tests (3.6s each + 5-wave 12.5s sustained stability & balance) · ~28s",
      memory: "7 Memory, Cache & I/O tests (3s+ each · L1-L2-L3-DRAM staircase / Multi-BW / 64M Storage / Audio) · ~22s",
      gpu: "6–7 Universal GPU + Metal sustained tests (1K Adaptive FBO / 16-Shader PSO / 3D SDF / 240-Frame VSync / WebGPU) · ~26s",
    },
    allOs: "All",
    searchPlaceholder: "Search device, SoC, or submitter…",
    colRank: "Rank",
    colDevice: "GitHub / Board / Chip & Platform",
    colScore: "Score",
    colSingle: "Single",
    colMulti: "Multi",
    colMemory: "Memory",
    colGpu: "GPU",
    emptyTitle: "No Benchmark Runs Yet",
    empty: "Zero fake data · Sign in with GitHub and run the first real benchmark to claim #1",
    footer: "Open-source cross-platform benchmark · UniXNU / Apple / Hackintosh / Android / HarmonyOS / Windows / WoA / Linux",
    iodtBadge: "IODeviceTree Exact",
    repoBadge: "UniXNU Repo Linked",
    gpuBadge: "GPU Auto-Detected",
    browserBadge: "Browser Detected",
    modalHardware: "Hardware & SoC Identification",
    modalSubtests: "All Subtest Measurements",
    modalRadar: "5-Axis Radar",
    spoofTag: "Apple Spoof",
    realTag: "Real Device Tree",
    subtestsSummary: "Inspect All Measured Subtests",
    cacheTitle: "4-Tier Cache Latency Staircase (Pointer-Chasing)",
    stabilityLabel: "Sustained Stability",
  },
};

const MODES = [
  { id: "overall", key: "modeOverall", accent: "#0a58ca", grad: "#141413" },
  { id: "extreme", key: "modeExtreme", accent: "#c2410c", grad: "#141413" },
  { id: "cpu_single", key: "modeSingle", accent: "#0a58ca", grad: "#141413" },
  { id: "cpu_multi", key: "modeMulti", accent: "#0a58ca", grad: "#141413" },
  { id: "memory", key: "modeMemory", accent: "#0a58ca", grad: "#141413" },
  { id: "gpu", key: "modeGpu", accent: "#0a58ca", grad: "#141413" },
];

const SUBTEST_LABELS = {
  cpu_int_sieve: "CPU 1T · Prime Sieve & Int",
  cpu_fp64_gemm: "CPU 1T · FP64 64×64 GEMM",
  cpu_fp32_nbody: "CPU 1T · FP32 N-Body Vector",
  cpu_wasm_native: "CPU 1T · Native WebAssembly",
  cpu_crypto_aes_sha: "CPU 1T · AES-256-GCM + SHA-256",
  cpu_compress_json: "CPU 1T · LZ77 Compress + JSON",
  cpu_raytrace_1t: "CPU 1T · Raytracing",
  cpu_multi_int_crypto: "CPU NT · All-Core Int/WASM",
  cpu_multi_fp64: "CPU NT · All-Core FP64 GEMM",
  cpu_multi_raytrace: "CPU NT · All-Core Raytracing",
  cpu_multi_compress: "CPU NT · Parallel LZ77",
  cpu_multi_sustained: "CPU NT · Sustained Stability",
  mem_seq_read: "Mem · 64 MiB Seq Read",
  mem_seq_write: "Mem · 64 MiB Seq Write",
  mem_stream_triad: "Mem · STREAM Triad",
  mem_cache_staircase: "Cache · 32M DRAM Latency",
  mem_multi_bw: "Mem · Multi-Thread Aggregate",
  apple_storage_io: "Storage · Persistent OPFS/Disk",
  apple_audio_dsp: "Audio · 48kHz Multi-Voice DSP",
  gpu_pso_compile: "GPU · 16-Shader PSO Compile",
  gpu_shader_fp32: "GPU · 1K FP32 Fractal Shader",
  gpu_raymarch_3d: "GPU · 3D SDF Raymarching",
  gpu_geometry_tris: "GPU · 150K Triangle 3D Mesh",
  gpu_texture_fill: "GPU · 1K Texture Fillrate",
  apple_vsync_compositor: "Compositor · VSync Frame Pacing",
  gpu_webgpu_compute: "WebGPU · WGSL Compute (Universal/Metal)",
  extreme_cpu_fp64: "CPU 极限 · 128×128 FP64 满载矩阵",
  extreme_cpu_wasm_crypto: "CPU 极限 · 全核 WASM + AES/SHA",
  extreme_cpu_torture: "CPU 极限 · 5 波满载烤机稳态",
  extreme_gpu_fp32_burn: "显卡极限 · 2K FP32 满载烤机",
  extreme_gpu_raymarch: "显卡极限 · 112 步光追软阴影 + AO",
  extreme_gpu_vram_overdraw: "显卡极限 · 48 层纹理与显存带宽",
  extreme_gpu_webgpu_tflops: "显卡极限 · WebGPU 16MB 算力",
  // Legacy demo keys
  cpu_int_single: "CPU Integer (1T)",
  cpu_fp_single: "CPU Float / Matrix (1T)",
  cpu_crypto_single: "ARMv8 Crypto (1T)",
  cpu_simd_multi: "NEON SIMD All-Core",
  mem_read: "Memory Seq Read",
  mem_write: "Memory Seq Write",
  mem_latency: "Memory Random Latency",
  gpu_compute_fp32: "GPU Compute FP32",
  gpu_raster: "GPU Raster / Fill",
};

const state = {
  lang: localStorage.getItem("unixnu_bench_lang") || "zh",
  auth: { authenticated: false, oauth_configured: false, callback_url: "", user: null },
  selectedBoardRepo: "",
  selectedMode: "overall",
  phase: "idle", // idle | running | result
  lastResult: null,
  lastDiagnostics: null,
  lastAdaptation: null,
  lastPublishedId: null,
  activeTicket: null,
  lastProofHash: "",
  detected: null,
  showOverride: false,
  showHwDrawer: false,
  overrides: { claimed_soc: "", claimed_device: "", os_family: "", ioreg_text: "" },
  abortCtrl: null,

  boardCategory: "overall",
  boardOs: "all",
  boardVerifiedOnly: true,
  boardVersion: "all",
  boardQuery: "",
  boardData: null,
  knownSocs: [],

  probe: {
    status: "idle", // idle | listening | verified
    token: "",
    command: "",
    command_win: "",
    shellMode: "auto", // auto | sh | ps1
    expires_at: "",
    session: null,
  },
  probePollTimer: null,
  pendingDeviceCode: "",
  deviceAuthDone: false,
};

const appEl = document.getElementById("app");
const modalRoot = document.getElementById("detail-modal-root");
const toastRoot = document.getElementById("toast-root");

function L(key) {
  return (TEXT[state.lang] && TEXT[state.lang][key]) || TEXT.zh[key] || key;
}

function showToast(msg) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  toastRoot.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

function renderAdaptationGrid(adaptation) {
  if (!adaptation || !adaptation.checks) return "";
  const items = [
    { key: "metal", zh: "Metal / GPU", en: "Metal / GPU" },
    { key: "smp", zh: "SMP 多核", en: "SMP Multi-Core" },
    { key: "vsync", zh: "VSync 合成", en: "VSync Compositor" },
    { key: "crypto", zh: "硬件加密", en: "HW Crypto" },
    { key: "codecs", zh: "视频硬解", en: "HW Video Decode" },
    { key: "io_audio", zh: "存储 & 音频", en: "Storage & Audio" },
  ];
  const stateLabel = (st) => {
    if (state.lang === "zh") {
      if (st === "ok") return "✓ 满血正常";
      if (st === "compat") return "◐ 兼容层";
      if (st === "degraded") return "▲ 降级/偏低";
      return "✕ 未适配";
    }
    if (st === "ok") return "✓ Full HW";
    if (st === "compat") return "◐ Compat";
    if (st === "degraded") return "▲ Degraded";
    return "✕ Missing";
  };

  return `
    <div style="width:100%">
      <div class="field-label" style="text-align:left;margin-bottom:6px">
        ${state.lang === "zh" ? `系统硬件与子系统适配体检 · 综合适配度 ${adaptation.score}%` : `System & Subsystem Adaptation · ${adaptation.score}%`}
      </div>
      <div class="adapt-grid">
        ${items
          .map((it) => {
            const st = adaptation.checks[it.key] || "ok";
            return `
              <div class="adapt-card st-${escapeHtml(st)}">
                <span class="adapt-name">${state.lang === "zh" ? it.zh : it.en}</span>
                <span class="adapt-state">${stateLabel(st)}</span>
              </div>`;
          })
          .join("")}
      </div>
    </div>
  `;
}

function adaptationPillHtml(adaptation, hasGpu) {
  if (!adaptation) return "";
  if (hasGpu === false || adaptation.checks?.metal === "missing") {
    return `<span class="badge badge-danger">${state.lang === "zh" ? "Metal 未适配" : "No Metal"} · ${adaptation.score}%</span>`;
  }
  if (adaptation.score >= 92) {
    return `<span class="badge badge-verified">${state.lang === "zh" ? "适配" : "Adapt"} ${adaptation.score}%</span>`;
  }
  return `<span class="badge badge-warn">${state.lang === "zh" ? "适配" : "Adapt"} ${adaptation.score}%</span>`;
}

function versionBadgeHtml(benchVersion, clientVersion, currentVersion = BENCH_VERSION) {
  const bv = benchVersion || (clientVersion ? `v${String(clientVersion).replace(/^(?:web-|native-|cli-|v)/i, "")}` : "v1.0");
  const isCurrent = bv === currentVersion;
  const isNative = String(clientVersion || "").toLowerCase().startsWith("native-");
  const prefix = isNative ? "Native " : "";
  if (isCurrent) {
    return `<span class="badge badge-ver-cur mono" title="Benchmark Engine: ${escapeHtml(clientVersion || bv)}">${escapeHtml(prefix + bv)}</span>`;
  }
  const suffix = state.lang === "zh" ? " · 旧版" : " · Legacy";
  const tip = state.lang === "zh"
    ? `使用旧版跑分引擎 ${clientVersion || bv}（当前最新 ${currentVersion}）`
    : `Run on legacy engine ${clientVersion || bv} (latest: ${currentVersion})`;
  return `<span class="badge badge-ver-old mono" title="${escapeHtml(tip)}">${escapeHtml(prefix + bv + suffix)}</span>`;
}

function localizedDevice(item) {
  if (!item) return "";
  return state.lang === "zh" ? item.name_zh || item.name : item.name || item.name_zh;
}

function codecPill(name, status) {
  if (status === "hw") return `<span class="badge badge-verified">${name} HW</span>`;
  if (status === "sw") return `<span class="badge badge-warn">${name} SW</span>`;
  return `<span class="badge badge-muted">${name} —</span>`;
}

function renderHwDrawer(det) {
  const c = det.capabilities || {};
  const d = c.display || {};
  const gl = c.webgl || {};
  const wgpu = c.webgpu || {};
  const wasm = c.wasm || {};
  const codecs = c.codecs || {};

  return `
    <div class="hw-drawer">
      <div class="hw-group">
        <div class="hw-group-title">CPU / WASM / Crypto</div>
        <div class="hw-kv"><span>Real SoC</span><span class="mono">${escapeHtml(det.resolution.soc_id)}</span></div>
        <div class="hw-kv"><span>Detect Method</span><span class="mono" style="font-size:11px;text-align:right">${escapeHtml(det.resolution.method || "—")}</span></div>
        <div class="hw-kv"><span>Logical Threads</span><span class="num">${det.hardware.cpu_cores}</span></div>
        <div class="hw-kv"><span>RAM / Page Size</span><span class="num">${(det.hardware.ram_mb / 1024).toFixed(0)} GiB · ${det.os.page_size_bytes === 16384 ? "16K" : "4K"}</span></div>
        <div class="hw-kv"><span>WASM SIMD / Threads</span><span>${wasm.simd ? "SIMD ✓" : "No SIMD"} · ${wasm.threads ? "SAB ✓" : "No SAB"}</span></div>
        <div class="hw-kv"><span>WebCrypto HW</span><span>${c.webCrypto ? "AES-GCM / SHA ✓" : "Unavailable"}</span></div>
        <div class="hw-kv"><span>Storage Quota</span><span class="num">${c.storageQuotaGB ? `${c.storageQuotaGB} GB` : "—"}</span></div>
      </div>

      <div class="hw-group">
        <div class="hw-group-title">GPU (WebGL2 &amp; WebGPU)</div>
        <div class="hw-kv"><span>Raw Renderer</span><span class="mono" style="font-size:11px;text-align:right;word-break:break-word">${escapeHtml(det.hardware.gpu_name || "None")}</span></div>
        <div class="hw-kv"><span>Backend</span><span>${escapeHtml(gl.version || "None")}${wgpu.supported ? " + WebGPU" : ""}</span></div>
        <div class="hw-kv"><span>Max Texture / MSAA</span><span class="num">${gl.maxTextureSize || "—"}px · ${gl.maxSamples || 0}×</span></div>
        <div class="hw-kv"><span>Float / HalfFloat RT</span><span>${gl.floatRT ? "FP32 ✓" : "—"} · ${gl.halfFloatRT ? "FP16 ✓" : "—"}</span></div>
        <div class="hw-kv"><span>Anisotropy / Exts</span><span class="num">${gl.maxAnisotropy || 0}× · ${gl.extensionCount || 0} exts</span></div>
        <div class="hw-kv"><span>Texture Formats</span><span class="mono">${escapeHtml((gl.formats || []).join(", ") || "—")}</span></div>
        <div class="hw-kv"><span>WebGPU FP16 / MaxBuf</span><span>${wgpu.supported ? `${wgpu.shaderF16 ? "f16 ✓" : "f32"} · ${wgpu.maxBufferSizeMB || 0} MB` : "Unavailable"}</span></div>
      </div>

      <div class="hw-group">
        <div class="hw-group-title">Display &amp; Video Codecs</div>
        <div class="hw-kv"><span>Physical Resolution</span><span class="num">${d.physWidth || 0}×${d.physHeight || 0} (${d.dpr || 1}x)</span></div>
        <div class="hw-kv"><span>Measured Refresh</span><span class="num" style="color:var(--accent-blue);font-weight:600">${d.refreshHz || 60} Hz</span></div>
        <div class="hw-kv"><span>Color Gamut / HDR</span><span>${escapeHtml(d.colorGamut || "sRGB")} · ${d.hdr ? "HDR ✓" : "SDR"}</span></div>
        <div class="hw-kv"><span>Touch Points</span><span class="num">${d.touchPoints || 0}</span></div>
        <div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:5px">
          ${Object.entries(codecs).map(([k, v]) => codecPill(k, v)).join("")}
        </div>
      </div>
    </div>
  `;
}

function renderDetectBar() {
  if (!state.detected) {
    return `
      <div class="detect-bar">
        <div class="detect-info">
          <span class="pulse-dot"></span>
          <span style="color:var(--text-secondary)">${L("detecting")}</span>
        </div>
      </div>
    `;
  }
  const { source, os, hardware, capabilities, resolution } = state.detected;
  const disp = capabilities?.display || {};
  const isTerminalVerified = state.probe.status === "verified";
  const socLabel = resolution.soc_id !== "UNKNOWN"
    ? `${resolution.soc_id}${state.lang === "zh" && resolution.soc_name_zh !== resolution.soc_id ? ` · ${resolution.soc_name_zh}` : ""}`
    : (state.lang === "zh" ? "未识别 SoC" : "Unknown SoC");

  const srcBadge = isTerminalVerified
    ? `<span class="badge badge-verified">${state.lang === "zh" ? "✓ 终端真机核验" : "✓ Terminal Verified"}</span>`
    : source === "iodt_probe"
      ? `<span class="badge badge-verified">${L("iodtBadge")}</span>`
      : source === "repo_link"
        ? `<span class="badge badge-verified">${L("repoBadge")}</span>`
        : resolution.soc_id !== "UNKNOWN"
          ? `<span class="badge badge-verified">${L("gpuBadge")}</span>`
          : `<span class="badge badge-warn">${L("browserBadge")}</span>`;

  const safariMaskTip = !isTerminalVerified && resolution.soc_id === "UNKNOWN" && resolution.method === "Safari Masked GPU"
    ? `<div class="detect-tip">
         ${
           state.lang === "zh"
             ? `Safari/WebKit 隐私屏蔽了真实 GPU 型号（仅返回 <code>Apple GPU</code>）：请使用下方 <strong>「终端真机硬件核验」</strong> 读取真实 <code>IODeviceTree</code> SoC 公平上榜。`
             : `Safari/WebKit masks WebGL to <code>Apple GPU</code>: use <strong>Terminal Hardware Verification</strong> below to read exact <code>IODeviceTree</code> SoC.`
         }
       </div>`
    : "";

  const ioregCmd = `ioreg -rd1 -c IOPlatformExpertDevice | grep -E '"(compatible|model)"'`;

  return `
    <div class="detect-bar">
      <div class="detect-info">
        <span class="pulse-dot"></span>
        ${srcBadge}
        <span class="badge badge-soc">${escapeHtml(socLabel)}</span>
        ${platformBadgeHtml(resolution, os, hardware, state.lang)}
        ${osBadgeHtml(os, state.lang)}
        <span class="badge badge-muted num">${hardware.cpu_cores}T · ${(hardware.ram_mb / 1024).toFixed(0)}G</span>
        <span class="badge badge-muted num">${disp.refreshHz || 60}Hz · ${escapeHtml(disp.colorGamut || "sRGB")}</span>
        ${capabilities?.webgpu?.supported ? `<span class="badge badge-verified">WebGPU</span>` : ""}
        ${hardware.gpu_name ? `<span class="detect-gpu" title="${escapeHtml(hardware.gpu_name)}">${escapeHtml(hardware.gpu_name)}</span>` : ""}
      </div>
      <div style="display:flex;gap:6px">
        <button type="button" class="btn btn-ghost btn-sm" id="btn-toggle-hw">${L("hwDetailBtn")} ${state.showHwDrawer ? "▲" : "▼"}</button>
        ${isTerminalVerified ? "" : `<button type="button" class="btn btn-ghost btn-sm" id="btn-toggle-override">${L("editDevice")}</button>`}
      </div>
    </div>
    ${safariMaskTip}
    ${state.showHwDrawer ? renderHwDrawer(state.detected) : ""}
    ${
      state.showOverride && !isTerminalVerified
        ? `
          <div class="override-panel">
            <div>
              <label class="field-label">SoC</label>
              <input id="ov-soc" class="input" list="soc-datalist" style="width:100%" placeholder="SM8850P / SM8550 / MT6991…" value="${escapeHtml(state.overrides.claimed_soc || (resolution.soc_id !== "UNKNOWN" ? resolution.soc_id : ""))}" />
              <datalist id="soc-datalist">
                ${state.knownSocs.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name_zh || s.name)}</option>`).join("")}
              </datalist>
            </div>
            <div>
              <label class="field-label">${state.lang === "zh" ? "机型名称" : "Device Name"}</label>
              <input id="ov-device" class="input" style="width:100%" placeholder="Lenovo Y700 Gen 5 / Xiaomi Pad 6S Pro…" value="${escapeHtml(state.overrides.claimed_device)}" />
            </div>
            <div>
              <label class="field-label">${state.lang === "zh" ? "运行系统" : "OS"}</label>
              <select id="ov-os" class="select" style="width:100%">
                <option value="">${state.lang === "zh" ? "自动检测" : "Auto"} (${escapeHtml(os.family)})</option>
                <option value="macOS" ${state.overrides.os_family === "macOS" ? "selected" : ""}>macOS</option>
                <option value="iPadOS" ${state.overrides.os_family === "iPadOS" ? "selected" : ""}>iPadOS</option>
                <option value="iOS" ${state.overrides.os_family === "iOS" ? "selected" : ""}>iOS</option>
                <option value="Android" ${state.overrides.os_family === "Android" ? "selected" : ""}>Android</option>
                <option value="HarmonyOS" ${state.overrides.os_family === "HarmonyOS" ? "selected" : ""}>${state.lang === "zh" ? "鸿蒙 HarmonyOS" : "HarmonyOS"}</option>
                <option value="Windows" ${state.overrides.os_family === "Windows" ? "selected" : ""}>Windows</option>
                <option value="Linux" ${state.overrides.os_family === "Linux" ? "selected" : ""}>Linux</option>
              </select>
            </div>
            <button type="button" class="btn btn-primary" id="btn-apply-override">${L("saveDevice")}</button>
            <div class="override-ioreg">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;flex-wrap:wrap">
                <label class="field-label" style="margin:0">${state.lang === "zh" ? "UniXNU 真机 IODeviceTree 精确识别（macOS 终端复制执行并粘贴输出）" : "Exact UniXNU IODeviceTree Probe (run in macOS Terminal & paste output)"}</label>
                <button type="button" class="btn btn-ghost btn-sm" id="btn-copy-ioreg">${state.lang === "zh" ? "复制命令" : "Copy cmd"}</button>
              </div>
              <code class="ioreg-cmd">${escapeHtml(ioregCmd)}</code>
              <textarea id="ov-ioreg" class="input mono" rows="2" style="width:100%;height:auto;padding:8px 10px;margin-top:6px;font-size:11.5px;resize:vertical" placeholder='e.g. "compatible" = <"Mac17,11","lenovo,baldur","qcom,sm8850">'>${escapeHtml(state.overrides.ioreg_text || "")}</textarea>
            </div>
          </div>
        `
        : ""
    }
  `;
}

function renderWaveStripHtml(waves, stabilityPct, balancePct) {
  if (!waves || !waves.length) return "";
  const peak = Math.max(0.1, ...waves);
  return `
    <div class="wave-strip">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
        <span class="field-label" style="margin:0">${state.lang === "zh" ? "5 波全核持续调度与稳态曲线（12.5s）" : "5-Wave Sustained Scheduler & Thermal Curve (12.5s)"}</span>
        <span class="mono" style="font-size:11.5px;color:var(--text-secondary)">
          ${stabilityPct ? `${state.lang === "zh" ? "稳态保持" : "Stability"} <strong>${stabilityPct}%</strong>` : ""}
          ${balancePct ? ` · ${state.lang === "zh" ? "核间均衡" : "Sched Balance"} <strong>${balancePct}%</strong>` : ""}
        </span>
      </div>
      <div class="wave-bars">
        ${Array.from({ length: 5 }, (_, idx) => {
          const val = waves[idx];
          const hPct = val ? Math.max(14, Math.round((val / peak) * 100)) : 0;
          return `
            <div class="wave-col">
              <div class="wave-bar-track">
                <div class="wave-bar-fill" style="height:${hPct}%;opacity:${val ? 1 : 0.15}"></div>
              </div>
              <div class="wave-lbl mono">
                <span>W${idx + 1}</span>
                <span>${val ? `${val}` : "—"}</span>
              </div>
            </div>`;
        }).join("")}
      </div>
    </div>
  `;
}

function renderStudioBody() {
  if (state.phase === "running") {
    const r = 30;
    const circ = 2 * Math.PI * r;
    const stages = state.selectedMode === "overall"
      ? ["cpu_single", "cpu_multi", "memory", "gpu"]
      : state.selectedMode === "extreme"
        ? ["extreme_cpu", "extreme_gpu"]
        : [state.selectedMode];
    const stageLabel = (st) => {
      if (st === "extreme_cpu") return L("modeExtremeCpu");
      if (st === "extreme_gpu") return L("modeExtremeGpu");
      const mm = MODES.find((m) => m.id === st);
      return mm ? L(mm.key) : st;
    };

    return `
      <div class="progress-stage">
        <div class="run-header">
          <div class="run-header-left">
            <div class="ring-wrap">
              <svg class="ring-svg" width="72" height="72" viewBox="0 0 72 72">
                <circle class="ring-track" cx="36" cy="36" r="${r}" />
                <circle id="ring-fill" class="ring-fill" cx="36" cy="36" r="${r}" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${(circ * 0.98).toFixed(1)}" />
              </svg>
              <div class="ring-text">
                <span id="ring-pct" class="ring-pct num">2%</span>
                <span id="ring-counter" class="ring-label mono">1/—</span>
              </div>
            </div>
            <div class="run-step-meta">
              <span id="live-stage-kicker" class="run-step-kicker">${state.lang === "zh" ? "正在执行深度调度压测" : "Running Sustained Benchmark"}</span>
              <span id="live-step-title" class="run-step-title">${state.lang === "zh" ? "正在初始化测试线程…" : "Initializing benchmark workloads…"}</span>
            </div>
          </div>
          <div class="run-header-right">
            <span id="live-clock" class="run-clock mono num">00:00</span>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-stop-bench">${L("stopBtn")}</button>
          </div>
        </div>

        <div class="run-progress-bar">
          <div id="run-progress-fill" class="run-progress-fill"></div>
        </div>

        <div class="stage-pills" id="stage-pills">
          ${stages
            .map(
              (st) => `
                <div class="stage-pill" data-stage-pill="${st}">
                  <span>${stageLabel(st)}</span>
                  <strong class="num" data-stage-val="${st}">—</strong>
                </div>`
            )
            .join("")}
        </div>

        <div id="live-wave-slot" style="width:100%"></div>

        <div id="live-grid" class="live-grid">
          <div id="gpu-canvas-wrap" class="gpu-preview-card hidden">
            <div class="gpu-preview-head">
              <span>LIVE GPU RENDER</span>
              <span id="gpu-scene-tag" class="mono">WebGL2</span>
            </div>
            <canvas id="live-gpu-canvas" width="640" height="400"></canvas>
          </div>
          <div id="live-feed" class="live-feed">
            <div style="color:var(--text-muted);font-size:12px;padding:12px 2px">${state.lang === "zh" ? "等待首项子测试完成（每项持续 3–4 秒以检验调度与稳态）…" : "Waiting for first sustained subtest result (3–4s per stage)…"}</div>
          </div>
        </div>
      </div>
    `;
  }

  if (state.phase === "result" && state.lastResult) {
    const sc = state.lastResult;
    const diag = state.lastDiagnostics || {};
    const primaryMode = MODES.find((m) => m.id === state.selectedMode) || MODES[0];
    const primaryVal = state.selectedMode === "overall" ? sc.overall : sc[state.selectedMode];
    const subEntries = Object.entries(sc.subtests || {});
    const maxSub = Math.max(1, ...subEntries.map(([, v]) => v.score || 0));

    const multiSub = [
      diag.thermalStabilityPct ? `${L("stabilityLabel")} ${diag.thermalStabilityPct}%` : "",
      diag.schedulerBalancePct ? `${state.lang === "zh" ? "均衡" : "Bal"} ${diag.schedulerBalancePct}%` : "",
    ].filter(Boolean).join(" · ");

    const axisCards = state.selectedMode === "extreme"
      ? [
          { id: "cpu_extreme", label: L("modeExtremeCpu"), val: sc.cpu_extreme, sub: multiSub },
          {
            id: "gpu_extreme",
            label: L("modeExtremeGpu"),
            val: sc.gpu_extreme,
            sub: sc.subtests?.extreme_gpu_fp32_burn
              ? `2K Burn ${sc.subtests.extreme_gpu_fp32_burn.value} GFLOPS`
              : sc.subtests?.extreme_gpu_webgpu_tflops
                ? `WGSL ${sc.subtests.extreme_gpu_webgpu_tflops.value} GFLOPS`
                : "",
          },
        ].filter((c) => c.val !== null && c.val !== undefined)
      : [
          { id: "cpu_single", label: L("modeSingle"), val: sc.cpu_single },
          { id: "cpu_multi", label: L("modeMulti"), val: sc.cpu_multi, sub: multiSub },
          { id: "memory", label: L("modeMemory"), val: sc.memory, sub: sc.subtests?.mem_seq_read ? `Read ${sc.subtests.mem_seq_read.value} GB/s` : "" },
          { id: "gpu", label: L("modeGpu"), val: sc.gpu, sub: sc.subtests?.gpu_raymarch_3d ? `3D ${sc.subtests.gpu_raymarch_3d.value} FPS` : "" },
        ].filter((c) => c.val !== null && c.val !== undefined);

    const cs = diag.cacheStaircase;
    const adapt = state.lastAdaptation;

    return `
      <div class="result-stage">
        <div class="result-hero-score">
          <span class="result-hero-label">${L(primaryMode.key)} · ${escapeHtml(BENCH_VERSION)} · ${subEntries.length} ${state.lang === "zh" ? "项实测完成" : "Subtests Completed"}${adapt ? ` · ${state.lang === "zh" ? "适配度" : "Adaptation"} ${adapt.score}%` : ""}</span>
          <span id="result-hero-num" class="result-hero-num num" data-target-val="${primaryVal || 0}">${fmtNum(primaryVal)}</span>
        </div>

        <div class="result-mini-grid">
          ${axisCards
            .map(
              (c) => `
                <div class="result-mini-card">
                  <div class="result-mini-k">${c.label}</div>
                  <div class="result-mini-v num">${fmtNum(c.val)}</div>
                  ${c.sub ? `<div class="result-mini-sub mono">${escapeHtml(c.sub)}</div>` : ""}
                </div>`
            )
            .join("")}
        </div>

        ${diag.sustainedWaves?.length ? renderWaveStripHtml(diag.sustainedWaves, diag.thermalStabilityPct, diag.schedulerBalancePct) : ""}

        ${adapt ? renderAdaptationGrid(adapt) : ""}

        ${
          cs
            ? `
              <div style="width:100%">
                <div class="field-label" style="text-align:left;margin-bottom:6px">${L("cacheTitle")}</div>
                <div class="cache-stairs">
                  <div class="cache-tier"><div class="cache-tier-lbl">L1 (32 KiB)</div><div class="cache-tier-val num">${cs.l1_32k} ns</div></div>
                  <div class="cache-tier"><div class="cache-tier-lbl">L2 (512 KiB)</div><div class="cache-tier-val num">${cs.l2_512k} ns</div></div>
                  <div class="cache-tier"><div class="cache-tier-lbl">L3 (4 MiB)</div><div class="cache-tier-val num">${cs.l3_4m} ns</div></div>
                  <div class="cache-tier"><div class="cache-tier-lbl">DRAM (32 MiB)</div><div class="cache-tier-val num">${cs.dram_32m} ns</div></div>
                </div>
              </div>`
            : ""
        }

        <div class="publish-bar">
          ${
            state.auth.user
              ? `<span class="gh-pill" style="cursor:default">
                   ${state.auth.user.avatar_url ? `<img class="gh-avatar" src="${escapeHtml(state.auth.user.avatar_url)}" alt="" />` : ""}
                   <span>@${escapeHtml(state.auth.user.login)}</span>
                 </span>`
              : ""
          }
          ${
            state.probe.status === "verified"
              ? `<span class="badge badge-verified">${state.lang === "zh" ? "✓ 真机硬件已核验 · 进入正式榜" : "✓ Verified Hardware · Official Board"}</span>`
              : `<span class="badge badge-warn">${state.lang === "zh" ? "未核验 · 仅进入未核验区" : "Unverified · Unverified Tier"}</span>`
          }
          ${(() => {
            const repos = state.auth.user?.unixnu_repos || [];
            if (!repos.length) return "";
            const active = repos.find((r) => r.repo === state.selectedBoardRepo) || repos[0];
            return `<span class="repo-pill">${escapeHtml(active.repo_name)} · ${escapeHtml(active.board)}</span>`;
          })()}
          <button type="button" class="btn btn-primary" id="btn-publish-run">${L("publishBtn")}</button>
          <button type="button" class="btn" id="btn-rerun-bench">${L("rerunBtn")}</button>
        </div>

        <details class="subtests-box" open>
          <summary>${L("subtestsSummary")} (${subEntries.length})</summary>
          <div style="margin-top:10px">
            ${subEntries
              .map(([k, v]) => {
                const pct = Math.max(8, Math.round((v.score / maxSub) * 100));
                return `
                  <div class="subtest-row" style="grid-template-columns:215px 1fr 145px 68px">
                    <span style="color:var(--text-secondary)">${escapeHtml(SUBTEST_LABELS[k] || k)}</span>
                    <div class="score-track"><div class="score-fill" style="width:${pct}%"></div></div>
                    <span class="subtest-raw mono num" style="text-align:right;color:var(--text-muted);white-space:nowrap">${escapeHtml(v.value)} ${escapeHtml(v.unit)}</span>
                    <strong class="num" style="text-align:right">${fmtNum(v.score)}</strong>
                  </div>`;
              })
              .join("")}
          </div>
        </details>
      </div>
    `;
  }

  const userRepos = state.auth.user?.unixnu_repos || [];
  const activeRepo = userRepos.find((r) => r.repo === state.selectedBoardRepo) || userRepos[0] || null;

  return `
    ${
      state.pendingDeviceCode
        ? `
          <div class="probe-card probe-listening" style="margin-bottom:18px">
            <div class="probe-head">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <span class="pulse-dot listening"></span>
                <strong style="font-size:13.5px">${state.lang === "zh" ? "无头服务器 / CLI 设备登录授权" : "Headless Server / CLI Device Authorization"}</strong>
                <span class="badge badge-soc mono">${escapeHtml(state.pendingDeviceCode)}</span>
              </div>
              <div style="display:flex;gap:6px">
                ${
                  state.deviceAuthDone
                    ? `<span class="badge badge-verified">${state.lang === "zh" ? "✓ 已授权，服务器正在自动开跑" : "✓ Authorized"}</span>`
                    : state.auth.authenticated
                      ? `<button type="button" class="btn btn-primary btn-sm" id="btn-approve-device">${state.lang === "zh" ? `以 @${state.auth.user?.login} 身份授权登录` : `Authorize as @${state.auth.user?.login}`}</button>`
                      : `<button type="button" class="btn btn-primary btn-sm" id="btn-gh-login-device">${L("ghLoginBtn")}</button>`
                }
              </div>
            </div>
            <div style="margin-top:6px;font-size:12px;color:var(--text-secondary)">
              ${
                state.lang === "zh"
                  ? "确认授权后，远端服务器将使用你的 GitHub 身份执行真实跑分并提交已核验真机成绩。"
                  : "Approving grants your remote headless server a session to run & submit verified hardware benchmarks under your GitHub account."
              }
            </div>
          </div>
        `
        : ""
    }
    <h1 class="studio-title">${L("title")}</h1>
    <p class="studio-sub">${L("sub")}</p>

    ${
      state.auth.authenticated && state.auth.user
        ? `
          <div class="user-board-bar">
            <span class="author-chip">
              ${state.auth.user.avatar_url ? `<img src="${escapeHtml(state.auth.user.avatar_url)}" alt="" />` : ""}
              <span>@${escapeHtml(state.auth.user.login)}</span>
            </span>
            ${
              userRepos.length > 1
                ? `<select id="select-board-repo" class="select" style="height:28px;font-size:12px">
                     ${userRepos
                       .map(
                         (r) =>
                           `<option value="${escapeHtml(r.repo)}" ${activeRepo && r.repo === activeRepo.repo ? "selected" : ""}>${escapeHtml(r.repo_name)} (${escapeHtml(r.board)})</option>`
                       )
                       .join("")}
                   </select>`
                : activeRepo
                  ? `<a href="${escapeHtml(activeRepo.url)}" target="_blank" rel="noopener" class="repo-pill">${escapeHtml(activeRepo.repo_name)} · ${escapeHtml(activeRepo.board)}</a>`
                  : `<span class="badge badge-muted">${state.lang === "zh" ? "未发现 UniXNU-xxxx 仓库（仅展示检测硬件）" : "No UniXNU-xxxx repo found"}</span>`
            }
          </div>`
        : ""
    }

    ${
      state.auth.authenticated && state.auth.user
        ? renderProbePanel()
        : ""
    }

    <div class="mode-selector" role="radiogroup" aria-label="Benchmark Mode">
      ${MODES.map(
        (m) => `
          <button type="button" class="mode-btn ${state.selectedMode === m.id ? "active" : ""}" data-select-mode="${m.id}" style="--mode-accent:${m.accent}">
            <span class="mode-dot"></span>
            <span>${L(m.key)}</span>
          </button>`
      ).join("")}
    </div>

    <div class="start-wrap">
      ${
        state.auth.authenticated
          ? state.probe.status === "verified"
            ? `
              <button type="button" class="start-btn" id="btn-start-bench">
                <svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor">
                  <path d="M5.5 3.8a1 1 0 0 1 1.52-.85l9.5 6.2a1 1 0 0 1 0 1.7l-9.5 6.2A1 1 0 0 1 5.5 16.2V3.8Z" />
                </svg>
                <span>${state.lang === "zh" ? "开始真机核验跑分" : "Start Verified Benchmark"}</span>
              </button>
              <span class="start-hint">${escapeHtml(TEXT[state.lang].hintByMode[state.selectedMode] || "")}</span>
            `
            : `
              <button type="button" class="start-btn" id="btn-start-probe-cta">
                <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M4 6l4 4-4 4M10 14h6" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
                <span>${
                  state.probe.status === "listening"
                    ? (state.lang === "zh" ? "等待终端执行核验指令中…" : "Waiting for Terminal Probe…")
                    : (state.lang === "zh" ? "终端真机核验后开始跑分（推荐）" : "Verify Real Hardware via Terminal First")
                }</span>
              </button>
              <span class="start-hint">${escapeHtml(TEXT[state.lang].hintByMode[state.selectedMode] || "")}</span>
              <button type="button" class="unverified-link" id="btn-start-unverified">
                ${
                  state.lang === "zh"
                    ? "无终端环境（iOS / iPadOS / Android / 鸿蒙等）直接跑分 → 成绩仅标为「未核验」，不混入已核验真机榜"
                    : "No Terminal (iOS / iPadOS / Android / HarmonyOS) — Run Unverified (separated from verified board)"
                }
              </button>
            `
          : `
            <button type="button" class="start-btn github-gate" id="btn-gh-login-start">
              <svg viewBox="0 0 24 24" width="19" height="19" fill="currentColor" aria-hidden="true">
                <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.1.78-.25.78-.55v-1.95c-3.2.7-3.87-1.54-3.87-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.23-1.28-5.23-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.17 1.18a10.97 10.97 0 0 1 5.77 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.58.24 2.75.12 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.66.79.55A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/>
              </svg>
              <span>${L("ghLoginStart")}</span>
            </button>
            <span class="start-hint">${L("ghRequiredHint")}</span>
            ${
              !state.auth.oauth_configured
                ? `<div class="oauth-notice">
                     ${escapeHtml(L("ghNotConfigured"))}<br/>
                     Callback URL: <code>${escapeHtml(state.auth.callback_url || `${window.location.origin}/auth/github/callback`)}</code>
                   </div>`
                : ""
            }
          `
      }
    </div>
  `;
}

function getActiveProbeCommand() {
  const p = state.probe;
  const isWin = state.detected?.os?.family === "Windows";
  const usePs1 = p.shellMode === "ps1" || (p.shellMode === "auto" && isWin);
  return {
    usePs1,
    cmd: (usePs1 && p.command_win) ? p.command_win : p.command,
  };
}

function renderProbePanel() {
  const p = state.probe;
  if (p.status === "verified" && p.session) {
    const res = p.session.resolution || {};
    const osI = p.session.os || {};
    const hwI = p.session.hardware || {};
    return `
      <div class="probe-card probe-verified">
        <div class="probe-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span class="badge badge-verified">${state.lang === "zh" ? "✓ 终端真机核验通过 · 不可篡改" : "✓ Terminal Hardware Verified"}</span>
            ${platformBadgeHtml(res, osI, hwI, state.lang)}
            <strong class="mono" style="font-size:13px">${escapeHtml(res.soc_id || "UNKNOWN")}</strong>
            <span style="font-size:12.5px;color:var(--text-secondary)">${escapeHtml(state.lang === "zh" ? res.device_name_zh || res.device_name : res.device_name || "")}</span>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-reverify-probe">${state.lang === "zh" ? "重新核验" : "Re-verify"}</button>
        </div>
        <div class="probe-meta mono">
          <span>${escapeHtml(osI.family || "")} ${escapeHtml(osI.version || "")}${hwI.arch ? ` · ${escapeHtml(hwI.arch)}` : ""}</span>
          <span>${hwI.cpu_cores || "?"}T / ${Math.round((hwI.ram_mb || 0) / 1024)}G</span>
          ${hwI.gpu_name ? `<span>GPU: ${escapeHtml(hwI.gpu_name)}</span>` : ""}
          <span>${escapeHtml(res.method || "")}</span>
        </div>
      </div>
    `;
  }

  if (p.status === "listening" && (p.command || p.command_win)) {
    const { usePs1, cmd } = getActiveProbeCommand();
    return `
      <div class="probe-card probe-listening">
        <div class="probe-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span class="pulse-dot listening"></span>
            <strong style="font-size:13px">${state.lang === "zh" ? "正在监听终端回传真机硬件信息…" : "Listening for terminal hardware probe…"}</strong>
            <div class="os-pills" style="margin-left:4px">
              <button type="button" class="os-pill ${!usePs1 ? "active" : ""}" data-probe-shell="sh" style="height:24px;padding:0 9px;font-size:11px">macOS / Linux / Android</button>
              <button type="button" class="os-pill ${usePs1 ? "active" : ""}" data-probe-shell="ps1" style="height:24px;padding:0 9px;font-size:11px">Windows PowerShell</button>
            </div>
          </div>
          <div style="display:flex;gap:6px">
            <button type="button" class="btn btn-primary btn-sm" id="btn-copy-probe-cmd">${state.lang === "zh" ? "复制指令" : "Copy Command"}</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-cancel-probe">${state.lang === "zh" ? "取消" : "Cancel"}</button>
          </div>
        </div>
        <code class="ioreg-cmd" style="margin-top:8px;user-select:all">${escapeHtml(cmd)}</code>
        <div style="margin-top:6px;font-size:11.5px;color:var(--text-muted)">
          ${
            usePs1
              ? (state.lang === "zh"
                  ? "在 Windows PowerShell（支持 x64 与 WoA ARM64）粘贴回车即可，开源脚本自动读取真实 CPU/显卡/内存，完成后自动亮绿灯解锁跑分。"
                  : "Paste and run in Windows PowerShell (supports x64 & Windows on ARM64). This page auto-unlocks upon completion.")
              : (state.lang === "zh"
                  ? "在 macOS（UniXNU / 白苹果 / 黑苹果）、Linux、Android Termux 或鸿蒙 Shell 粘贴执行，完成后自动亮绿灯解锁跑分。"
                  : "Paste and run in macOS (UniXNU / Apple / Hackintosh), Linux, Android Termux, or HarmonyOS shell (~0.4s).")
          }
        </div>
      </div>
    `;
  }

  return "";
}

let liveFeedRenderedCount = 0;
let liveClockTimer = null;

function stopLiveClock() {
  if (liveClockTimer) {
    clearInterval(liveClockTimer);
    liveClockTimer = null;
  }
}

function startLiveClock() {
  stopLiveClock();
  const startedAt = performance.now();
  liveClockTimer = setInterval(() => {
    const el = document.getElementById("live-clock");
    if (!el) return;
    const sec = Math.floor((performance.now() - startedAt) / 1000);
    const mm = String(Math.floor(sec / 60)).padStart(2, "0");
    const ss = String(sec % 60).padStart(2, "0");
    el.textContent = `${mm}:${ss}`;
  }, 250);
}

function animateHeroScoreCountUp() {
  const el = document.getElementById("result-hero-num");
  if (!el) return;
  const target = Number(el.dataset.targetVal || 0);
  if (!target || target <= 0) return;
  const duration = 520;
  const t0 = performance.now();
  function frame(now) {
    const p = Math.min(1, (now - t0) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = fmtNum(Math.round(target * eased));
    if (p < 1) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

function updateLiveProgressUI(prog) {
  const r = 30;
  const circ = 2 * Math.PI * r;
  const fill = document.getElementById("ring-fill");
  const barFill = document.getElementById("run-progress-fill");
  const pctEl = document.getElementById("ring-pct");
  const cntEl = document.getElementById("ring-counter");
  const titleEl = document.getElementById("live-step-title");
  const kickerEl = document.getElementById("live-stage-kicker");
  const gpuWrap = document.getElementById("gpu-canvas-wrap");
  const liveGrid = document.getElementById("live-grid");
  const sceneTag = document.getElementById("gpu-scene-tag");
  const feedEl = document.getElementById("live-feed");
  const waveSlot = document.getElementById("live-wave-slot");

  const pct = Math.min(100, Math.max(0, prog.pct));
  if (fill) fill.style.strokeDashoffset = (circ * (1 - pct / 100)).toFixed(1);
  if (barFill) barFill.style.width = `${Math.max(2, pct)}%`;
  if (pctEl) pctEl.textContent = `${pct}%`;
  if (cntEl) cntEl.textContent = `${Math.min(prog.stepIndex, prog.stepTotal)}/${prog.stepTotal}`;
  if (titleEl) titleEl.textContent = state.lang === "zh" ? prog.stepZh : prog.stepEn;
  if (kickerEl) {
    if (prog.stage === "extreme_cpu") kickerEl.textContent = L("modeExtremeCpu");
    else if (prog.stage === "extreme_gpu") kickerEl.textContent = L("modeExtremeGpu");
    else {
      const m = MODES.find((x) => x.id === prog.stage);
      kickerEl.textContent = m ? L(m.key) : "";
    }
  }

  if (waveSlot && prog.diagnostics?.sustainedWaves?.length) {
    waveSlot.innerHTML = renderWaveStripHtml(
      prog.diagnostics.sustainedWaves,
      prog.diagnostics.thermalStabilityPct,
      prog.diagnostics.schedulerBalancePct
    );
  }

  if (gpuWrap && liveGrid) {
    gpuWrap.classList.toggle("hidden", !prog.isGpuLive);
    liveGrid.classList.toggle("with-gpu", Boolean(prog.isGpuLive));
    if (sceneTag && prog.isGpuLive) sceneTag.textContent = prog.stepKey.replace("gpu_", "").toUpperCase();
  }

  document.querySelectorAll("[data-stage-pill]").forEach((pill) => {
    const st = pill.dataset.stagePill;
    const val = st === "extreme_cpu" ? prog.scores.cpu_extreme : st === "extreme_gpu" ? prog.scores.gpu_extreme : prog.scores[st];
    const valEl = pill.querySelector("[data-stage-val]");
    const isCur = prog.stage === st;
    const hasVal = val !== null && val !== undefined;
    pill.classList.toggle("active", isCur);
    pill.classList.toggle("done", hasVal && !isCur);
    if (valEl) valEl.textContent = hasVal ? fmtNum(val) : isCur ? "…" : "—";
  });

  if (feedEl && prog.feed && prog.feed.length > liveFeedRenderedCount) {
    if (liveFeedRenderedCount === 0) feedEl.innerHTML = "";
    const newCount = prog.feed.length - liveFeedRenderedCount;
    for (let idx = newCount - 1; idx >= 0; idx--) {
      const item = prog.feed[idx];
      const row = document.createElement("div");
      row.className = "feed-item feed-new";
      row.innerHTML = `
        <span style="color:var(--text-primary);font-weight:500">${escapeHtml(state.lang === "zh" ? item.zh : item.en)}</span>
        <span class="mono num" style="color:var(--text-muted)">${escapeHtml(item.value)} ${escapeHtml(item.unit)}</span>
        <strong class="num" style="color:var(--ok-text);text-align:right">${fmtNum(item.score)}</strong>
      `;
      feedEl.prepend(row);
    }
    liveFeedRenderedCount = prog.feed.length;
  }
}

function renderLeaderboardRows() {
  const data = state.boardData;
  if (!data) return `<div class="empty-state">Loading…</div>`;
  const items = data.items || [];
  if (!items.length) {
    const extraHint = state.boardVerifiedOnly && (data.unverified_total || 0) > 0
      ? `<div style="margin-top:8px"><button type="button" class="btn btn-sm" id="btn-show-unverified-board">${
          state.lang === "zh"
            ? `另有 ${data.unverified_total} 条未核验记录，点击切换查看`
            : `View ${data.unverified_total} unverified run(s)`
        }</button></div>`
      : "";
    return `
      <div class="empty-hero">
        <div class="empty-icon">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8">
            <path d="M4 17l5-7 4 5 3-4 4 6" stroke-linecap="round" stroke-linejoin="round"/>
            <rect x="3" y="4" width="18" height="16" rx="3"/>
          </svg>
        </div>
        <div style="font-size:15px;font-weight:700;color:var(--text-primary)">${L("emptyTitle")}</div>
        <div style="font-size:13px;max-width:460px">${L("empty")}</div>
        ${extraHint}
      </div>
    `;
  }

  const tabMeta = MODES.find((m) => m.id === state.boardCategory) || MODES[0];
  const metricKey = tabMeta.id;
  const maxVal = Math.max(1, (data.max_scores && data.max_scores[metricKey]) || 1);

  const isExtremeBoard = metricKey === "extreme";
  return `
    <table class="lb-table">
      <thead>
        <tr>
          <th style="width:62px">${L("colRank")}</th>
          <th>${L("colDevice")}</th>
          <th>${L("colScore")} · ${L(tabMeta.key)}</th>
          ${
            isExtremeBoard
              ? `<th>${L("modeExtremeCpu")}</th><th>${L("modeExtremeGpu")}</th>`
              : `<th>${L("colSingle")}</th><th>${L("colMulti")}</th><th>${L("colMemory")}</th><th>${L("colGpu")}</th>`
          }
        </tr>
      </thead>
      <tbody>
        ${items
          .map((item) => {
            const primary = item.scores[metricKey];
            const pct = primary ? Math.max(5, Math.min(100, Math.round((primary / maxVal) * 100))) : 0;
            const rankCls = item.rank <= 3 ? `rank-${item.rank}` : "";
            const hl = state.lastPublishedId === item.id ? "row-highlight" : "";
            return `
              <tr data-open-modal="${escapeHtml(item.id)}" class="${hl}">
                <td><span class="rank-pill num ${rankCls}">${item.rank}</span></td>
                <td>
                  <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:5px">
                    ${
                      item.author?.login
                        ? `<a href="${escapeHtml(item.author.profile_url || `https://github.com/${item.author.login}`)}" target="_blank" rel="noopener" class="author-chip" onclick="event.stopPropagation()">
                             ${item.author.avatar_url ? `<img src="${escapeHtml(item.author.avatar_url)}" alt="" />` : ""}
                             <span>@${escapeHtml(item.author.login)}</span>
                           </a>`
                        : ""
                    }
                    ${
                      item.author?.board_repo
                        ? `<a href="${escapeHtml(item.author.board_repo_url || `https://github.com/${item.author.board_repo}`)}" target="_blank" rel="noopener" class="repo-pill" onclick="event.stopPropagation()" title="${escapeHtml(item.author.board_repo)}">
                             ${escapeHtml(item.author.board_repo.split("/").pop())} · ${escapeHtml(item.author.adapted_board || item.device.board)}
                           </a>`
                        : `<span class="device-title" style="margin:0">${escapeHtml(localizedDevice(item.device))}</span>`
                    }
                  </div>
                  <div class="device-tags">
                    ${
                      item.verified_hw
                        ? `<span class="badge badge-verified" title="${escapeHtml(item.probe_source || "")}">${state.lang === "zh" ? "✓ 真机核验" : "✓ Verified"}</span>`
                        : `<span class="badge badge-warn">${state.lang === "zh" ? "未核验" : "Unverified"}</span>`
                    }
                    ${versionBadgeHtml(item.bench_version, item.client_version, data.current_version || BENCH_VERSION)}
                    ${platformBadgeHtml(item.soc, item.os, item.device, state.lang)}
                    <span class="badge badge-soc" title="${escapeHtml(item.soc.method || "")}">${["Intel", "AMD"].includes(item.soc?.vendor) ? "CPU" : "SoC"}: ${escapeHtml(item.soc.id)}</span>
                    ${osBadgeHtml(item.os, state.lang)}
                    ${["macOS", "iPadOS", "iOS"].includes(item.os?.family) ? pageBadgeHtml(item.os.page_size_bytes) : ""}
                    ${gpuBackendBadgeHtml(item.device.gpu_backend, item.device.gpu_count, item.device.vram_gb)}
                    ${adaptationPillHtml(item.adaptation, item.scores.has_gpu)}
                  </div>
                  ${
                    item.device?.gpu_count > 1 && item.device?.gpu_name
                      ? `<div class="mono" style="margin-top:4px;font-size:11px;color:var(--text-muted)">${escapeHtml(item.device.gpu_name)}</div>`
                      : ""
                  }
                </td>
                <td class="score-bar-cell">
                  <div class="score-bar-top">
                    <span class="score-primary num">${fmtNum(primary)}</span>
                    <span class="score-pct num">${pct}%</span>
                  </div>
                  <div class="score-track">
                    <div class="score-fill" style="width:${pct}%"></div>
                  </div>
                </td>
                ${
                  isExtremeBoard
                    ? `<td class="score-mini num">${item.scores.cpu_extreme ? fmtNum(item.scores.cpu_extreme) : `<span class="score-na">—</span>`}</td>
                       <td class="score-mini num">${item.scores.gpu_extreme ? fmtNum(item.scores.gpu_extreme) : `<span class="score-na">—</span>`}</td>`
                    : `<td class="score-mini num">${item.scores.cpu_single ? fmtNum(item.scores.cpu_single) : `<span class="score-na">—</span>`}</td>
                       <td class="score-mini num">${item.scores.cpu_multi ? fmtNum(item.scores.cpu_multi) : `<span class="score-na">—</span>`}</td>
                       <td class="score-mini num">${item.scores.memory ? fmtNum(item.scores.memory) : `<span class="score-na">—</span>`}</td>
                       <td class="score-mini num">${item.scores.gpu ? fmtNum(item.scores.gpu) : `<span class="score-na">—</span>`}</td>`
                }
              </tr>
            `;
          })
          .join("")}
      </tbody>
    </table>
  `;
}

function renderAuthSlot() {
  const slot = document.getElementById("auth-slot");
  if (!slot) return;
  if (state.auth.authenticated && state.auth.user) {
    const u = state.auth.user;
    slot.innerHTML = `
      <a href="${escapeHtml(u.profile_url)}" target="_blank" rel="noopener" class="gh-pill">
        ${u.avatar_url ? `<img class="gh-avatar" src="${escapeHtml(u.avatar_url)}" alt="" />` : ""}
        <span>@${escapeHtml(u.login)}</span>
      </a>
      <button type="button" class="icon-pill" id="btn-gh-logout">${L("ghLogoutBtn")}</button>
    `;
    slot.querySelector("#btn-gh-logout")?.addEventListener("click", async () => {
      stopProbePolling();
      await api.logout().catch(() => {});
      state.auth = { ...state.auth, authenticated: false, user: null };
      state.probe = { status: "idle", token: "", command: "", command_win: "", shellMode: "auto", expires_at: "", session: null };
      state.phase = "idle";
      state.lastResult = null;
      render();
    });
  } else {
    slot.innerHTML = `
      <button type="button" class="gh-pill" id="btn-gh-login-top">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true">
          <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.1.78-.25.78-.55v-1.95c-3.2.7-3.87-1.54-3.87-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.23-1.28-5.23-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.17 1.18a10.97 10.97 0 0 1 5.77 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.58.24 2.75.12 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.66.79.55A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/>
        </svg>
        <span>${L("ghLoginBtn")}</span>
      </button>
    `;
    slot.querySelector("#btn-gh-login-top")?.addEventListener("click", triggerGithubLogin);
  }
}

function triggerGithubLogin() {
  if (!state.auth.oauth_configured) {
    showToast(L("ghNotConfigured"));
    return;
  }
  window.location.href = "auth/github/login";
}

function render() {
  const footerEl = document.getElementById("footer-copy");
  if (footerEl) footerEl.textContent = L("footer");
  const langBtn = document.getElementById("lang-toggle");
  if (langBtn) langBtn.textContent = state.lang === "zh" ? "EN" : "中文";
  renderAuthSlot();

  appEl.innerHTML = `
    <section class="card studio-card">
      ${renderDetectBar()}
      <div class="studio-center">
        ${renderStudioBody()}
      </div>
    </section>

    <section class="card">
      <div class="board-head">
        <div class="board-tabs" id="board-tabs">
          ${MODES.map(
            (m) => `
              <button type="button" class="board-tab ${state.boardCategory === m.id ? "active" : ""}" data-board-cat="${m.id}" style="--tab-accent:${m.accent}">
                <span class="mode-dot" style="--mode-accent:${m.accent}"></span>
                <span>${L(m.key)}</span>
              </button>`
          ).join("")}
        </div>

        <div class="board-tools">
          <div class="os-pills">
            <button type="button" class="os-pill ${state.boardVerifiedOnly ? "active" : ""}" data-board-verified="1">
              ${state.lang === "zh" ? "✓ 已核验真机" : "✓ Verified"}${state.boardData ? ` (${state.boardData.verified_total || 0})` : ""}
            </button>
            <button type="button" class="os-pill ${!state.boardVerifiedOnly ? "active" : ""}" data-board-verified="0">
              ${state.lang === "zh" ? "含未核验" : "All"}${state.boardData ? ` (${(state.boardData.verified_total || 0) + (state.boardData.unverified_total || 0)})` : ""}
            </button>
          </div>
          <div class="os-pills">
            ${["all", "macOS", "iPadOS", "iOS", "Android", "HarmonyOS", "Windows", "Linux"]
              .map(
                (os) => `
                  <button type="button" class="os-pill ${state.boardOs === os ? "active" : ""}" data-board-os="${os}">
                    ${os === "all" ? L("allOs") : (os === "HarmonyOS" && state.lang === "zh" ? "鸿蒙" : os)}
                  </button>`
              )
              .join("")}
          </div>
          <select id="board-version" class="select mono" style="height:33px;font-size:12px" aria-label="Benchmark version">
            <option value="all" ${state.boardVersion === "all" ? "selected" : ""}>${state.lang === "zh" ? "全部版本" : "All Versions"}</option>
            ${(state.boardData?.available_versions || [BENCH_VERSION])
              .map(
                (v) =>
                  `<option value="${escapeHtml(v)}" ${state.boardVersion === v ? "selected" : ""}>${escapeHtml(v)}${v === (state.boardData?.current_version || BENCH_VERSION) ? (state.lang === "zh" ? " (最新)" : " (Latest)") : ""}</option>`
              )
              .join("")}
          </select>
          <input type="search" id="board-search" class="input" style="width:190px" placeholder="${escapeHtml(L("searchPlaceholder"))}" value="${escapeHtml(state.boardQuery)}" />
        </div>
      </div>

      <div class="table-wrap" id="board-table-wrap">
        ${renderLeaderboardRows()}
      </div>
    </section>
  `;

  bindEvents();
}

function bindEvents() {
  appEl.querySelector("#btn-toggle-hw")?.addEventListener("click", () => {
    state.showHwDrawer = !state.showHwDrawer;
    if (state.showHwDrawer) state.showOverride = false;
    render();
  });

  appEl.querySelector("#btn-toggle-override")?.addEventListener("click", () => {
    state.showOverride = !state.showOverride;
    if (state.showOverride) state.showHwDrawer = false;
    render();
  });

  appEl.querySelector("#btn-copy-ioreg")?.addEventListener("click", async () => {
    const cmd = `ioreg -rd1 -c IOPlatformExpertDevice | grep -E '"(compatible|model)"'`;
    try {
      await navigator.clipboard.writeText(cmd);
      showToast(state.lang === "zh" ? "已复制终端命令" : "Copied terminal command");
    } catch {
      showToast(cmd);
    }
  });

  appEl.querySelector("#btn-apply-override")?.addEventListener("click", async () => {
    const ioregText = appEl.querySelector("#ov-ioreg")?.value.trim() || "";
    const socInput = appEl.querySelector("#ov-soc")?.value.trim() || "";
    state.overrides = {
      claimed_soc: ioregText ? "" : socInput,
      claimed_device: appEl.querySelector("#ov-device")?.value.trim() || "",
      os_family: appEl.querySelector("#ov-os")?.value || "",
      ioreg_text: ioregText,
    };
    state.showOverride = false;
    state.detected = await detectHardware({ ...state.overrides, ...activeRepoHints() });
    render();
  });

  appEl.querySelector("#select-board-repo")?.addEventListener("change", async (e) => {
    state.selectedBoardRepo = e.target.value;
    state.detected = await detectHardware({ ...state.overrides, ...activeRepoHints() });
    render();
  });

  appEl.querySelectorAll("[data-select-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedMode = btn.dataset.selectMode;
      render();
    });
  });

  appEl.querySelector("#btn-start-bench")?.addEventListener("click", startBenchmark);
  appEl.querySelector("#btn-start-probe-cta")?.addEventListener("click", startProbeSession);
  appEl.querySelector("#btn-reverify-probe")?.addEventListener("click", startProbeSession);
  appEl.querySelector("#btn-start-unverified")?.addEventListener("click", startBenchmark);
  appEl.querySelector("#btn-cancel-probe")?.addEventListener("click", cancelProbeSession);
  appEl.querySelectorAll("[data-probe-shell]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.probe.shellMode = btn.dataset.probeShell;
      render();
    });
  });
  appEl.querySelector("#btn-copy-probe-cmd")?.addEventListener("click", async () => {
    const { cmd } = getActiveProbeCommand();
    if (!cmd) return;
    try {
      await navigator.clipboard.writeText(cmd);
      showToast(state.lang === "zh" ? "已复制终端核验指令，请粘贴到终端回车执行" : "Copied terminal probe command");
    } catch {
      showToast(cmd);
    }
  });
  appEl.querySelector("#btn-show-unverified-board")?.addEventListener("click", () => {
    state.boardVerifiedOnly = false;
    refreshLeaderboard();
  });
  appEl.querySelector("#btn-gh-login-start")?.addEventListener("click", triggerGithubLogin);
  appEl.querySelector("#btn-gh-login-device")?.addEventListener("click", () => {
    if (state.pendingDeviceCode) sessionStorage.setItem("uxb_pending_device_code", state.pendingDeviceCode);
    triggerGithubLogin();
  });
  appEl.querySelector("#btn-approve-device")?.addEventListener("click", async () => {
    if (!state.pendingDeviceCode) return;
    const btn = appEl.querySelector("#btn-approve-device");
    if (btn) btn.disabled = true;
    try {
      const r = await api.approveDeviceAuth(state.pendingDeviceCode);
      state.deviceAuthDone = true;
      sessionStorage.removeItem("uxb_pending_device_code");
      showToast(state.lang === "zh" ? `✓ 已授权服务器以 @${r.approved_as} 身份登录！` : `✓ Authorized server as @${r.approved_as}`);
      render();
    } catch (err) {
      if (btn) btn.disabled = false;
      showToast(err.message);
    }
  });
  appEl.querySelector("#btn-rerun-bench")?.addEventListener("click", () => {
    state.phase = "idle";
    state.lastResult = null;
    state.lastDiagnostics = null;
    render();
  });

  appEl.querySelector("#btn-stop-bench")?.addEventListener("click", () => {
    stopLiveClock();
    state.abortCtrl?.abort();
    state.phase = "idle";
    render();
  });

  appEl.querySelector("#btn-publish-run")?.addEventListener("click", publishResult);

  appEl.querySelectorAll("[data-board-cat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.boardCategory = btn.dataset.boardCat;
      refreshLeaderboard();
    });
  });

  appEl.querySelectorAll("[data-board-verified]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.boardVerifiedOnly = btn.dataset.boardVerified === "1";
      refreshLeaderboard();
    });
  });

  appEl.querySelectorAll("[data-board-os]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.boardOs = btn.dataset.boardOs;
      refreshLeaderboard();
    });
  });

  appEl.querySelector("#board-version")?.addEventListener("change", (e) => {
    state.boardVersion = e.target.value;
    refreshLeaderboard();
  });

  let timer = null;
  appEl.querySelector("#board-search")?.addEventListener("input", (e) => {
    state.boardQuery = e.target.value;
    clearTimeout(timer);
    timer = setTimeout(refreshLeaderboard, 180);
  });

  appEl.querySelectorAll("[data-open-modal]").forEach((row) => {
    row.addEventListener("click", () => openRunModal(row.dataset.openModal));
  });
}

async function startBenchmark() {
  if (!state.auth.authenticated) {
    triggerGithubLogin();
    return;
  }
  if (!state.detected) {
    state.detected = await detectHardware({ ...state.overrides, ...activeRepoHints() });
  }
  // Server-side authorization & anti-cheat challenge ticket before running benchmark
  let ticketInfo = null;
  try {
    ticketInfo = await api.startBench(state.selectedMode, {
      arch: state.detected?.hardware?.arch || "",
      gpu_renderer: state.detected?.hardware?.gpu_renderer || "",
      os_family: state.detected?.os?.family || "",
    });
  } catch (err) {
    if (err.status === 401) {
      state.auth = { ...state.auth, authenticated: false, user: null };
      render();
      showToast(L("ghRequiredHint"));
      return;
    }
    showToast(err.message);
    return;
  }

  state.activeTicket = ticketInfo;
  state.lastProofHash = "";

  if (!state.detected) {
    state.detected = await detectHardware({ ...state.overrides, ...activeRepoHints() });
  }
  state.abortCtrl = new AbortController();
  state.showHwDrawer = false;
  state.showOverride = false;
  liveFeedRenderedCount = 0;
  state.phase = "running";
  render();
  startLiveClock();

  try {
    const { scores, diagnostics, adaptation, proofHash } = await executeBenchmark(state.selectedMode, {
      cores: state.detected.hardware.cpu_cores,
      capabilities: state.detected.capabilities,
      gpuName: state.detected.hardware.gpu_name,
      gpuBackend: state.detected.hardware.gpu_backend,
      challenge: state.activeTicket,
      getGpuCanvas: () => document.getElementById("live-gpu-canvas"),
      onProgress: (prog) => updateLiveProgressUI(prog),
      onStepDone: (step) => {
        if (state.activeTicket?.ticket) {
          api.sendHeartbeat(state.activeTicket.ticket, step.cat, step.key).catch(() => {});
        }
      },
      signal: state.abortCtrl.signal,
    });
    stopLiveClock();
    state.lastResult = scores;
    state.lastDiagnostics = diagnostics;
    state.lastAdaptation = adaptation;
    state.lastProofHash = proofHash || "";
    state.phase = "result";
    render();
    animateHeroScoreCountUp();
  } catch (err) {
    stopLiveClock();
    if (err.name !== "AbortError") {
      showToast(`Benchmark error: ${err.message}`);
    }
    state.phase = "idle";
    render();
  }
}

async function publishResult() {
  if (!state.lastResult || !state.detected) return;
  if (!state.auth.authenticated) {
    triggerGithubLogin();
    return;
  }
  const btn = appEl.querySelector("#btn-publish-run");
  if (btn) {
    btn.disabled = true;
    btn.textContent = L("publishing");
  }

  try {
    const { os, hardware } = state.detected;
    const sc = state.lastResult;
    const hwWithDiag = {
      ...hardware,
      browser_cores: navigator.hardwareConcurrency || null,
      capabilities: {
        ...(hardware.capabilities || {}),
        diagnostics: state.lastDiagnostics || {},
      },
    };
    const repos = state.auth.user?.unixnu_repos || [];
    const chosenRepo = repos.find((r) => r.repo === state.selectedBoardRepo) || repos[0] || null;
    const payload = {
      schema_version: "1.0",
      mode: state.selectedMode,
      client_version: BENCH_CLIENT_VERSION,
      submitter: state.auth.user?.login || "github-user",
      board_repo: chosenRepo?.repo || "",
      board_name: chosenRepo?.board || "",
      probe_token: state.probe.status === "verified" ? state.probe.token : "",
      bench_ticket: state.activeTicket?.ticket || "",
      proof_hash: state.lastProofHash || "",
      notes: `${L(MODES.find((m) => m.id === state.selectedMode)?.key || "modeOverall")} · ${Object.keys(sc.subtests || {}).length} subtests`,
      os,
      hardware: hwWithDiag,
      scores: {
        cpu_single: sc.cpu_single,
        cpu_multi: sc.cpu_multi,
        memory: sc.memory,
        gpu: sc.gpu,
        extreme: sc.extreme,
        subtests: sc.subtests || {},
      },
    };
    const created = await api.submitRun(payload);
    state.activeTicket = null;
    state.lastProofHash = "";
    state.lastPublishedId = created.id;
    state.boardCategory = state.selectedMode;
    state.boardVerifiedOnly = Boolean(created.verified_hw);
    if (state.boardOs !== "all" && state.boardOs !== created.os.family) {
      state.boardOs = "all";
    }
    // Single-use hardware attestation token is consumed upon submit -> require fresh probe for next run
    if (created.verified_hw) {
      stopProbePolling();
      state.probe = { status: "idle", token: "", command: "", command_win: "", shellMode: "auto", expires_at: "", session: null };
    }
    if (created.integrity_status === "flagged") {
      showToast(state.lang === "zh" ? "成绩已记录但触发防作弊异常风控，待管理员审核后上榜" : "Score flagged for integrity review");
    } else {
      showToast(L("published"));
    }
    await refreshLeaderboard();
    openRunModal(created.id);
  } catch (err) {
    showToast(err.message);
    if (btn) {
      btn.disabled = false;
      btn.textContent = L("publishBtn");
    }
  }
}

async function refreshLeaderboard() {
  state.boardData = await api.getLeaderboard({
    category: state.boardCategory,
    os_family: state.boardOs,
    verified_only: state.boardVerifiedOnly ? "true" : "false",
    version: state.boardVersion,
    q: state.boardQuery,
    limit: 60,
  });
  render();
}

async function openRunModal(runId) {
  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-panel"><div class="empty-state">Loading…</div></div>
    </div>
  `;
  try {
    const [run, stats] = await Promise.all([api.getRun(runId), api.getStats()]);
    const peaks = {
      overall: stats.champions?.overall?.scores?.overall || run.scores.overall || 1,
      cpu_single: stats.champions?.cpu_single?.scores?.cpu_single || run.scores.cpu_single || 1,
      cpu_multi: stats.champions?.cpu_multi?.scores?.cpu_multi || run.scores.cpu_multi || 1,
      memory: stats.champions?.memory?.scores?.memory || run.scores.memory || 1,
      gpu: stats.champions?.gpu?.scores?.gpu || run.scores.gpu || 1,
    };
    const radarVals = [
      (run.scores.overall || 0) / peaks.overall,
      (run.scores.cpu_single || 0) / peaks.cpu_single,
      (run.scores.cpu_multi || 0) / peaks.cpu_multi,
      (run.scores.memory || 0) / peaks.memory,
      (run.scores.gpu || 0) / peaks.gpu,
    ];
    const subtests = Object.entries(run.subtests || {});
    const maxSub = Math.max(1, ...subtests.map(([, v]) => v.score || 0));
    const compatList = run.hardware?.dt_compatible || [];
    const spoofed = run.resolution?.spoofed_apple_board || "";
    const caps = run.hardware?.capabilities || {};
    const cs = caps.diagnostics?.cacheStaircase;

    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-panel" role="dialog" aria-modal="true">
          <div class="modal-head">
            <div>
              <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-bottom:6px">
                ${
                  run.author?.login
                    ? `<a href="${escapeHtml(run.author.profile_url || `https://github.com/${run.author.login}`)}" target="_blank" rel="noopener" class="author-chip">
                         ${run.author.avatar_url ? `<img src="${escapeHtml(run.author.avatar_url)}" alt="" />` : ""}
                         <span>@${escapeHtml(run.author.login)}</span>
                       </a>`
                    : ""
                }
                ${
                  run.author?.board_repo
                    ? `<a href="${escapeHtml(run.author.board_repo_url || `https://github.com/${run.author.board_repo}`)}" target="_blank" rel="noopener" class="repo-pill">
                         ${escapeHtml(run.author.board_repo)} (${escapeHtml(run.author.adapted_board || run.device.board)})
                       </a>`
                    : ""
                }
              </div>
              <h2 style="margin:0;font-size:19px;font-weight:800">${escapeHtml(localizedDevice(run.device))}</h2>
              <div class="device-tags" style="margin-top:8px">
                ${
                  run.verified_hw
                    ? `<span class="badge badge-verified">${state.lang === "zh" ? "✓ 终端真机核验" : "✓ Verified Hardware"}</span>`
                    : `<span class="badge badge-warn">${state.lang === "zh" ? "未核验" : "Unverified"}</span>`
                }
                ${versionBadgeHtml(run.bench_version, run.client_version, state.boardData?.current_version || BENCH_VERSION)}
                ${platformBadgeHtml(run.soc, run.os, run.device, state.lang)}
                <span class="badge badge-soc">${["Intel", "AMD"].includes(run.soc?.vendor) ? "CPU" : "SoC"}: ${escapeHtml(run.soc.id)}</span>
                ${osBadgeHtml(run.os, state.lang)}
                ${["macOS", "iPadOS", "iOS"].includes(run.os?.family) ? pageBadgeHtml(run.os.page_size_bytes) : ""}
                ${gpuBackendBadgeHtml(run.device.gpu_backend, run.device.gpu_count, run.device.vram_gb)}
                <span class="badge badge-verified">${escapeHtml(run.soc.method)}</span>
              </div>
            </div>
            <button type="button" class="modal-close" id="modal-close-btn" aria-label="Close">×</button>
          </div>

          <div class="result-mini-grid" style="margin-bottom:16px">
            ${
              run.scores.extreme
                ? `
                  <div class="result-mini-card"><div class="result-mini-k">${L("modeExtreme")}</div><div class="result-mini-v num">${fmtNum(run.scores.extreme)}</div></div>
                  <div class="result-mini-card"><div class="result-mini-k">${L("modeExtremeCpu")}</div><div class="result-mini-v num">${fmtNum(run.scores.cpu_extreme)}</div></div>
                  <div class="result-mini-card"><div class="result-mini-k">${L("modeExtremeGpu")}</div><div class="result-mini-v num">${fmtNum(run.scores.gpu_extreme)}</div></div>
                `
                : `
                  <div class="result-mini-card"><div class="result-mini-k">${L("modeOverall")}</div><div class="result-mini-v num">${fmtNum(run.scores.overall)}</div></div>
                  <div class="result-mini-card"><div class="result-mini-k">${L("modeSingle")}</div><div class="result-mini-v num">${fmtNum(run.scores.cpu_single)}</div></div>
                  <div class="result-mini-card"><div class="result-mini-k">${L("modeMulti")}</div><div class="result-mini-v num">${fmtNum(run.scores.cpu_multi)}</div></div>
                  <div class="result-mini-card"><div class="result-mini-k">${L("modeMemory")}</div><div class="result-mini-v num">${fmtNum(run.scores.memory)}</div></div>
                  <div class="result-mini-card"><div class="result-mini-k">${L("modeGpu")}</div><div class="result-mini-v num">${fmtNum(run.scores.gpu)}</div></div>
                `
            }
          </div>

          <div style="margin-bottom:16px">${renderAdaptationGrid(run.adaptation)}</div>

          <div class="grid-2" style="margin-bottom:16px">
            <div>
              <div class="field-label">${L("modalRadar")}</div>
              ${renderRadarSvg(
                [{ label: run.soc.id, values: radarVals }],
                [L("modeOverall"), L("colSingle"), L("colMulti"), L("colMemory"), L("colGpu")]
              )}
            </div>
            <div>
              <div class="field-label">${L("modalSubtests")} (${subtests.length})</div>
              <div style="max-height:260px;overflow-y:auto;padding-right:4px">
                ${
                  subtests.length
                    ? subtests
                        .map(([k, v]) => {
                          const pct = Math.max(8, Math.round((v.score / maxSub) * 100));
                          return `
                            <div class="subtest-row">
                              <span style="color:var(--text-secondary)">${escapeHtml(SUBTEST_LABELS[k] || k)}</span>
                              <div class="score-track"><div class="score-fill" style="width:${pct}%"></div></div>
                              <span class="subtest-raw mono num" style="text-align:right;color:var(--text-muted)">${escapeHtml(v.value)} ${escapeHtml(v.unit)}</span>
                              <strong class="num" style="text-align:right">${fmtNum(v.score)}</strong>
                            </div>`;
                        })
                        .join("")
                    : `<div style="color:var(--text-muted);font-size:12.5px;padding:12px 0">—</div>`
                }
              </div>
            </div>
          </div>

          ${
            caps.diagnostics?.sustainedWaves?.length
              ? `<div style="margin-bottom:14px">${renderWaveStripHtml(caps.diagnostics.sustainedWaves, caps.diagnostics.thermalStabilityPct, caps.diagnostics.schedulerBalancePct)}</div>`
              : ""
          }

          ${
            cs
              ? `
                <div style="margin-bottom:14px">
                  <div class="field-label">${L("cacheTitle")}</div>
                  <div class="cache-stairs">
                    <div class="cache-tier"><div class="cache-tier-lbl">L1 (32K)</div><div class="cache-tier-val num">${cs.l1_32k} ns</div></div>
                    <div class="cache-tier"><div class="cache-tier-lbl">L2 (512K)</div><div class="cache-tier-val num">${cs.l2_512k} ns</div></div>
                    <div class="cache-tier"><div class="cache-tier-lbl">L3 (4M)</div><div class="cache-tier-val num">${cs.l3_4m} ns</div></div>
                    <div class="cache-tier"><div class="cache-tier-lbl">DRAM (32M)</div><div class="cache-tier-val num">${cs.dram_32m} ns</div></div>
                  </div>
                </div>`
              : ""
          }

          <div style="border-top:1px solid var(--border-hairline);padding-top:14px">
            <div class="field-label">${L("modalHardware")}</div>
            ${renderClusterTopology(run.hardware?.cpu_clusters, run.device.cpu_cores, run.device.arch || run.hardware?.arch)}
            ${
              compatList.length
                ? `
                  <div class="dt-chip-list">
                    ${compatList
                      .map((entry, idx) => {
                        const isSpoof = idx === 0 && entry === spoofed;
                        return `<span class="dt-chip ${isSpoof ? "spoofed" : "real"}">[${idx}] ${escapeHtml(entry)} · ${isSpoof ? L("spoofTag") : L("realTag")}</span>`;
                      })
                      .join("")}
                  </div>`
                : `<div style="font-size:12.5px;color:var(--text-secondary)">GPU Renderer: <span class="mono">${escapeHtml(run.device.gpu_name || "—")}</span></div>`
            }
          </div>
        </div>
      </div>
    `;

    const close = () => { modalRoot.innerHTML = ""; };
    modalRoot.querySelector("#modal-close-btn")?.addEventListener("click", close);
    modalRoot.querySelector("#modal-backdrop")?.addEventListener("click", (e) => {
      if (e.target.id === "modal-backdrop") close();
    });
  } catch (err) {
    modalRoot.innerHTML = "";
    showToast(err.message);
  }
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && modalRoot.innerHTML) modalRoot.innerHTML = "";
});

function initChrome() {
  document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
  document.getElementById("lang-toggle")?.addEventListener("click", () => {
    state.lang = state.lang === "zh" ? "en" : "zh";
    localStorage.setItem("unixnu_bench_lang", state.lang);
    document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
    render();
  });
}

function activeRepoHints() {
  const repos = state.auth.user?.unixnu_repos || [];
  const active = repos.find((r) => r.repo === state.selectedBoardRepo) || repos[0] || null;
  return {
    board_hint: active?.board || "",
    soc_hint: active?.soc_hint || "",
  };
}

function applyVerifiedProbeToDetected(session) {
  if (!session || !state.detected) return;
  const pOs = session.os || {};
  const pHw = session.hardware || {};
  const pRes = session.resolution || {};
  state.detected = {
    ...state.detected,
    source: "iodt_probe",
    os: {
      ...state.detected.os,
      ...pOs,
    },
    hardware: {
      ...state.detected.hardware,
      arch: pHw.arch || state.detected.hardware.arch,
      cpu_brand: pHw.cpu_brand || state.detected.hardware.cpu_brand || "",
      is_hackintosh: Boolean(pHw.is_hackintosh || state.detected.hardware.is_hackintosh),
      dt_compatible: pHw.dt_compatible || [],
      dt_model: pHw.dt_model || "",
      cpu_compatibles: pHw.cpu_compatibles || [],
      arm_io_compatibles: pHw.arm_io_compatibles || [],
      isa_features: pHw.isa_features || [],
      cpu_cores: pHw.cpu_cores || state.detected.hardware.cpu_cores,
      ram_mb: pHw.ram_mb || state.detected.hardware.ram_mb,
      gpu_name: pHw.gpu_name || state.detected.hardware.gpu_name,
      gpu_renderer: pHw.gpu_renderer || state.detected.hardware.gpu_renderer,
      gpu_backend:
        pHw.gpu_backend === "NativeMetal" || pHw.gpu_backend === "Software"
          ? pHw.gpu_backend
          : state.detected.hardware.gpu_backend,
    },
    resolution: pRes.soc_id ? pRes : state.detected.resolution,
  };
}

function stopProbePolling() {
  if (state.probePollTimer) {
    clearInterval(state.probePollTimer);
    state.probePollTimer = null;
  }
}

function cancelProbeSession() {
  stopProbePolling();
  state.probe = { status: "idle", token: "", command: "", command_win: "", shellMode: "auto", expires_at: "", session: null };
  render();
}

async function startProbeSession() {
  if (!state.auth.authenticated) {
    triggerGithubLogin();
    return;
  }
  stopProbePolling();
  try {
    const created = await api.createProbeSession();
    state.probe = {
      status: "listening",
      token: created.token,
      command: created.command,
      command_win: created.command_win || "",
      shellMode: "auto",
      expires_at: created.expires_at,
      session: null,
    };
    render();
    try {
      const { cmd } = getActiveProbeCommand();
      await navigator.clipboard.writeText(cmd);
      showToast(state.lang === "zh" ? "已启动监听并自动复制终端指令，请粘贴到终端回车执行" : "Listening & copied probe command to clipboard");
    } catch {}

    state.probePollTimer = setInterval(async () => {
      if (state.probe.status !== "listening" || !state.probe.token) {
        stopProbePolling();
        return;
      }
      try {
        const ps = await api.getProbeSession(state.probe.token);
        if (ps.status === "verified") {
          stopProbePolling();
          state.probe = {
            ...state.probe,
            status: "verified",
            session: ps,
          };
          applyVerifiedProbeToDetected(ps);
          showToast(
            state.lang === "zh"
              ? `✓ 真机硬件核验成功：${ps.resolution?.soc_id || "Verified"}`
              : `✓ Hardware verified: ${ps.resolution?.soc_id || "Verified"}`
          );
          render();
        }
      } catch (err) {
        if (err.status === 404) {
          stopProbePolling();
          state.probe = { status: "idle", token: "", command: "", command_win: "", shellMode: "auto", expires_at: "", session: null };
          showToast(state.lang === "zh" ? "核验会话已过期，请重新生成指令" : "Probe session expired");
          render();
        }
      }
    }, 1200);
  } catch (err) {
    showToast(err.message);
  }
}

async function boot() {
  initChrome();
  const qs = new URLSearchParams(window.location.search);
  const devCode = (qs.get("device_code") || sessionStorage.getItem("uxb_pending_device_code") || "").trim().toUpperCase();
  if (devCode) {
    state.pendingDeviceCode = devCode;
    sessionStorage.setItem("uxb_pending_device_code", devCode);
  }
  if (qs.get("auth_error")) {
    showToast(`GitHub OAuth: ${qs.get("auth_error")}`);
    window.history.replaceState({}, "", window.location.pathname);
  }
  render();
  const [me, boardData, catalog] = await Promise.all([
    api.getMe().catch(() => ({ authenticated: false, oauth_configured: false, callback_url: "", user: null })),
    api.getLeaderboard({
      category: state.boardCategory,
      os_family: state.boardOs,
      verified_only: state.boardVerifiedOnly ? "true" : "false",
      version: state.boardVersion,
      limit: 60,
    }),
    api.getCatalogSocs().catch(() => ({ items: [] })),
  ]);
  state.auth = me;
  if (me?.user?.unixnu_repos?.length && !state.selectedBoardRepo) {
    state.selectedBoardRepo = me.user.unixnu_repos[0].repo;
  }
  state.boardData = boardData;
  state.knownSocs = catalog.items || [];
  state.detected = await detectHardware({ ...state.overrides, ...activeRepoHints() });
  // Never auto-restore terminal probe across page opens/browsers (prevents cross-browser smurfing)
  render();
}

boot();
