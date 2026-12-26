/**
 * Exhaustive Hardware, Display, GPU, Codec, WASM, and Real SoC Detector
 * for UniXNU (macOS / iPadOS / iOS) & standard browsers.
 */

import { api } from "./api.js";

function detectOsFromBrowser(uaHints) {
  const ua = navigator.userAgent || "";
  const plat = navigator.platform || "";
  const hintPlat = (uaHints?.platform || "").toLowerCase();
  const touch = navigator.maxTouchPoints || 0;

  // HarmonyOS / OpenHarmony (check before Android/Linux since some HarmonyOS UAs include Android/Linux tokens)
  if (/OpenHarmony|HarmonyOS|ArkWeb/i.test(ua)) {
    const m = ua.match(/(?:OpenHarmony|HarmonyOS)[\/\s]+(\d+(?:\.\d+)?)/i);
    return { family: "HarmonyOS", version: m ? m[1] : "" };
  }
  if (/Android/i.test(ua) || hintPlat === "android") {
    const pv = (uaHints?.platformVersion || "").trim();
    if (pv) {
      const cleanedPv = pv.replace(/(?:\.0)+$/, "");
      const major = parseInt(cleanedPv.split(".")[0], 10);
      if (!Number.isNaN(major) && major > 0) {
        return { family: "Android", version: cleanedPv };
      }
    }
    // Chromium UA-Reduction freezes Android UA strings to "Linux; Android 10; K"
    if (/Android\s+10;\s*K\b/i.test(ua)) {
      return { family: "Android", version: "" };
    }
    const m = ua.match(/Android\s+(\d+(?:\.\d+)?)/i);
    return { family: "Android", version: m ? m[1] : "" };
  }
  const safariVerMatch = ua.match(/Version\/(\d+\.\d+(?:\.\d+)?)/i);
  const safariVer = safariVerMatch ? safariVerMatch[1] : "";
  const safariMajor = safariVer ? parseInt(safariVer.split(".")[0], 10) : 0;
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && touch > 1 && !/Chrome\/|Chromium\/|Edg\//i.test(ua))) {
    // Apple freezes OS token at 18_6 / 18_7 starting with iPadOS 26; Safari Version/26+ carries the real OS release
    if (safariMajor >= 26) {
      return { family: "iPadOS", version: safariVer };
    }
    const m = ua.match(/OS\s+(\d+[_\.]\d+(?:[_\.]\d+)?)/i);
    return { family: "iPadOS", version: m ? m[1].replace(/_/g, ".") : safariVer };
  }
  if (/iPhone|iPod/i.test(ua)) {
    // Apple freezes CPU iPhone OS token at 18_6 / 18_7 starting with iOS 26; Safari Version/26+ carries the real OS release
    if (safariMajor >= 26) {
      return { family: "iOS", version: safariVer };
    }
    const m = ua.match(/OS\s+(\d+[_\.]\d+(?:[_\.]\d+)?)/i);
    return { family: "iOS", version: m ? m[1].replace(/_/g, ".") : "" };
  }
  if (/Macintosh|Mac OS X/i.test(ua) || /Mac/i.test(plat) || hintPlat === "macos") {
    const pv = (uaHints?.platformVersion || "").trim();
    if (pv) {
      const parts = pv.split(".").map((n) => parseInt(n, 10));
      if (!Number.isNaN(parts[0]) && parts[0] >= 11) {
        const ver = parts[2] > 0 ? `${parts[0]}.${parts[1] || 0}.${parts[2]}` : `${parts[0]}.${parts[1] || 0}`;
        return { family: "macOS", version: ver };
      }
      if (!Number.isNaN(parts[0]) && parts[0] > 0 && pv !== "10.15.7" && pv !== "10.15.7.0") {
        return { family: "macOS", version: pv.replace(/\.0$/, "") };
      }
    }
    const m = ua.match(/Mac OS X\s+(\d+[_\.]\d+(?:[_\.]\d+)?)/i);
    const uaVer = m ? m[1].replace(/_/g, ".") : "";
    // Browsers freeze UA at 10.15.7 on macOS 11+ (Safari 26+ still exposes unified OS version in Version/XX)
    if (!uaVer || uaVer === "10.15.7") {
      return { family: "macOS", version: safariMajor >= 26 ? safariVer : "" };
    }
    return { family: "macOS", version: uaVer };
  }
  if (/Windows NT|Win64|Win32/i.test(ua) || /^Win/i.test(plat) || hintPlat === "windows") {
    const pvMajor = parseInt((uaHints?.platformVersion || "").split(".")[0], 10);
    let ver = "";
    if (!Number.isNaN(pvMajor) && pvMajor >= 13) ver = "11";
    else if (!Number.isNaN(pvMajor) && pvMajor >= 1) ver = "10";
    else if (/Windows NT 10\.0/i.test(ua)) ver = "10/11";
    else if (/Windows NT 6\.3/i.test(ua)) ver = "8.1";
    else if (/Windows NT 6\.1/i.test(ua)) ver = "7";
    return { family: "Windows", version: ver };
  }
  if (/Linux|X11|CrOS/i.test(ua) || /Linux/i.test(plat) || hintPlat === "linux") {
    return { family: "Linux", version: "" };
  }
  return { family: "Other", version: "" };
}

