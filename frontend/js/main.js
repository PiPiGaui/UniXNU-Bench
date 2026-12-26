/**
 * UniXNU Bench — Streamlined Single-Page Studio + Full 22-Subtest Benchmark + Leaderboard
 */

import { api } from "./api.js";
import { detectHardware } from "./detector.js";
import { executeBenchmark, BENCH_VERSION, BENCH_CLIENT_VERSION } from "./benchEngine.js";
import { escapeHtml, fmtNum, chipKindLabel, osBadgeHtml, platformBadgeHtml, pageBadgeHtml, gpuBackendBadgeHtml, renderRadarSvg, renderClusterTopology, renderIndexBarChart } from "./charts.js";
import { unlockCrabAudio, isDesktopNonUniXnu, playCrabEasterEgg } from "./crabEaster.js";
import { runMetalFeatureProbe } from "./metalProbe.js";

const TEXT = {
  zh: {
    title: "UniXNU Bench",
    sub: "跨平台硬件基准测试",
    detecting: "正在检测硬件…",
    hwDetailBtn: "规格",
    editDevice: "编辑",
    saveDevice: "确认",
    modeOverall: "综合",
    modeExtreme: "极限",
    modeSingle: "单核",
    modeMulti: "多核",
    modeMemory: "内存",
    modeGpu: "GPU",
    modeExtremeCpu: "CPU 极限",
    modeExtremeGpu: "GPU 极限",
    startBtn: "开始测试",
    ghLoginStart: "使用 GitHub 登录",
    ghLoginBtn: "登录",
    ghLogoutBtn: "退出",
    ghRequiredHint: "登录后可运行测试并提交成绩",
    ghNotConfigured: "未配置 GitHub OAuth（GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET）",
    stopBtn: "停止",
    rerunBtn: "重测",
    publishBtn: "提交成绩",
    publishing: "提交中…",
    published: "已提交",
    hintByMode: {
      overall: "25–26 项测试 · 约 100 秒",
      extreme: "CPU / GPU 满载测试 · 约 50 秒",
      cpu_single: "7 项单核测试 · 约 22 秒",
      cpu_multi: "5 项多核与稳态测试 · 约 28 秒",
      memory: "7 项内存、缓存与 I/O 测试 · 约 22 秒",
      gpu: "6–7 项图形与算力测试 · 约 26 秒",
    },
    allOs: "全部",
    searchPlaceholder: "搜索设备、SoC 或用户",
    colRank: "排名",
    colDevice: "设备",
    colScore: "得分",
    colSingle: "单核",
    colMulti: "多核",
    colMemory: "内存",
    colGpu: "GPU",
    emptyTitle: "暂无记录",
    empty: "登录后运行测试即可提交首条成绩",
    footer: "开源跨平台硬件基准测试",
    iodtBadge: "IODeviceTree",
    repoBadge: "仓库关联",
    gpuBadge: "GPU 识别",
    browserBadge: "浏览器检测",
    modalHardware: "硬件与设备树",
    modalSubtests: "子项成绩",
    modalRadar: "五维对比",
    spoofTag: "伪装层",
    realTag: "设备树",
    subtestsSummary: "子项明细",
    cacheTitle: "缓存延迟",
    stabilityLabel: "稳态",
  },
  en: {
    title: "UniXNU Bench",
    sub: "Cross-platform hardware benchmark",
    detecting: "Detecting hardware…",
    hwDetailBtn: "Specs",
    editDevice: "Edit",
    saveDevice: "Apply",
    modeOverall: "Overall",
    modeExtreme: "Extreme",
    modeSingle: "Single",
    modeMulti: "Multi",
    modeMemory: "Memory",
    modeGpu: "GPU",
    modeExtremeCpu: "CPU Extreme",
    modeExtremeGpu: "GPU Extreme",
    startBtn: "Start",
    ghLoginStart: "Sign in with GitHub",
    ghLoginBtn: "Sign in",
    ghLogoutBtn: "Sign out",
    ghRequiredHint: "Sign in to run and submit",
    ghNotConfigured: "GitHub OAuth is not configured (set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET).",
    stopBtn: "Stop",
    rerunBtn: "Rerun",
    publishBtn: "Submit",
    publishing: "Submitting…",
    published: "Submitted",
    hintByMode: {
      overall: "25–26 tests · ~100s",
      extreme: "CPU / GPU burn-in · ~50s",
      cpu_single: "7 single-core tests · ~22s",
      cpu_multi: "5 multi-core & stability tests · ~28s",
      memory: "7 memory, cache & I/O tests · ~22s",
      gpu: "6–7 graphics & compute tests · ~26s",
    },
    allOs: "All",
    searchPlaceholder: "Search device, SoC, or user",
    colRank: "Rank",
    colDevice: "Device",
    colScore: "Score",
    colSingle: "Single",
    colMulti: "Multi",
    colMemory: "Memory",
    colGpu: "GPU",
    emptyTitle: "No runs yet",
    empty: "Sign in to submit the first run",
    footer: "Open-source cross-platform benchmark",
    iodtBadge: "IODeviceTree",
    repoBadge: "Repo linked",
    gpuBadge: "GPU detected",
    browserBadge: "Browser",
    modalHardware: "Hardware & Device Tree",
    modalSubtests: "Subtests",
    modalRadar: "Radar",
    spoofTag: "Spoof",
    realTag: "Device tree",
    subtestsSummary: "Subtests",
    cacheTitle: "Cache latency",
    stabilityLabel: "Stability",
  },
};