function detectArchFromBrowser(uaHints, gpuRenderer, osFamily) {
  const ua = navigator.userAgent || "";
  const plat = navigator.platform || "";
  const hintArch = (uaHints?.architecture || "").toLowerCase();

  if (hintArch === "arm" || hintArch === "arm64") {
    return { arch: "arm64" };
  }

  const gpuLow = (gpuRenderer || "").toLowerCase();
  const isArmGpu = /(?:qualcomm|adreno|mali[\s\-]*[gt]|immortalis|xclipse|maleoon|kirin|powervr|apple\s+(?:m\d|a\d)|agxmetal|nativeadrenometal|baldurnativemetal)/i.test(gpuLow);
  if (isArmGpu) {
    return { arch: "arm64" };
  }

  if (hintArch === "x86" || hintArch === "x86_64" || hintArch === "amd64") {
    return { arch: "x86_64" };
  }

  if (/(?:nvidia\s+(?:geforce|rtx|gtx|quadro)|intel\(r\)\s*(?:uhd|iris|hd|arc)|intel\s+(?:uhd|iris|hd|arc)|amd\s+radeon|radeon\s+rx|mesa\s+intel)/i.test(gpuLow)) {
    return { arch: "x86_64" };
  }

  if (/\b(?:arm64|aarch64|armv8|armv9)\b/i.test(ua) || /\b(?:arm64|aarch64)\b/i.test(plat)) {
    return { arch: "arm64" };
  }
  if (/\b(?:win64|wow64|x86_64|amd64|i686|i386)\b/i.test(ua) || /\b(?:win32|win64|x86_64|i686|i386)\b/i.test(plat)) {
    return { arch: "x86_64" };
  }
  if (["iOS", "iPadOS", "Android", "HarmonyOS"].includes(osFamily)) {
    return { arch: "arm64" };
  }
  return { arch: "" };
}

async function detectUaHints() {
  try {
    if (!navigator.userAgentData?.getHighEntropyValues) return null;
    const h = await navigator.userAgentData.getHighEntropyValues([
      "architecture",
      "bitness",
      "model",
      "platform",
      "platformVersion",
    ]);
    return {
      architecture: h.architecture || "",
      bitness: h.bitness || "",
      model: h.model || "",
      platform: h.platform || "",
      platformVersion: h.platformVersion || "",
    };
  } catch {
    return null;
  }
}