const MODES = [
  { id: "overall", key: "modeOverall", accent: "var(--accent)", grad: "var(--accent)" },
  { id: "extreme", key: "modeExtreme", accent: "var(--warn-text)", grad: "var(--accent)" },
  { id: "cpu_single", key: "modeSingle", accent: "var(--accent-blue)", grad: "var(--accent)" },
  { id: "cpu_multi", key: "modeMulti", accent: "var(--accent-blue)", grad: "var(--accent)" },
  { id: "memory", key: "modeMemory", accent: "var(--ok-text)", grad: "var(--accent)" },
  { id: "gpu", key: "modeGpu", accent: "var(--accent-blue)", grad: "var(--accent)" },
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
  apple_storage_io: "Storage · OPFS / Disk",
  apple_audio_dsp: "Audio · 48kHz Multi-Voice DSP",
  gpu_pso_compile: "GPU · 16-Shader PSO Compile",
  gpu_shader_fp32: "GPU · 1K FP32 Shader",
  gpu_raymarch_3d: "GPU · 3D SDF Raymarching",
  gpu_geometry_tris: "GPU · 150K Triangles",
  gpu_texture_fill: "GPU · 1K Texture Fillrate",
  apple_vsync_compositor: "Compositor · VSync",
  gpu_webgpu_compute: "WebGPU · WGSL Compute",
  extreme_cpu_fp64: "CPU 极限 · 128×128 FP64",
  extreme_cpu_wasm_crypto: "CPU 极限 · WASM + AES/SHA",
  extreme_cpu_torture: "CPU 极限 · 5 波稳态",
  extreme_gpu_fp32_burn: "GPU 极限 · 2K FP32",
  extreme_gpu_raymarch: "GPU 极限 · 112 步光追",
  extreme_gpu_vram_overdraw: "GPU 极限 · 48 层显存带宽",
  extreme_gpu_webgpu_tflops: "GPU 极限 · WebGPU 16MB",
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
  metalMatrix: null,
  metalProbing: false,
  overrides: { claimed_soc: "", claimed_device: "", os_family: "", ioreg_text: "" },
  abortCtrl: null,

  boardScope: "unixnu", // unixnu | desktop | all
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
      if (st === "ok") return "正常";
      if (st === "compat") return "兼容";
      if (st === "degraded") return "降级";
      return "缺失";
    }
    if (st === "ok") return "OK";
    if (st === "compat") return "Compat";
    if (st === "degraded") return "Degraded";
    return "Missing";
  };

  return `
    <div style="width:100%">
      <div class="field-label" style="text-align:left;margin-bottom:6px">
        ${state.lang === "zh" ? `适配度 ${adaptation.score}%` : `Adaptation ${adaptation.score}%`}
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

function renderMetalMatrixHtml(matrix, metalInfo, nativeFeatures, opts = {}) {
  const shaderTrans = opts.shaderTranslation || null;
  if (!matrix && !metalInfo && !nativeFeatures && !shaderTrans) return "";
  const lang = opts.lang || state.lang;
  const isZh = lang === "zh";
  const showRerun = Boolean(opts.showRerun);
  const open = opts.open !== undefined ? opts.open : Boolean(matrix?.failed > 0);
  const groupTitles = {
    core: isZh ? "后端与加速" : "Core & Backend",
    shader: isZh ? "着色器与管线" : "Shader & Pipeline",
    color: isZh ? "浮点缓冲与色彩" : "Color & Framebuffers",
    texture: isZh ? "纹理压缩与采样" : "Textures & Sampling",
    webgpu: isZh ? "WebGPU 计算与高级" : "WebGPU Compute & Features",
    translate: isZh ? "转译着色器兼容性" : "Shader Translation (GLSL→MTL)",
  };
  const statusGlyph = (s) => (s === "pass" ? "✓" : s === "compat" ? "~" : s === "fail" ? "✗" : "—");
  const statusText = (s) => {
    if (isZh) return s === "pass" ? "通过" : s === "compat" ? "兼容" : s === "fail" ? "异常" : "不支持";
    return s === "pass" ? "Pass" : s === "compat" ? "Compat" : s === "fail" ? "Fail" : "N/A";
  };

  let summaryBadge = "";
  if (matrix && Array.isArray(matrix.checks)) {
    const cls = matrix.failed > 0 ? "is-fail" : matrix.passed >= matrix.total - 3 ? "is-ok" : "is-warn";
    const parts = [`${matrix.passed}/${matrix.total}`];
    if (matrix.failed > 0) parts.push(isZh ? `${matrix.failed} 异常` : `${matrix.failed} fail`);
    else if (matrix.compat > 0) parts.push(isZh ? `${matrix.compat} 兼容` : `${matrix.compat} compat`);
    summaryBadge = `<span class="metal-pill ${cls} num">${escapeHtml(parts.join(" · "))}</span>`;
  }

  let nativeInfoHtml = "";
  if (metalInfo && (metalInfo.metal_support || metalInfo.chipset || metalInfo.gpu_cores)) {
    const chips = [
      metalInfo.metal_support ? `${isZh ? "原生 Metal" : "Native Metal"}: ${metalInfo.metal_support}` : "",
      metalInfo.gpu_cores ? `${metalInfo.gpu_cores} ${isZh ? "核心" : "Cores"}` : "",
      metalInfo.chipset ? metalInfo.chipset : "",
    ].filter(Boolean);
    nativeInfoHtml += `
      <div class="metal-native-strip">
        <span class="metal-native-tag">${isZh ? "终端核验" : "Terminal Probe"}</span>
        ${chips.map((c) => `<span class="meta-chip is-neutral mono">${escapeHtml(c)}</span>`).join("")}
      </div>`;
  }
  if (shaderTrans && typeof shaderTrans === "object" && Object.keys(shaderTrans).length) {
    const labelMap = {
      opengl: "OpenGL.fw",
      opencl: "OpenCL.fw",
      coreimage: "CoreImage.fw",
      metalperformanceshaders: "MPS.fw",
      videotoolbox: "VideoToolbox.fw",
      quartzcore: "QuartzCore.fw",
      metal_compiler: "xcrun metal",
      moltenvk: "MoltenVK",
    };
    const stPills = Object.entries(shaderTrans).map(([k, v]) => {
      const ok = v === "present";
      return `<span class="metal-feat ${ok ? "is-pass" : "is-un"} mono">${ok ? "✓" : "—"} ${escapeHtml(labelMap[k] || k)}</span>`;
    });
    nativeInfoHtml += `
      <div class="metal-native-block">
        <div class="metal-group-title">${isZh ? "原生图形/转译栈 (终端检测)" : "Native Graphics & Translation Frameworks"}</div>
        <div class="metal-feat-pills">${stPills.join("")}</div>
      </div>`;
  }
  if (nativeFeatures && typeof nativeFeatures === "object" && Object.keys(nativeFeatures).length) {
    const bools = [
      ["unified_memory", "Unified Mem"],
      ["raytracing", "Raytracing"],
      ["float32_filtering", "FP32 Filter"],
      ["msaa_32bit", "32b MSAA"],
      ["bc_textures", "BC Tex"],
      ["dynamic_libraries", "DynLibs"],
      ["function_pointers", "FnPtrs"],
      ["barycentric_coords", "Barycentrics"],
      ["pull_model_interp", "PullInterp"],
      ["iosurface_ok", "IOSurface"],
      ["opengl_41_ok", "OpenGL 4.1→MTL"],
      ["coreimage_metal_ok", "CoreImage→MTL"],
    ];
    const fam = Array.isArray(nativeFeatures.families) ? nativeFeatures.families : [];
    const pills = [
      ...fam.map((f) => `<span class="metal-feat is-pass mono">✓ ${escapeHtml(f)}</span>`),
      nativeFeatures.argument_buffers_tier
        ? `<span class="metal-feat is-pass mono">ArgBuf T${escapeHtml(nativeFeatures.argument_buffers_tier)}</span>`
        : "",
      nativeFeatures.max_threads_per_group
        ? `<span class="metal-feat is-neutral mono">TG ${escapeHtml(nativeFeatures.max_threads_per_group)}</span>`
        : "",
      ...bools
        .filter(([k]) => k in nativeFeatures)
        .map(([k, lbl]) => {
          const ok = Boolean(nativeFeatures[k]);
          return `<span class="metal-feat ${ok ? "is-pass" : "is-un"} mono">${ok ? "✓" : "—"} ${escapeHtml(lbl)}</span>`;
        }),
    ].filter(Boolean);
    nativeInfoHtml += `
      <div class="metal-native-block">
        <div class="metal-group-title">${isZh ? "原生 Metal.framework (MTLDevice)" : "Native Metal.framework (MTLDevice)"}</div>
        <div class="metal-feat-pills">${pills.join("")}</div>
      </div>`;
  }

  let groupsHtml = "";
  if (matrix && Array.isArray(matrix.checks) && matrix.checks.length) {
    const order = ["core", "shader", "color", "texture", "webgpu", "translate"];
    groupsHtml = `<div class="metal-groups">${order
      .map((gid) => {
        const items = matrix.checks.filter((c) => c.group === gid);
        if (!items.length) return "";
        return `
          <div class="metal-group">
            <div class="metal-group-title">${escapeHtml(groupTitles[gid] || gid)}</div>
            <div class="metal-check-list">
              ${items
                .map(
                  (c) => `
                  <div class="metal-check st-${escapeHtml(c.status)}" title="${escapeHtml(`${statusText(c.status)}${c.detail ? ` · ${c.detail}` : ""}`)}">
                    <span class="metal-st-ico" aria-hidden="true">${statusGlyph(c.status)}</span>
                    <span class="metal-ck-name">${escapeHtml(isZh ? c.zh : c.en)}</span>
                    <span class="metal-ck-detail mono">${escapeHtml(c.detail || statusText(c.status))}</span>
                  </div>`
                )
                .join("")}
            </div>
          </div>`;
      })
      .join("")}</div>`;
  }

  const headSub = matrix
    ? `${isZh ? "Web 实测（WebGL2 / WebGPU → Metal 管线）" : "Web runtime probe (WebGL2 / WebGPU → Metal)"}${matrix.elapsedMs !== undefined ? ` · ${matrix.elapsedMs}ms` : ""}`
    : (isZh ? "原生 Metal 特性" : "Native Metal capabilities");

  return `
    <details class="metal-panel" ${open ? "open" : ""}>
      <summary class="metal-panel-head">
        <div class="metal-head-left">
          <span class="metal-panel-title">${isZh ? "Metal / GPU 特性体检" : "Metal / GPU Features"}</span>
          ${summaryBadge}
          <span class="metal-head-sub">${escapeHtml(headSub)}</span>
        </div>
        ${showRerun ? `<button type="button" class="btn btn-ghost btn-sm" id="btn-rerun-metal-probe">${state.metalProbing ? (isZh ? "检测中…" : "Probing…") : (isZh ? "重新体检" : "Re-run")}</button>` : ""}
      </summary>
      <div class="metal-panel-body">
        ${nativeInfoHtml}
        ${groupsHtml}
      </div>
    </details>
  `;
}

function renderHwDrawer(det) {
  const c = det.capabilities || {};
  const d = c.display || {};
  const gl = c.webgl || {};
  const wgpu = c.webgpu || {};
  const wasm = c.wasm || {};
  const codecs = c.codecs || {};

  const hwLabel = chipKindLabel({
    id: det.resolution?.soc_id,
    vendor: det.resolution?.soc_vendor,
    method: det.resolution?.method,
  });

  return `
    <div class="hw-drawer">
      <div class="hw-group">
        <div class="hw-group-title">CPU / WASM / Crypto</div>
        <div class="hw-kv"><span>${hwLabel === "GPU" ? "GPU" : hwLabel === "CPU" ? "CPU" : "Real SoC"}</span><span class="mono">${escapeHtml(det.resolution.soc_id)}</span></div>
        <div class="hw-kv"><span>Detect Method</span><span class="mono" style="font-size:11px;text-align:right">${escapeHtml(det.resolution.method || "—")}</span></div>
        <div class="hw-kv"><span>Logical Threads</span><span class="num">${det.hardware.cpu_cores}</span></div>
        <div class="hw-kv"><span>RAM / Page Size</span><span class="num">${(det.hardware.ram_mb / 1024).toFixed(0)} GiB · ${det.os.page_size_bytes === 16384 ? "16K" : "4K"}</span></div>
        <div class="hw-kv"><span>WASM SIMD / Threads</span><span>${wasm.simd ? "SIMD ✓" : "No SIMD"} · ${wasm.threads ? "SAB ✓" : "No SAB"}</span></div>
        <div class="hw-kv"><span>WebCrypto</span><span>${c.webCrypto ? "AES-GCM / SHA ✓" : "Unavailable"}</span></div>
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
    ${renderMetalMatrixHtml(
      state.metalMatrix || c.metalMatrix || null,
      state.probe.session?.hardware?.metal_info || c.metal_info || null,
      c.nativeMetalFeatures || null,
      {
        lang: state.lang,
        showRerun: true,
        open: true,
        shaderTranslation: state.probe.session?.hardware?.shader_translation || c.shader_translation || null,
      }
    )}
  `;
}

const SCOPES = [
  { id: "unixnu", zh: "UniXNU", en: "UniXNU" },
  { id: "desktop", zh: "桌面端", en: "Desktop" },
  { id: "all", zh: "总榜", en: "All" },
];

function scopeLabel(scopeId) {
  const s = SCOPES.find((x) => x.id === scopeId) || SCOPES[0];
  return state.lang === "zh" ? s.zh : s.en;
}

function renderAaChartContent() {
  const data = state.boardData;
  const tabMeta = MODES.find((m) => m.id === state.boardCategory) || MODES[0];
  const metricKey = tabMeta.id;
  const items = data?.items || [];
  const top = items[0] || null;
  const topScore = top?.scores?.[metricKey] ?? null;
  const vals = items
    .map((it) => it.scores?.[metricKey])
    .filter((v) => typeof v === "number" && Number.isFinite(v))
    .sort((a, b) => a - b);
  const median = vals.length
    ? (vals.length % 2 ? vals[(vals.length - 1) >> 1] : Math.round((vals[vals.length / 2 - 1] + vals[vals.length / 2]) / 2))
    : null;
  const maxVal = (data?.max_scores && data.max_scores[metricKey]) || topScore || 1;
  const chartHtml = items.length
    ? renderIndexBarChart(items, metricKey, maxVal, state.lang)
    : `<div class="aa-chart-empty">${state.lang === "zh" ? "暂无数据" : "No runs yet"}</div>`;
  const kpiLine = items.length
    ? `${state.lang === "zh" ? "最高" : "Top"} <strong class="num">${fmtNum(topScore)}</strong><span class="meta-sep">·</span>${state.lang === "zh" ? "中位" : "Median"} <strong class="num">${fmtNum(median)}</strong><span class="meta-sep">·</span><span class="num">${data?.total || 0}</span> ${state.lang === "zh" ? "条" : "runs"}`
    : `<span class="num">0</span> ${state.lang === "zh" ? "条记录" : "runs"}`;

  return { kpiLine, chartHtml };
}

function updateAaChart() {
  const kpiEl = appEl.querySelector("#aa-chart-kpis");
  const titleEl = appEl.querySelector("#aa-chart-title-text");
  const bodyEl = appEl.querySelector("#aa-chart-slot");
  if (!bodyEl) return;
  const { kpiLine, chartHtml } = renderAaChartContent();
  if (titleEl) titleEl.textContent = scopeLabel(state.boardScope);
  if (kpiEl) kpiEl.innerHTML = kpiLine;
  bodyEl.innerHTML = chartHtml;
  bodyEl.querySelectorAll("[data-open-modal]").forEach((btn) => {
    btn.addEventListener("click", () => openRunModal(btn.dataset.openModal));
  });
}

function renderSnapshotCard() {
  const data = state.boardData;
  const tabMeta = MODES.find((m) => m.id === state.boardCategory) || MODES[0];
  const metricKey = tabMeta.id;
  const items = data?.items || [];
  const top = items[0] || null;
  const topScore = top?.scores?.[metricKey] ?? null;
  const totalCount = data?.total ?? 0;
  const verifiedCount = data?.verified_total ?? 0;
  const vals = items
    .map((it) => it.scores?.[metricKey])
    .filter((v) => typeof v === "number" && Number.isFinite(v))
    .sort((a, b) => a - b);
  const median = vals.length
    ? (vals.length % 2 ? vals[(vals.length - 1) >> 1] : Math.round((vals[vals.length / 2 - 1] + vals[vals.length / 2]) / 2))
    : null;
  const top5 = items.slice(0, 5);
  const maxVal = Math.max(1, (data?.max_scores && data.max_scores[metricKey]) || topScore || 1);

  return `
    <aside class="snapshot-card" id="snapshot-card" aria-label="Leaderboard snapshot">
      <div class="snapshot-head">
        <span class="snapshot-title">${escapeHtml(scopeLabel(state.boardScope))}</span>
        <span class="snapshot-tag">${escapeHtml(L(tabMeta.key))}</span>
      </div>
      <div class="snapshot-kpis">
        <div class="kpi-tile">
          <div class="kpi-label">${state.lang === "zh" ? "最高分" : "Top score"}</div>
          <div class="kpi-val num">${topScore !== null ? fmtNum(topScore) : "—"}</div>
          <div class="kpi-sub">${top ? escapeHtml(top.soc?.id || localizedDevice(top.device)) : (state.lang === "zh" ? "暂无" : "None")}</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label">${state.lang === "zh" ? "已收录" : "Entries"}</div>
          <div class="kpi-val num">${fmtNum(totalCount)}</div>
          <div class="kpi-sub">${state.lang === "zh" ? `核验 ${verifiedCount}` : `${verifiedCount} verified`}</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label">${state.lang === "zh" ? "中位数" : "Median"}</div>
          <div class="kpi-val num">${median !== null ? fmtNum(median) : "—"}</div>
          <div class="kpi-sub">${escapeHtml(data?.current_version || BENCH_VERSION)}</div>
        </div>
      </div>
      ${
        top5.length
          ? `<div class="snapshot-bars">
               ${top5
                 .map((it) => {
                   const sc = it.scores?.[metricKey] || 0;
                   const pct = Math.max(6, Math.min(100, Math.round((sc / maxVal) * 100)));
                   const name = it.author?.board_repo
                     ? it.author.board_repo.split("/").pop()
                     : (it.soc?.id && it.soc.id !== "UNKNOWN" ? it.soc.id : localizedDevice(it.device));
                   return `
                     <div class="mini-bar-row" data-open-modal="${escapeHtml(it.id)}" title="${escapeHtml(localizedDevice(it.device))}">
                       <span class="mini-bar-name">${escapeHtml(name)}</span>
                       <div class="mini-bar-track"><div class="mini-bar-fill" style="width:${pct}%"></div></div>
                       <span class="mini-bar-score num">${fmtNum(sc)}</span>
                     </div>`;
                 })
                 .join("")}
             </div>`
          : `<div class="snapshot-empty">${state.lang === "zh" ? "暂无榜单数据" : "No runs in this board yet"}</div>`
      }
    </aside>
  `;
}

function renderDetectDrawers() {
  if (!state.detected) return "";
  const { os, resolution } = state.detected;
  const isTerminalVerified = state.probe.status === "verified";
  const safariMaskTip = !isTerminalVerified && resolution.soc_id === "UNKNOWN" && resolution.method === "Safari Masked GPU"
    ? `<div class="detect-tip" style="max-width:none;text-align:left">
         ${
           state.lang === "zh"
             ? `Safari 屏蔽了 GPU 型号（仅返回 <code>Apple GPU</code>），可通过终端核验读取真实 SoC。`
             : `Safari masks WebGL to <code>Apple GPU</code>. Verify via terminal to read the real SoC.`
         }
       </div>`
    : "";
  const ioregCmd = `ioreg -rd1 -c IOPlatformExpertDevice | grep -E '"(compatible|model)"'`;
  const hwDrawer = state.showHwDrawer ? renderHwDrawer(state.detected) : "";
  const ovDrawer = state.showOverride && !isTerminalVerified
    ? `
      <div class="override-panel" style="max-width:none">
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
            <option value="HarmonyOS" ${state.overrides.os_family === "HarmonyOS" ? "selected" : ""}>${state.lang === "zh" ? "鸿蒙" : "HarmonyOS"}</option>
            <option value="Windows" ${state.overrides.os_family === "Windows" ? "selected" : ""}>Windows</option>
            <option value="Linux" ${state.overrides.os_family === "Linux" ? "selected" : ""}>Linux</option>
          </select>
        </div>
        <button type="button" class="btn btn-primary" id="btn-apply-override">${L("saveDevice")}</button>
        <div class="override-ioreg">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;flex-wrap:wrap">
            <label class="field-label" style="margin:0">${state.lang === "zh" ? "IODeviceTree 输出" : "IODeviceTree Output"}</label>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-copy-ioreg">${state.lang === "zh" ? "复制" : "Copy"}</button>
          </div>
          <code class="ioreg-cmd">${escapeHtml(ioregCmd)}</code>
          <textarea id="ov-ioreg" class="input mono" rows="2" style="width:100%;height:auto;padding:8px 10px;margin-top:6px;font-size:11.5px;resize:vertical" placeholder='e.g. "compatible" = <"Mac17,11","lenovo,baldur","qcom,sm8850">'>${escapeHtml(state.overrides.ioreg_text || "")}</textarea>
        </div>
      </div>
    `
    : "";
  return `${safariMaskTip}${hwDrawer}${ovDrawer}`;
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
    ? `<span class="badge badge-verified">${state.lang === "zh" ? "已核验" : "Verified"}</span>`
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
             ? `Safari 屏蔽了 GPU 型号（仅返回 <code>Apple GPU</code>），可通过终端核验读取真实 SoC。`
             : `Safari masks WebGL to <code>Apple GPU</code>. Verify via terminal to read the real SoC.`
         }
       </div>`
    : "";

  const ioregCmd = `ioreg -rd1 -c IOPlatformExpertDevice | grep -E '"(compatible|model)"'`;

  const shortSoc = resolution.soc_id !== "UNKNOWN" ? resolution.soc_id : "";
  const shortOs = os.family ? `${os.family}${os.version ? ` ${os.version}` : ""}` : "";
  const summaryParts = [
    shortSoc,
    shortOs,
    `${hardware.cpu_cores}T · ${(hardware.ram_mb / 1024).toFixed(0)}G`,
    `${disp.refreshHz || 60}Hz`,
  ].filter(Boolean);

  return `
    <div class="detect-bar">
      <div class="detect-info">
        <span class="pulse-dot"></span>
        ${isTerminalVerified ? `<span class="badge badge-verified">${state.lang === "zh" ? "已核验" : "Verified"}</span>` : ""}
        <span class="detect-summary">${escapeHtml(summaryParts.join(" · "))}</span>
      </div>
      <div class="detect-actions">
        <button type="button" class="btn btn-ghost btn-sm metal-trigger-btn ${state.metalMatrix ? (state.metalMatrix.failed > 0 ? "is-fail" : "is-ok") : ""}" id="btn-metal-probe">
          ${
            state.metalProbing
              ? (state.lang === "zh" ? "Metal 检测中…" : "Probing…")
              : state.metalMatrix
                ? `<span class="metal-dot"></span>Metal ${state.metalMatrix.passed}/${state.metalMatrix.total}`
                : (state.lang === "zh" ? "Metal 体检" : "Metal Check")
          }
        </button>
        <button type="button" class="btn btn-ghost btn-sm" id="btn-toggle-hw">${L("hwDetailBtn")} ${state.showHwDrawer ? "▲" : "▼"}</button>
        ${isTerminalVerified ? "" : `<button type="button" class="btn btn-ghost btn-sm" id="btn-toggle-override">${L("editDevice")}</button>`}
      </div>
    </div>
  `;
}

function renderWaveStripHtml(waves, stabilityPct, balancePct) {
  if (!waves || !waves.length) return "";
  const peak = Math.max(0.1, ...waves);
  return `
    <div class="wave-strip">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
        <span class="field-label" style="margin:0">${state.lang === "zh" ? "稳态曲线（5 波）" : "Stability Curve (5 Waves)"}</span>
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
              <span id="live-stage-kicker" class="run-step-kicker">${state.lang === "zh" ? "运行中" : "Running"}</span>
              <span id="live-step-title" class="run-step-title">${state.lang === "zh" ? "正在初始化…" : "Initializing…"}</span>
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
            <div style="color:var(--text-muted);font-size:12px;padding:12px 2px">${state.lang === "zh" ? "等待结果…" : "Waiting…"}</div>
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
          <span class="result-hero-label">${L(primaryMode.key)} · ${escapeHtml(BENCH_VERSION)} · ${subEntries.length} ${state.lang === "zh" ? "项" : "tests"}${adapt ? ` · ${state.lang === "zh" ? "适配" : "Adapt"} ${adapt.score}%` : ""}</span>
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

        ${renderMetalMatrixHtml(
          state.metalMatrix || state.detected?.capabilities?.metalMatrix || null,
          state.probe.session?.hardware?.metal_info || state.detected?.capabilities?.metal_info || null,
          state.detected?.capabilities?.nativeMetalFeatures || null,
          {
            lang: state.lang,
            showRerun: false,
            open: Boolean(state.metalMatrix?.failed > 0),
            shaderTranslation: state.probe.session?.hardware?.shader_translation || state.detected?.capabilities?.shader_translation || null,
          }
        )}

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
              ? `<span class="badge badge-verified">${state.lang === "zh" ? "已核验" : "Verified"}</span>`
              : `<span class="badge badge-warn">${state.lang === "zh" ? "未核验" : "Unverified"}</span>`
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
    ${renderDeviceAuthBanner()}
    <h1 class="studio-title">${L("title")}</h1>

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
                  : `<span class="badge badge-muted">${state.lang === "zh" ? "无关联仓库" : "No repo linked"}</span>`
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
                <svg viewBox="0 0 20 20" width="17" height="17" fill="currentColor">
                  <path d="M5.5 3.8a1 1 0 0 1 1.52-.85l9.5 6.2a1 1 0 0 1 0 1.7l-9.5 6.2A1 1 0 0 1 5.5 16.2V3.8Z" />
                </svg>
                <span>${L("startBtn")}</span>
              </button>
              <span class="start-hint">${escapeHtml(TEXT[state.lang].hintByMode[state.selectedMode] || "")}</span>
            `
            : `
              <button type="button" class="start-btn" id="btn-start-probe-cta">
                <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M4 6l4 4-4 4M10 14h6" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
                <span>${
                  state.probe.status === "listening"
                    ? (state.lang === "zh" ? "等待回传…" : "Waiting…")
                    : (state.lang === "zh" ? "核验硬件" : "Verify hardware")
                }</span>
              </button>
              <span class="start-hint">${escapeHtml(TEXT[state.lang].hintByMode[state.selectedMode] || "")}</span>
              <button type="button" class="unverified-link" id="btn-start-unverified">
                ${
                  state.lang === "zh"
                    ? "跳过核验，直接测试"
                    : "Skip verification"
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
            <span class="badge badge-verified">${state.lang === "zh" ? "已核验" : "Verified"}</span>
            ${platformBadgeHtml(res, osI, hwI, state.lang)}
            <strong class="mono" style="font-size:13px">${escapeHtml(res.soc_id || "UNKNOWN")}</strong>
            <span style="font-size:12.5px;color:var(--text-secondary)">${escapeHtml(state.lang === "zh" ? res.device_name_zh || res.device_name : res.device_name || "")}</span>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-reverify-probe">${state.lang === "zh" ? "重验" : "Re-verify"}</button>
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
            <strong style="font-size:13px">${state.lang === "zh" ? "等待终端回传" : "Waiting for probe"}</strong>
            <div class="os-pills" style="margin-left:4px">
              <button type="button" class="os-pill ${!usePs1 ? "active" : ""}" data-probe-shell="sh" style="height:24px;padding:0 9px;font-size:11px">Shell</button>
              <button type="button" class="os-pill ${usePs1 ? "active" : ""}" data-probe-shell="ps1" style="height:24px;padding:0 9px;font-size:11px">PowerShell</button>
            </div>
          </div>
          <div style="display:flex;gap:6px">
            <button type="button" class="btn btn-primary btn-sm" id="btn-copy-probe-cmd">${state.lang === "zh" ? "复制" : "Copy"}</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-cancel-probe">${state.lang === "zh" ? "取消" : "Cancel"}</button>
          </div>
        </div>
        <code class="ioreg-cmd" style="margin-top:8px;user-select:all">${escapeHtml(cmd)}</code>
        <div style="margin-top:6px;font-size:11.5px;color:var(--text-muted)">
          ${
            usePs1
              ? (state.lang === "zh"
                  ? "在 Windows PowerShell 中运行，完成后自动解锁。"
                  : "Run in Windows PowerShell to verify.")
              : (state.lang === "zh"
                  ? "在 macOS / Linux / Termux 终端中运行，完成后自动解锁。"
                  : "Run in macOS, Linux, or Termux to verify.")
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

function renderRowPlatformChip(soc, os, device) {
  const pt = (soc && soc.platform_type) || "";
  const arch = String((device && device.arch) || "").toLowerCase();
  const isArm = arch.includes("arm") || arch.includes("aarch");
  const isX64 = arch.includes("x86") || arch.includes("amd64") || arch === "x64";
  if (pt === "unixnu" || soc?.is_unixnu) return `<span class="meta-chip is-unixnu">UniXNU</span>`;
  if (pt === "hackintosh") return `<span class="meta-chip is-hack">${state.lang === "zh" ? "黑苹果" : "Hackintosh"}</span>`;
  if (pt === "woa" || (os?.family === "Windows" && isArm)) return `<span class="meta-chip is-woa mono">WoA</span>`;
  if (pt === "apple_stock") return `<span class="meta-chip is-neutral">Apple</span>`;
  if (pt === "windows_x64" || isX64) return `<span class="meta-chip is-neutral mono">x64</span>`;
  if (isArm && os?.family === "Linux") return `<span class="meta-chip is-neutral mono">ARM64</span>`;
  return "";
}

function renderRowMetaLine(item, currentVersion) {
  const parts = [];
  const platChip = renderRowPlatformChip(item.soc, item.os, item.device);
  if (platChip) parts.push(platChip);

  const kind = chipKindLabel(item.soc);
  const hwPrefix = kind === "GPU" ? "GPU " : "#";
  const socIdRaw = item.soc?.id || "UNKNOWN";
  const socNameRaw = (state.lang === "zh" ? item.soc?.name_zh : item.soc?.name) || item.soc?.name || "";
  const socLegit = socNameRaw.replace(/\s*[（(][^）)]*[）)]\s*$/, "").trim();
  const hasLegitSoc = Boolean(socLegit && socIdRaw !== "UNKNOWN" && socLegit.toUpperCase() !== socIdRaw.toUpperCase());
  const hwDisplay = hasLegitSoc
    ? `${escapeHtml(socLegit)} <span class="meta-hw-hash">(${escapeHtml(socIdRaw)})</span>`
    : `<span class="meta-hw-hash">${hwPrefix}</span>${escapeHtml(socIdRaw)}`;
  parts.push(`<span class="meta-hw" title="${escapeHtml(item.soc?.method || "")}">${hwDisplay}</span>`);

  const osFam = item.os?.family === "HarmonyOS" && state.lang === "zh" ? "鸿蒙" : (item.os?.family || "");
  const osVer = item.os?.version ? ` ${item.os.version}` : "";
  const pageTag = ["macOS", "iPadOS", "iOS"].includes(item.os?.family) ? ` · ${item.os.page_size_bytes === 16384 ? "16K" : "4K"}` : "";
  if (osFam) parts.push(`<span>${escapeHtml(osFam + osVer + pageTag)}</span>`);

  const gpuCount = Number(item.device?.gpu_count || 1);
  const vramGb = Number(item.device?.vram_gb || 0);
  if (gpuCount > 1) {
    parts.push(`<span class="meta-chip is-neutral mono">${gpuCount}× GPU${vramGb > 0 ? ` · ${vramGb}G` : ""}</span>`);
  } else if (vramGb >= 24) {
    parts.push(`<span class="mono">${vramGb}G VRAM</span>`);
  }

  const gb = item.device?.gpu_backend || "None";
  if (gb && gb !== "None") {
    const dotCls = ["NativeMetal", "CUDA", "MultiGPU-CUDA"].includes(gb)
      ? "is-ok"
      : gb === "VulkanCompat"
        ? "is-warn"
        : gb === "Software"
          ? "is-danger"
          : "";
    parts.push(`<span class="meta-dot-item"><span class="meta-dot ${dotCls}"></span><span>${escapeHtml(gb)}</span></span>`);
  } else {
    parts.push(`<span class="meta-dot-item"><span class="meta-dot is-danger"></span><span>No GPU</span></span>`);
  }

  if (item.adaptation) {
    if (item.scores?.has_gpu === false || item.adaptation.checks?.metal === "missing") {
      parts.push(`<span class="meta-adapt is-danger">${state.lang === "zh" ? "无 Metal" : "No Metal"} · ${item.adaptation.score}%</span>`);
    } else if (item.adaptation.score < 92) {
      parts.push(`<span class="meta-adapt is-warn">${item.adaptation.score}%</span>`);
    } else {
      parts.push(`<span class="meta-adapt">${item.adaptation.score}%</span>`);
    }
  }

  const bv = item.bench_version || (item.client_version ? `v${String(item.client_version).replace(/^(?:web-|native-|cli-|v)/i, "")}` : "v1.0");
  const isLegacy = bv !== currentVersion;
  parts.push(`<span class="meta-ver ${isLegacy ? "is-old" : ""}" title="${escapeHtml(item.client_version || bv)}">[${escapeHtml(bv)}]</span>`);

  return parts.join(`<span class="meta-sep">·</span>`);
}

function renderLeaderboardRows() {
  const data = state.boardData;
  if (!data) return `<div class="empty-state">Loading…</div>`;
  const items = data.items || [];
  if (!items.length) {
    const hints = [];
    if (state.boardVerifiedOnly && (data.unverified_total || 0) > 0) {
      hints.push(`<button type="button" class="btn btn-sm" id="btn-show-unverified-board">${
        state.lang === "zh"
          ? `查看 ${data.unverified_total} 条未核验`
          : `Show ${data.unverified_total} unverified`
      }</button>`);
    }
    if (state.boardScope !== "all" && (data.scope_totals?.all || 0) > 0) {
      hints.push(`<button type="button" class="btn btn-sm" id="btn-show-all-scope">${
        state.lang === "zh"
          ? `查看总榜 (${data.scope_totals.all})`
          : `View all (${data.scope_totals.all})`
      }</button>`);
    }
    const extraHint = hints.length
      ? `<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;justify-content:center">${hints.join("")}</div>`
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
                  <div class="device-head">
                    ${
                      item.verified_hw
                        ? `<span class="verify-mark is-ok" title="${escapeHtml(state.lang === "zh" ? "已核验" : "Verified")}"><svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 8.4l3 3 6.6-6.8"/></svg></span>`
                        : `<span class="verify-mark is-unverified" title="${escapeHtml(state.lang === "zh" ? "未核验" : "Unverified")}">○</span>`
                    }
                    ${
                      item.author?.board_repo
                        ? `<a href="${escapeHtml(item.author.board_repo_url || `https://github.com/${item.author.board_repo}`)}" target="_blank" rel="noopener" class="repo-inline" onclick="event.stopPropagation()" title="${escapeHtml(item.author.board_repo)}">${escapeHtml(item.author.board_repo.split("/").pop())} <span style="color:var(--text-muted)">/</span> ${escapeHtml(item.author.adapted_board || item.device.board)}</a>`
                        : `<span class="device-title">${escapeHtml(localizedDevice(item.device))}</span>`
                    }
                    ${
                      item.author?.login
                        ? `<a href="${escapeHtml(item.author.profile_url || `https://github.com/${item.author.login}`)}" target="_blank" rel="noopener" class="author-inline" onclick="event.stopPropagation()">${item.author.avatar_url ? `<img src="${escapeHtml(item.author.avatar_url)}" alt="" />` : ""}<span>@${escapeHtml(item.author.login)}</span></a>`
                        : ""
                    }
                  </div>
                  <div class="device-meta">
                    ${renderRowMetaLine(item, data.current_version || BENCH_VERSION)}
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

function renderDeviceAuthBanner() {
  if (!state.pendingDeviceCode) return "";
  return `
    <div class="probe-card probe-listening" style="margin-bottom:14px">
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
  `;
}

function render() {
  const footerEl = document.getElementById("footer-copy");
  if (footerEl) footerEl.textContent = L("footer");
  const langBtn = document.getElementById("lang-toggle");
  if (langBtn) langBtn.textContent = state.lang === "zh" ? "EN" : "中文";
  renderAuthSlot();

  const isExpanded = state.phase !== "idle";
  const scopeCounts = state.boardData?.scope_totals || null;
  const { kpiLine, chartHtml } = renderAaChartContent();

  appEl.innerHTML = `
    <section class="studio-card">
      ${
        isExpanded
          ? `<div class="hero-grid is-expanded"><div class="hero-left"><div class="studio-center">${renderStudioBody()}</div></div></div>`
          : `
            ${renderDeviceAuthBanner()}
            <div class="hero-slim">
              <div class="hero-slim-left">
                <h1 class="studio-title">${L("title")}</h1>
                ${renderDetectBar()}
              </div>
              <div class="hero-slim-right">
                <div class="mode-selector" role="radiogroup" aria-label="Benchmark Mode">
                  ${MODES.map(
                    (m) => `
                      <button type="button" class="mode-btn ${state.selectedMode === m.id ? "active" : ""}" data-select-mode="${m.id}" style="--mode-accent:${m.accent}">
                        <span class="mode-dot"></span>
                        <span>${L(m.key)}</span>
                      </button>`
                  ).join("")}
                </div>
                ${
                  state.auth.authenticated
                    ? state.probe.status === "verified"
                      ? `<button type="button" class="start-btn" id="btn-start-bench">
                           <svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor"><path d="M5.5 3.8a1 1 0 0 1 1.52-.85l9.5 6.2a1 1 0 0 1 0 1.7l-9.5 6.2A1 1 0 0 1 5.5 16.2V3.8Z"/></svg>
                           <span>${L("startBtn")}</span>
                         </button>`
                      : `<button type="button" class="start-btn" id="btn-start-probe-cta">
                           <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 6l4 4-4 4M10 14h6" stroke-linecap="round" stroke-linejoin="round"/></svg>
                           <span>${state.probe.status === "listening" ? (state.lang === "zh" ? "等待回传…" : "Waiting…") : (state.lang === "zh" ? "核验硬件" : "Verify")}</span>
                         </button>`
                    : `<button type="button" class="start-btn github-gate" id="btn-gh-login-start">
                         <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.1.78-.25.78-.55v-1.95c-3.2.7-3.87-1.54-3.87-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.23-1.28-5.23-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.17 1.18a10.97 10.97 0 0 1 5.77 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.58.24 2.75.12 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.66.79.55A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/></svg>
                         <span>${L("ghLoginStart")}</span>
                       </button>`
                }
              </div>
            </div>
            ${
              state.auth.authenticated
                ? (state.probe.status !== "verified"
                    ? `<div class="hero-slim-hint">
                         <span class="start-hint">${escapeHtml(TEXT[state.lang].hintByMode[state.selectedMode] || "")}</span>
                         <button type="button" class="unverified-link" id="btn-start-unverified">${state.lang === "zh" ? "跳过核验，直接测试" : "Skip verification"}</button>
                       </div>
                       ${renderProbePanel()}`
                    : `<div class="hero-slim-hint"><span class="start-hint">${escapeHtml(TEXT[state.lang].hintByMode[state.selectedMode] || "")}</span></div>${renderProbePanel()}`)
                : (!state.auth.oauth_configured
                    ? `<div class="oauth-notice" style="max-width:none;text-align:left">
                         ${escapeHtml(L("ghNotConfigured"))} · Callback: <code>${escapeHtml(state.auth.callback_url || `${window.location.origin}/auth/github/callback`)}</code>
                       </div>`
                    : "")
            }
          `
      }
      ${renderDetectDrawers()}
    </section>

    <section class="aa-chart-card" aria-label="Benchmark index chart">
      <div class="aa-chart-head">
        <div class="aa-chart-heading">
          <h2 class="aa-chart-title"><span class="aa-square" aria-hidden="true"></span><span id="aa-chart-title-text">${escapeHtml(scopeLabel(state.boardScope))}</span></h2>
          <span class="aa-chart-kpis" id="aa-chart-kpis">${kpiLine}</span>
        </div>
        <div class="scope-tabs" id="board-scope-tabs" role="tablist" aria-label="Leaderboard scope">
          ${SCOPES.map(
            (s) => `
              <button type="button" role="tab" aria-selected="${state.boardScope === s.id}" class="scope-tab ${state.boardScope === s.id ? "active" : ""}" data-board-scope="${s.id}">
                <span>${state.lang === "zh" ? s.zh : s.en}</span>
                ${scopeCounts ? `<span class="scope-count num" data-scope-count="${s.id}">${scopeCounts[s.id] ?? 0}</span>` : `<span class="scope-count num" data-scope-count="${s.id}"></span>`}
              </button>`
          ).join("")}
        </div>
      </div>

      <div class="aa-chart-sub">
        <div class="metric-tabs" id="board-tabs" role="tablist" aria-label="Sort metric">
          ${MODES.map(
            (m) => `
              <button type="button" role="tab" aria-selected="${state.boardCategory === m.id}" class="metric-tab ${state.boardCategory === m.id ? "active" : ""}" data-board-cat="${m.id}">
                ${L(m.key)}
              </button>`
          ).join("")}
        </div>
      </div>

      <div id="aa-chart-slot">${chartHtml}</div>
    </section>

    <section class="card">
      <div class="board-head" style="padding:12px 18px">
        <div class="board-head-top">
          <div class="os-pills">
            <button type="button" class="os-pill ${state.boardVerifiedOnly ? "active" : ""}" data-board-verified="1">
              ${state.lang === "zh" ? "已核验" : "Verified"}${state.boardData ? ` (${state.boardData.verified_total || 0})` : ""}
            </button>
            <button type="button" class="os-pill ${!state.boardVerifiedOnly ? "active" : ""}" data-board-verified="0">
              ${state.lang === "zh" ? "全部" : "All"}${state.boardData ? ` (${(state.boardData.verified_total || 0) + (state.boardData.unverified_total || 0)})` : ""}
            </button>
          </div>
          <div class="board-right-filters">
            <input type="search" id="board-search" class="input board-search" placeholder="${escapeHtml(L("searchPlaceholder"))}" value="${escapeHtml(state.boardQuery)}" />
            <select id="board-os" class="select" style="height:32px;font-size:12px" aria-label="Operating system">
              ${["all", "macOS", "iPadOS", "iOS", "Android", "HarmonyOS", "Windows", "Linux"]
                .map(
                  (os) =>
                    `<option value="${os}" ${state.boardOs === os ? "selected" : ""}>${os === "all" ? (state.lang === "zh" ? "全部系统" : "All OS") : (os === "HarmonyOS" && state.lang === "zh" ? "鸿蒙" : os)}</option>`
                )
                .join("")}
            </select>
            <select id="board-version" class="select mono" style="height:32px;font-size:12px" aria-label="Benchmark version">
              <option value="all" ${state.boardVersion === "all" ? "selected" : ""}>${state.lang === "zh" ? "全部版本" : "All Versions"}</option>
              ${(state.boardData?.available_versions || [BENCH_VERSION])
                .map(
                  (v) =>
                    `<option value="${escapeHtml(v)}" ${state.boardVersion === v ? "selected" : ""}>${escapeHtml(v)}${v === (state.boardData?.current_version || BENCH_VERSION) ? (state.lang === "zh" ? " (最新)" : " (Latest)") : ""}</option>`
                )
                .join("")}
            </select>
          </div>
        </div>
      </div>

      <div class="table-wrap" id="board-table-wrap">
        ${renderLeaderboardRows()}
      </div>
    </section>
  `;

  bindEvents();
  syncAllSegThumbs(false);
}

let leaderboardReqSeq = 0;

function syncSegThumb(groupEl, animate = true) {
  if (!groupEl) return;
  const active = groupEl.querySelector(".active");
  let thumb = groupEl.querySelector(":scope > .seg-thumb");
  if (!active) {
    if (thumb) thumb.style.opacity = "0";
    return;
  }
  if (!thumb) {
    thumb = document.createElement("span");
    thumb.className = "seg-thumb";
    thumb.setAttribute("aria-hidden", "true");
    groupEl.prepend(thumb);
    groupEl.classList.add("has-thumb");
  }
  if (!animate) thumb.classList.remove("is-ready");
  const x = active.offsetLeft;
  const y = active.offsetTop;
  const w = active.offsetWidth;
  const h = active.offsetHeight;
  thumb.style.width = `${w}px`;
  thumb.style.height = `${h}px`;
  thumb.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  thumb.style.opacity = "1";
  if (!animate) {
    void thumb.offsetWidth;
    thumb.classList.add("is-ready");
  } else {
    thumb.classList.add("is-ready");
  }
  if (groupEl.scrollWidth > groupEl.clientWidth + 2) {
    const targetLeft = active.offsetLeft - (groupEl.clientWidth - active.offsetWidth) / 2;
    groupEl.scrollTo({ left: Math.max(0, targetLeft), behavior: animate ? "smooth" : "auto" });
  }
}

function syncAllSegThumbs(animate = false) {
  appEl.querySelectorAll(".mode-selector, .scope-tabs, .os-pills").forEach((g) => syncSegThumb(g, animate));
}

function updateSnapshotCard() {
  const cur = appEl.querySelector("#snapshot-card");
  if (!cur) return;
  const tmp = document.createElement("div");
  tmp.innerHTML = renderSnapshotCard().trim();
  const next = tmp.firstElementChild;
  if (!next) return;
  cur.replaceWith(next);
  next.querySelectorAll("[data-open-modal]").forEach((row) => {
    row.addEventListener("click", () => openRunModal(row.dataset.openModal));
  });
}

function setBoardScopeUI(scopeId) {
  state.boardScope = scopeId;
  const group = appEl.querySelector("#board-scope-tabs");
  group?.querySelectorAll("[data-board-scope]").forEach((b) => {
    const active = b.dataset.boardScope === scopeId;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", String(active));
  });
  syncSegThumb(group, true);
}

function bindBoardRows() {
  const wrap = appEl.querySelector("#board-table-wrap");
  if (!wrap) return;
  wrap.querySelectorAll("[data-open-modal]").forEach((row) => {
    row.addEventListener("click", () => openRunModal(row.dataset.openModal));
  });
  appEl.querySelectorAll("#aa-chart-slot [data-open-modal]").forEach((row) => {
    row.addEventListener("click", () => openRunModal(row.dataset.openModal));
  });
  wrap.querySelector("#btn-show-unverified-board")?.addEventListener("click", () => {
    state.boardVerifiedOnly = false;
    const grp = appEl.querySelector("[data-board-verified]")?.closest(".os-pills");
    grp?.querySelectorAll("[data-board-verified]").forEach((b) => {
      b.classList.toggle("active", b.dataset.boardVerified === "0");
    });
    syncSegThumb(grp, true);
    refreshLeaderboard();
  });
  wrap.querySelector("#btn-show-all-scope")?.addEventListener("click", () => {
    state.boardOs = "all";
    const osSel = appEl.querySelector("#board-os");
    if (osSel) osSel.value = "all";
    setBoardScopeUI("all");
    refreshLeaderboard();
  });
}

function updateBoardHeaderCounts() {
  const data = state.boardData;
  if (!data) return;
  const vBtn = appEl.querySelector('[data-board-verified="1"]');
  const aBtn = appEl.querySelector('[data-board-verified="0"]');
  const vLabel = `${state.lang === "zh" ? "已核验" : "Verified"} (${data.verified_total || 0})`;
  const aLabel = `${state.lang === "zh" ? "全部" : "All"} (${(data.verified_total || 0) + (data.unverified_total || 0)})`;
  if (vBtn) vBtn.textContent = vLabel;
  if (aBtn) aBtn.textContent = aLabel;
  const grp = vBtn?.closest(".os-pills");
  if (grp) syncSegThumb(grp, false);
  const st = data.scope_totals || {};
  appEl.querySelectorAll("[data-scope-count]").forEach((el) => {
    const key = el.dataset.scopeCount;
    if (st[key] !== undefined) el.textContent = String(st[key]);
  });
  const scopeGrp = appEl.querySelector("#board-scope-tabs");
  if (scopeGrp) syncSegThumb(scopeGrp, false);
}

window.addEventListener("resize", () => syncAllSegThumbs(false));

function bindEvents() {
  appEl.querySelector("#btn-toggle-hw")?.addEventListener("click", () => {
    state.showHwDrawer = !state.showHwDrawer;
    if (state.showHwDrawer) state.showOverride = false;
    render();
    if (state.showHwDrawer && !state.metalMatrix && !state.metalProbing) {
      refreshMetalProbe(false);
    }
  });

  appEl.querySelector("#btn-metal-probe")?.addEventListener("click", async () => {
    state.showHwDrawer = true;
    state.showOverride = false;
    render();
    await refreshMetalProbe(true);
  });

  appEl.querySelector("#btn-rerun-metal-probe")?.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    await refreshMetalProbe(true);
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
      showToast(state.lang === "zh" ? "已复制" : "Copied");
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
      if (state.selectedMode === btn.dataset.selectMode) return;
      state.selectedMode = btn.dataset.selectMode;
      const group = btn.closest(".mode-selector");
      group?.querySelectorAll("[data-select-mode]").forEach((b) => b.classList.toggle("active", b === btn));
      syncSegThumb(group, true);
      const hintEl = appEl.querySelector(".start-hint");
      if (hintEl && state.auth.authenticated) {
        hintEl.textContent = TEXT[state.lang].hintByMode[state.selectedMode] || "";
      }
    });
  });

  appEl.querySelector("#btn-start-bench")?.addEventListener("click", startBenchmark);
  appEl.querySelector("#btn-start-probe-cta")?.addEventListener("click", startProbeSession);
  appEl.querySelector("#btn-reverify-probe")?.addEventListener("click", startProbeSession);
  appEl.querySelector("#btn-start-unverified")?.addEventListener("click", startBenchmark);
  appEl.querySelector("#btn-cancel-probe")?.addEventListener("click", cancelProbeSession);
  appEl.querySelectorAll("[data-probe-shell]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.probe.shellMode === btn.dataset.probeShell) return;
      state.probe.shellMode = btn.dataset.probeShell;
      const group = btn.closest(".os-pills");
      group?.querySelectorAll("[data-probe-shell]").forEach((b) => b.classList.toggle("active", b === btn));
      syncSegThumb(group, true);
      const { usePs1, cmd } = getActiveProbeCommand();
      const cmdEl = appEl.querySelector(".probe-listening .ioreg-cmd");
      if (cmdEl) cmdEl.textContent = cmd;
      const tipEl = appEl.querySelector(".probe-listening > div:last-child");
      if (tipEl) {
        tipEl.textContent = usePs1
          ? (state.lang === "zh" ? "在 Windows PowerShell 中运行，完成后自动解锁。" : "Run in Windows PowerShell to verify.")
          : (state.lang === "zh" ? "在 macOS / Linux / Termux 终端中运行，完成后自动解锁。" : "Run in macOS, Linux, or Termux to verify.");
      }
    });
  });
  appEl.querySelector("#btn-copy-probe-cmd")?.addEventListener("click", async () => {
    const { cmd } = getActiveProbeCommand();
    if (!cmd) return;
    try {
      await navigator.clipboard.writeText(cmd);
      showToast(state.lang === "zh" ? "已复制指令" : "Copied");
    } catch {
      showToast(cmd);
    }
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

  appEl.querySelectorAll("[data-board-scope]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.boardScope === btn.dataset.boardScope) return;
      state.boardOs = "all";
      const osSel = appEl.querySelector("#board-os");
      if (osSel) osSel.value = "all";
      setBoardScopeUI(btn.dataset.boardScope);
      refreshLeaderboard();
    });
  });

  appEl.querySelectorAll("[data-board-cat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.boardCategory === btn.dataset.boardCat) return;
      state.boardCategory = btn.dataset.boardCat;
      const group = btn.closest("#board-tabs");
      group?.querySelectorAll("[data-board-cat]").forEach((b) => {
        const active = b === btn;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", String(active));
      });
      refreshLeaderboard();
    });
  });

  appEl.querySelectorAll("[data-board-verified]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.boardVerified === "1";
      if (state.boardVerifiedOnly === next) return;
      state.boardVerifiedOnly = next;
      const group = btn.closest(".os-pills");
      group?.querySelectorAll("[data-board-verified]").forEach((b) => b.classList.toggle("active", b === btn));
      syncSegThumb(group, true);
      refreshLeaderboard();
    });
  });

  appEl.querySelector("#board-os")?.addEventListener("change", (e) => {
    state.boardOs = e.target.value;
    refreshLeaderboard();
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

  bindBoardRows();
}

async function triggerDesktopCrabEaster(runObj = null, { force = false, afterExplode = null } = {}) {
  if (!force) {
    if (state.boardScope !== "unixnu") return false;
    if (!isDesktopNonUniXnu(state.detected, runObj)) return false;
  }
  await playCrabEasterEgg({
    lang: state.lang,
    onExplodeToDesktop: async () => {
      modalRoot.innerHTML = "";
      state.showHwDrawer = false;
      state.showOverride = false;
      state.boardOs = "all";
      const osSel = appEl.querySelector("#board-os");
      if (osSel) osSel.value = "all";
      setBoardScopeUI("desktop");
      await refreshLeaderboard(true);
      if (typeof afterExplode === "function") {
        await afterExplode();
      }
    },
  });
  showToast(state.lang === "zh" ? "已切换至桌面端排行榜" : "Switched to Desktop leaderboard");
  return true;
}

window.__triggerCrabEasterEgg = () => {
  unlockCrabAudio();
  return triggerDesktopCrabEaster(null, { force: true });
};

async function startBenchmark() {
  unlockCrabAudio();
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
    if (state.boardScope === "unixnu" && isDesktopNonUniXnu(state.detected)) {
      setTimeout(() => {
        triggerDesktopCrabEaster(null);
      }, 420);
    }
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
  unlockCrabAudio();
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
    if (!state.metalMatrix && !state.metalProbing) {
      try {
        state.metalMatrix = await runMetalFeatureProbe();
      } catch {}
    }
    const { os, hardware } = state.detected;
    const sc = state.lastResult;
    const hwWithDiag = {
      ...hardware,
      browser_cores: navigator.hardwareConcurrency || null,
      capabilities: {
        ...(hardware.capabilities || {}),
        ...(state.metalMatrix ? { metalMatrix: state.metalMatrix } : {}),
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
    const wasUnixnuScope = state.boardScope === "unixnu";
    const created = await api.submitRun(payload);
    state.activeTicket = null;
    state.lastProofHash = "";
    state.lastPublishedId = created.id;
    state.boardCategory = state.selectedMode;
    const pt = created.soc?.platform_type || "";
    const isDesktopRun = isDesktopNonUniXnu(state.detected, created);
    if (created.soc?.is_unixnu || pt === "unixnu") {
      state.boardScope = "unixnu";
    } else if (["hackintosh", "windows_x64", "woa", "linux"].includes(pt) || (pt === "apple_stock" && created.os?.family === "macOS")) {
      state.boardScope = "desktop";
    } else {
      state.boardScope = "all";
    }
    state.boardVerifiedOnly = Boolean(created.verified_hw);
    if (state.boardOs !== "all" && state.boardOs !== created.os.family) {
      state.boardOs = "all";
    }
    // Single-use hardware attestation token is consumed upon submit -> require fresh probe for next run
    if (created.verified_hw) {
      stopProbePolling();
      state.probe = { status: "idle", token: "", command: "", command_win: "", shellMode: "auto", expires_at: "", session: null };
    }
    if (wasUnixnuScope && isDesktopRun) {
      state.boardScope = "unixnu";
      await triggerDesktopCrabEaster(created, {
        afterExplode: () => {
          if (created.integrity_status === "flagged") {
            showToast(state.lang === "zh" ? "已记录，待审核" : "Submitted for review");
          }
        },
      });
      openRunModal(created.id);
      return;
    }
    if (created.integrity_status === "flagged") {
      showToast(state.lang === "zh" ? "已记录，待审核" : "Submitted for review");
    } else {
      showToast(L("published"));
    }
    await refreshLeaderboard(true);
    openRunModal(created.id);
  } catch (err) {
    showToast(err.message);
    if (btn) {
      btn.disabled = false;
      btn.textContent = L("publishBtn");
    }
  }
}

async function refreshLeaderboard(forceRender = false) {
  const reqId = ++leaderboardReqSeq;
  const data = await api.getLeaderboard({
    category: state.boardCategory,
    scope: state.boardScope,
    os_family: state.boardOs,
    verified_only: state.boardVerifiedOnly ? "true" : "false",
    version: state.boardVersion,
    q: state.boardQuery,
    limit: 60,
  });
  if (reqId !== leaderboardReqSeq) return;
  state.boardData = data;
  const wrap = appEl.querySelector("#board-table-wrap");
  if (forceRender || !wrap) {
    render();
    return;
  }
  wrap.innerHTML = renderLeaderboardRows();
  bindBoardRows();
  updateBoardHeaderCounts();
  updateAaChart();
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
            <div style="min-width:0">
              <div class="device-head" style="margin-bottom:4px">
                <h2 style="margin:0;font-size:18px;font-weight:700;letter-spacing:-0.01em">${escapeHtml(localizedDevice(run.device))}</h2>
                ${
                  run.verified_hw
                    ? `<span class="verify-mark is-ok" title="${escapeHtml(state.lang === "zh" ? "已核验" : "Verified")}"><svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 8.4l3 3 6.6-6.8"/></svg></span>`
                    : `<span class="verify-mark is-unverified" title="${escapeHtml(state.lang === "zh" ? "未核验" : "Unverified")}">○</span>`
                }
                ${
                  run.author?.board_repo
                    ? `<a href="${escapeHtml(run.author.board_repo_url || `https://github.com/${run.author.board_repo}`)}" target="_blank" rel="noopener" class="repo-inline">${escapeHtml(run.author.board_repo)} (${escapeHtml(run.author.adapted_board || run.device.board)})</a>`
                    : ""
                }
                ${
                  run.author?.login
                    ? `<a href="${escapeHtml(run.author.profile_url || `https://github.com/${run.author.login}`)}" target="_blank" rel="noopener" class="author-inline">
                         ${run.author.avatar_url ? `<img src="${escapeHtml(run.author.avatar_url)}" alt="" />` : ""}
                         <span>@${escapeHtml(run.author.login)}</span>
                       </a>`
                    : ""
                }
              </div>
              <div class="device-meta" style="margin-top:6px">
                ${renderRowMetaLine(run, state.boardData?.current_version || BENCH_VERSION)}
                ${run.soc?.method ? `<span class="meta-sep">·</span><span class="mono" style="font-size:11px;color:var(--text-muted)">${escapeHtml(run.soc.method)}</span>` : ""}
              </div>
            </div>
            <button type="button" class="modal-close" id="modal-close-btn" aria-label="Close">×</button>
          </div>

          <div class="result-mini-grid" style="margin-bottom:16px">
            ${
              run.mode === "extreme" || (!run.scores.overall && run.scores.extreme)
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

          ${
            caps.metalMatrix || caps.metal_info || caps.nativeMetalFeatures || caps.shader_translation
              ? `<div style="margin-bottom:16px">${renderMetalMatrixHtml(caps.metalMatrix || null, caps.metal_info || null, caps.nativeMetalFeatures || null, { lang: state.lang, showRerun: false, open: true, shaderTranslation: caps.shader_translation || null })}</div>`
              : ""
          }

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

const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");

function sunIconSvg() {
  return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32l1.41-1.41"/></svg>`;
}

function moonIconSvg() {
  return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z"/></svg>`;
}

function applyTheme() {
  let saved = null;
  try { saved = localStorage.getItem("unixnu_bench_theme"); } catch {}
  const dark = (saved || (systemTheme.matches ? "dark" : "light")) === "dark";
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const btn = document.getElementById("theme-toggle");
  if (!btn) return;
  btn.innerHTML = dark ? sunIconSvg() : moonIconSvg();
  const label = state.lang === "zh"
    ? (dark ? "切换到浅色" : "切换到深色")
    : (dark ? "Switch to light theme" : "Switch to dark theme");
  btn.title = label;
  btn.setAttribute("aria-label", label);
}

function initChrome() {
  document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
  applyTheme();
  if (typeof systemTheme.addEventListener === "function") {
    systemTheme.addEventListener("change", () => {
      let saved = null;
      try { saved = localStorage.getItem("unixnu_bench_theme"); } catch {}
      if (!saved) applyTheme();
    });
  }
  document.getElementById("theme-toggle")?.addEventListener("click", () => {
    const isDark = document.documentElement.dataset.theme === "dark";
    try { localStorage.setItem("unixnu_bench_theme", isDark ? "light" : "dark"); } catch {}
    applyTheme();
  });
  document.getElementById("lang-toggle")?.addEventListener("click", () => {
    state.lang = state.lang === "zh" ? "en" : "zh";
    localStorage.setItem("unixnu_bench_lang", state.lang);
    document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
    applyTheme();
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
  unlockCrabAudio();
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
      showToast(state.lang === "zh" ? "已复制指令" : "Copied probe command");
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
              ? `已核验：${ps.resolution?.soc_id || "OK"}`
              : `Verified: ${ps.resolution?.soc_id || "OK"}`
          );
          render();
          if (state.boardScope === "unixnu" && isDesktopNonUniXnu(state.detected, { soc: ps.resolution, os: ps.os })) {
            setTimeout(() => {
              triggerDesktopCrabEaster({ soc: ps.resolution, os: ps.os });
            }, 350);
          }
        }
      } catch (err) {
        if (err.status === 404) {
          stopProbePolling();
          state.probe = { status: "idle", token: "", command: "", command_win: "", shellMode: "auto", expires_at: "", session: null };
          showToast(state.lang === "zh" ? "会话已过期" : "Session expired");
          render();
        }
      }
    }, 1200);
  } catch (err) {
    showToast(err.message);
  }
}