function detectWebGLFull() {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
    if (!gl) return { supported: false, version: "None", backend: "None", vendor: "", renderer: "", limits: {}, formats: [] };

    const isWebGL2 = typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext;
    let renderer = gl.getParameter(gl.RENDERER) || "";
    let vendor = gl.getParameter(gl.VENDOR) || "";
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    if (dbg) {
      renderer = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || renderer;
      vendor = gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || vendor;
    }

    const exts = gl.getSupportedExtensions() || [];
    const formats = [];
    if (exts.some((e) => /astc/i.test(e))) formats.push("ASTC");
    if (exts.some((e) => /etc/i.test(e))) formats.push("ETC2");
    if (exts.some((e) => /s3tc|rgtc|bptc/i.test(e))) formats.push("BC/S3TC");
    if (exts.some((e) => /pvrtc/i.test(e))) formats.push("PVRTC");

    const anisoExt = gl.getExtension("EXT_texture_filter_anisotropic")
      || gl.getExtension("WEBKIT_EXT_texture_filter_anisotropic");
    const maxAniso = anisoExt ? gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 0;

    const limits = {
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      maxRenderbufferSize: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
      maxVertexAttribs: gl.getParameter(gl.MAX_VERTEX_ATTRIBS),
      maxTextureUnits: gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS),
      maxSamples: isWebGL2 ? gl.getParameter(gl.MAX_SAMPLES) : 0,
      maxColorAttachments: isWebGL2 ? gl.getParameter(gl.MAX_COLOR_ATTACHMENTS) : 1,
      maxAnisotropy: maxAniso || 0,
      floatRT: exts.includes("EXT_color_buffer_float"),
      halfFloatRT: exts.includes("EXT_color_buffer_half_float") || exts.includes("EXT_color_buffer_float"),
      extensionCount: exts.length,
    };

    const lose = gl.getExtension("WEBGL_lose_context");
    if (lose) lose.loseContext();

    return {
      supported: true,
      version: isWebGL2 ? "WebGL 2.0" : "WebGL 1.0",
      backend: isWebGL2 ? "WebGL2" : "Software",
      vendor: String(vendor),
      renderer: String(renderer),
      limits,
      formats,
    };
  } catch {
    return { supported: false, version: "None", backend: "None", vendor: "", renderer: "", limits: {}, formats: [] };
  }
}

async function detectWebGPUFull() {
  try {
    if (!navigator.gpu?.requestAdapter) return { supported: false };
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) return { supported: false };
    const info = adapter.info || (adapter.requestAdapterInfo ? await adapter.requestAdapterInfo() : {});
    const features = Array.from(adapter.features || []);
    const lim = adapter.limits || {};
    return {
      supported: true,
      description: [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(" ").trim(),
      vendor: info.vendor || "",
      architecture: info.architecture || "",
      shaderF16: features.includes("shader-f16"),
      timestampQuery: features.includes("timestamp-query"),
      featureCount: features.length,
      maxComputeInvocations: lim.maxComputeInvocationsPerWorkgroup || 0,
      maxBufferSizeMB: lim.maxBufferSize ? Math.round(lim.maxBufferSize / (1024 * 1024)) : 0,
      maxTexture2D: lim.maxTextureDimension2D || 0,
    };
  } catch {
    return { supported: false };
  }
}

function detectWasmCapabilities() {
  const supported = typeof WebAssembly === "object";
  if (!supported) return { supported: false, simd: false, threads: false, bigint64: false };
  // Minimal valid WASM module containing a v128.const SIMD instruction
  const simdProbe = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b,
    0x03, 0x02, 0x01, 0x00,
    0x0a, 0x16, 0x01, 0x14, 0x00, 0xfd, 0x0c,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0b,
  ]);
  let simd = false;
  try {
    simd = WebAssembly.validate(simdProbe);
  } catch {}
  const threads = typeof SharedArrayBuffer !== "undefined" && typeof Atomics !== "undefined";
  const bigint64 = typeof BigInt64Array !== "undefined";
  return { supported: true, simd, threads, bigint64 };
}

async function detectVideoCodecs() {
  const candidates = [
    { name: "H.264", mime: 'video/mp4; codecs="avc1.640028"', wc: "avc1.640028" },
    { name: "HEVC", mime: 'video/mp4; codecs="hvc1.1.6.L120.90"', wc: "hvc1.1.6.L120.90" },
    { name: "VP9", mime: 'video/webm; codecs="vp09.00.41.08"', wc: "vp09.00.41.08" },
    { name: "AV1", mime: 'video/mp4; codecs="av01.0.08M.08"', wc: "av01.0.08M.08" },
  ];
  const results = {};
  for (const c of candidates) {
    let status = "unsupported";
    try {
      if (navigator.mediaCapabilities?.decodingInfo) {
        const info = await navigator.mediaCapabilities.decodingInfo({
          type: "file",
          video: { contentType: c.mime, width: 1920, height: 1080, bitrate: 8000000, framerate: 60 },
        });
        if (info.supported) status = info.powerEfficient ? "hw" : "sw";
      }
    } catch {}
    if (status === "unsupported") {
      try {
        if (typeof VideoDecoder !== "undefined" && VideoDecoder.isConfigSupported) {
          const res = await VideoDecoder.isConfigSupported({
            codec: c.wc,
            codedWidth: 1920,
            codedHeight: 1080,
            hardwareAcceleration: "no-preference",
          });
          // WebCodecs does not prove hardware offload when prefer-hardware falls back to SW
          if (res.supported) status = "sw";
        }
      } catch {}
    }
    results[c.name] = status;
  }
  return results;
}

function measureRefreshRateHz() {
  return new Promise((resolve) => {
    const times = [];
    let rafId = 0;
    const timeout = setTimeout(() => {
      cancelAnimationFrame(rafId);
      resolve(60);
    }, 900);

    function step(ts) {
      times.push(ts);
      if (times.length >= 34) {
        clearTimeout(timeout);
        const deltas = [];
        for (let i = 5; i < times.length; i++) {
          const d = times[i] - times[i - 1];
          if (d > 2 && d < 60) deltas.push(d);
        }
        if (!deltas.length) return resolve(60);
        deltas.sort((a, b) => a - b);
        const median = deltas[Math.floor(deltas.length / 2)];
        const rawHz = 1000 / median;
        const std = [60, 75, 90, 120, 144, 165, 240];
        const snapped = std.reduce((best, cur) => (Math.abs(cur - rawHz) < Math.abs(best - rawHz) ? cur : best), 60);
        resolve(Math.abs(snapped - rawHz) <= 6 ? snapped : Math.round(rawHz));
        return;
      }
      rafId = requestAnimationFrame(step);
    }
    rafId = requestAnimationFrame(step);
  });
}

async function detectDisplayAndStorage() {
  const hz = await measureRefreshRateHz();
  const dpr = window.devicePixelRatio || 1;
  const gamut = window.matchMedia?.("(color-gamut: rec2020)").matches
    ? "Rec.2020"
    : window.matchMedia?.("(color-gamut: p3)").matches
      ? "Display P3"
      : "sRGB";
  const hdr = Boolean(window.matchMedia?.("(dynamic-range: high)").matches);

  let storageQuotaGB = null;
  try {
    if (navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      if (est.quota) storageQuotaGB = Number((est.quota / 1e9).toFixed(1));
    }
  } catch {}

  const webCrypto = Boolean(window.crypto?.subtle);

  return {
    display: {
      cssWidth: window.screen?.width || window.innerWidth,
      cssHeight: window.screen?.height || window.innerHeight,
      physWidth: Math.round((window.screen?.width || window.innerWidth) * dpr),
      physHeight: Math.round((window.screen?.height || window.innerHeight) * dpr),
      dpr: Number(dpr.toFixed(2)),
      refreshHz: hz,
      colorGamut: gamut,
      hdr,
      colorDepth: window.screen?.colorDepth || 24,
      touchPoints: navigator.maxTouchPoints || 0,
    },
    storageQuotaGB,
    webCrypto,
  };
}

async function tryLocalUniXNUProbe(browserOsFamily) {
  // Automatically check local UniXNU IODeviceTree probe helper on Apple OSes (macOS/iPadOS/iOS)
  if (!["macOS", "iPadOS", "iOS"].includes(browserOsFamily)) return null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 300);
    const res = await fetch("http://127.0.0.1:19876/probe", { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    return data && Array.isArray(data.dt_compatible) && data.dt_compatible.length ? data : null;
  } catch {
    return null;
  }
}