async function refreshMetalProbe(notify = false) {
  if (state.metalProbing) return;
  state.metalProbing = true;
  if (notify) render();
  try {
    const res = await runMetalFeatureProbe();
    state.metalMatrix = res;
    if (state.detected?.capabilities) {
      state.detected.capabilities.metalMatrix = res;
    }
    if (notify) {
      showToast(
        state.lang === "zh"
          ? `Metal 体检完成：${res.passed}/${res.total} 通过${res.failed > 0 ? ` · ${res.failed} 异常` : ""}`
          : `Metal check: ${res.passed}/${res.total} pass${res.failed > 0 ? ` · ${res.failed} fail` : ""}`
      );
    }
  } catch (err) {
    if (notify) {
      showToast(state.lang === "zh" ? `Metal 体检失败: ${err.message}` : `Metal check failed: ${err.message}`);
    }
  } finally {
    state.metalProbing = false;
    if (state.phase !== "running") render();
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
  const triggerCrabPreview = qs.get("easter") === "crab";
  if (qs.get("auth_error")) {
    showToast(`GitHub OAuth: ${qs.get("auth_error")}`);
    window.history.replaceState({}, "", window.location.pathname);
  } else if (triggerCrabPreview) {
    document.addEventListener("pointerdown", unlockCrabAudio, { once: true });
    window.history.replaceState({}, "", window.location.pathname);
  }
  render();
  const [me, boardData, catalog] = await Promise.all([
    api.getMe().catch(() => ({ authenticated: false, oauth_configured: false, callback_url: "", user: null })),
    api.getLeaderboard({
      category: state.boardCategory,
      scope: state.boardScope,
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
  refreshMetalProbe(false);
  if (triggerCrabPreview) {
    setTimeout(() => {
      triggerDesktopCrabEaster(null, { force: true });
    }, 500);
  }
}

boot();