export async function detectHardware(overrides = {}) {
  const initialOs = detectOsFromBrowser(null);
  const [localProbe, uaHints, webgpu, codecs, dispStorage] = await Promise.all([
    tryLocalUniXNUProbe(initialOs.family),
    detectUaHints(),
    detectWebGPUFull(),
    detectVideoCodecs(),
    detectDisplayAndStorage(),
  ]);

  const browserOs = detectOsFromBrowser(uaHints);
  const webgl = detectWebGLFull();
  const wasm = detectWasmCapabilities();

  const gpuRenderer = [webgl.renderer, webgpu.description].filter(Boolean).join(" / ");
  const archInfo = detectArchFromBrowser(uaHints, gpuRenderer, overrides.os_family || browserOs.family);
  const os = localProbe
    ? {
        family: localProbe.os_family || browserOs.family,
        version: localProbe.os_version || browserOs.version,
        build: localProbe.os_build || "",
        kernel_version: localProbe.kernel_version || "",
        page_size_bytes: localProbe.page_size_bytes === 16384 ? 16384 : 4096,
        spoofed_model: localProbe.spoofed_model || "",
      }
    : {
        family: overrides.os_family || browserOs.family,
        version: browserOs.version || (browserOs.family === "Windows" ? "" : uaHints?.platformVersion || ""),
        build: "",
        kernel_version: "",
        page_size_bytes: ["iOS", "iPadOS"].includes(browserOs.family) ? 16384 : 4096,
        spoofed_model: "",
      };

  const capabilities = {
    display: dispStorage.display,
    webgl: {
      version: webgl.version,
      vendor: webgl.vendor,
      formats: webgl.formats,
      ...webgl.limits,
    },
    webgpu,
    wasm,
    webCrypto: dispStorage.webCrypto,
    codecs,
    storageQuotaGB: dispStorage.storageQuotaGB,
    uaHints,
  };

  const hardware = {
    dt_compatible: localProbe?.dt_compatible || [],
    dt_model: localProbe?.dt_model || "",
    ioreg_text: overrides.ioreg_text || "",
    cpu_compatibles: localProbe?.cpu_compatibles || [],
    arm_io_compatibles: localProbe?.arm_io_compatibles || [],
    isa_features: localProbe?.isa_features || [],
    cpu_cores: localProbe?.cpu_cores || Math.max(1, navigator.hardwareConcurrency || 4),
    ram_mb: localProbe?.ram_mb || Math.round((navigator.deviceMemory || 8) * 1024),
    gpu_name: webgl.renderer || webgpu.description || "",
    gpu_renderer: gpuRenderer,
    gpu_backend: webgpu.supported ? "WebGPU" : webgl.supported ? "WebGL2" : "None",
    user_agent: navigator.userAgent || "",
    ua_model: uaHints?.model || "",
    arch: archInfo.arch,
    capabilities,
    claimed_soc: overrides.claimed_soc || "",
    claimed_device: overrides.claimed_device || "",
  };

  let resolution = null;
  try {
    resolution = await api.identifySoc({
      dt_compatible: hardware.dt_compatible,
      dt_model: hardware.dt_model,
      ioreg_text: hardware.ioreg_text,
      cpu_compatibles: hardware.cpu_compatibles,
      arm_io_compatibles: hardware.arm_io_compatibles,
      isa_features: hardware.isa_features,
      gpu_renderer: hardware.gpu_renderer,
      gpu_name: hardware.gpu_name,
      user_agent: hardware.user_agent,
      ua_model: hardware.ua_model,
      os_family: os.family,
      board_hint: overrides.board_hint || "",
      soc_hint: overrides.soc_hint || "",
      kernel_version: os.kernel_version,
      page_size_bytes: os.page_size_bytes,
      arch: hardware.arch,
      claimed_soc: hardware.claimed_soc,
      claimed_device: hardware.claimed_device,
    });
  } catch {
    resolution = {
      soc_id: hardware.claimed_soc || "UNKNOWN",
      soc_name: hardware.claimed_soc || "Unknown SoC",
      soc_name_zh: hardware.claimed_soc || "未识别芯片",
      soc_vendor: "Unknown",
      device_name: hardware.claimed_device || "Current Device",
      device_name_zh: hardware.claimed_device || "当前设备",
      confidence: "low",
      method: "Browser Local",
      is_unixnu: false,
      warnings: [],
    };
  }

  let source = "browser";
  if (localProbe || (hardware.ioreg_text && resolution?.confidence === "high")) {
    source = "iodt_probe";
  } else if (resolution?.method && resolution.method.includes("GitHub Repo")) {
    source = "repo_link";
  }

  return {
    source,
    os,
    hardware,
    capabilities,
    webgl,
    webgpu,
    resolution,
  };
}
