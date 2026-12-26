/** Pure SVG telemetry charts: 5-axis radar, comparison bars, and CPU cluster topology */

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function fmtNum(val) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "—";
  return Number(val).toLocaleString("en-US");
}

export function osBadgeHtml(os, lang = "zh") {
  const fam = (os && os.family) || "Other";
  const clsMap = {
    macOS: "badge-macos",
    iPadOS: "badge-ipados",
    iOS: "badge-ios",
    Android: "badge-android",
    HarmonyOS: "badge-harmony",
    Windows: "badge-windows",
    Linux: "badge-linux",
  };
  const cls = clsMap[fam] || "badge-muted";
  const label = fam === "HarmonyOS" && lang === "zh" ? "鸿蒙 HarmonyOS" : fam;
  const ver = os && os.version ? ` ${os.version}` : "";
  return `<span class="badge ${cls}">${escapeHtml(label + ver)}</span>`;
}

export function platformBadgeHtml(soc, os, device, lang = "zh") {
  const pt = (soc && soc.platform_type) || "";
  const arch = (device && device.arch) || "";
  const archNorm = arch.toLowerCase();
  const isArm = archNorm.includes("arm") || archNorm.includes("aarch");
  const isX64 = archNorm.includes("x86") || archNorm.includes("amd64") || archNorm === "x64";

  if (pt === "hackintosh") {
    return `<span class="badge badge-hackintosh">${lang === "zh" ? "黑苹果 Hackintosh" : "Hackintosh"}</span>`;
  }
  if (pt === "apple_stock") {
    return `<span class="badge badge-muted">${lang === "zh" ? "白苹果" : "Apple"}</span>`;
  }
  if (pt === "woa" || (os?.family === "Windows" && isArm)) {
    return `<span class="badge badge-woa mono">WoA · ARM64</span>`;
  }
  if (pt === "windows_x64" || (os?.family === "Windows" && isX64)) {
    return `<span class="badge badge-muted mono">x64</span>`;
  }
  if (pt === "unixnu" || soc?.is_unixnu) {
    return `<span class="badge badge-verified">UniXNU</span>`;
  }
  if (isX64) {
    return `<span class="badge badge-muted mono">x64</span>`;
  }
  if (isArm && os?.family === "Linux") {
    return `<span class="badge badge-muted mono">ARM64</span>`;
  }
  return "";
}

export function pageBadgeHtml(bytes) {
  const label = bytes === 16384 ? "16K" : "4K";
  return `<span class="badge badge-muted mono">${label}</span>`;
}

export function gpuBackendBadgeHtml(backend, gpuCount = 1, vramGb = 0) {
  const multi = gpuCount > 1
    ? `<span class="badge badge-multigpu mono">${gpuCount}× GPU${vramGb > 0 ? ` · ${vramGb}G` : ""}</span>`
    : vramGb >= 24
      ? `<span class="badge badge-muted mono">${vramGb}G VRAM</span>`
      : "";
  if (!backend || backend === "None") return `${multi}<span class="badge badge-muted">No GPU</span>`;
  if (backend === "NativeMetal") return `${multi}<span class="badge badge-verified">NativeMetal</span>`;
  if (backend === "MultiGPU-CUDA" || backend === "CUDA") return `${multi}<span class="badge badge-verified">${escapeHtml(backend)}</span>`;
  if (backend === "VulkanCompat") return `${multi}<span class="badge badge-warn">VulkanCompat</span>`;
  return `${multi}<span class="badge badge-muted">${escapeHtml(backend)}</span>`;
}

const SERIES_COLORS = [
  { stroke: "#0a58ca", fill: "rgba(10, 88, 202, 0.14)" },
  { stroke: "#141413", fill: "rgba(20, 20, 19, 0.10)" },
  { stroke: "#166534", fill: "rgba(22, 101, 52, 0.14)" },
  { stroke: "#9a3412", fill: "rgba(154, 52, 18, 0.14)" },
];

/**
 * Render a 5-axis SVG Radar Chart.
 * @param {Array<{label: string, values: number[]}>} series - values normalized 0..1 for [Overall, Single, Multi, Memory, GPU]
 * @param {string[]} axisLabels
 */
export function renderRadarSvg(series, axisLabels) {
  const size = 290;
  const cx = size / 2;
  const cy = size / 2 + 6;
  const radius = 98;
  const count = axisLabels.length;

  const pointAt = (idx, scale) => {
    const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / count;
    return [cx + Math.cos(angle) * radius * scale, cy + Math.sin(angle) * radius * scale];
  };

  const rings = [0.25, 0.5, 0.75, 1].map((r) => {
    const pts = Array.from({ length: count }, (_, i) => pointAt(i, r).map((n) => n.toFixed(1)).join(",")).join(" ");
    return `<polygon points="${pts}" fill="none" stroke="currentColor" stroke-opacity="${r === 1 ? 0.22 : 0.1}" stroke-width="1" />`;
  });

  const spokes = axisLabels.map((label, i) => {
    const [x2, y2] = pointAt(i, 1);
    const [lx, ly] = pointAt(i, 1.22);
    const anchor = Math.abs(lx - cx) < 10 ? "middle" : lx < cx ? "end" : "start";
    return `
      <line x1="${cx}" y1="${cy}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="currentColor" stroke-opacity="0.12" stroke-width="1" />
      <text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="${anchor}" fill="var(--text-secondary)" font-size="11" font-weight="600">${escapeHtml(label)}</text>
    `;
  });

  const polygons = series.map((s, si) => {
    const col = SERIES_COLORS[si % SERIES_COLORS.length];
    const coords = s.values.map((v, i) => pointAt(i, Math.max(0.06, Math.min(1, v))));
    const pts = coords.map((p) => p.map((n) => n.toFixed(1)).join(",")).join(" ");
    const dots = coords
      .map(([x, y]) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.4" fill="${col.stroke}" stroke="var(--bg-card-solid)" stroke-width="1.5" />`)
      .join("");
    return `
      <polygon points="${pts}" fill="${col.fill}" stroke="${col.stroke}" stroke-width="2" stroke-linejoin="round" />
      ${dots}
    `;
  });

  const legend = series.length > 1
    ? `<div class="radar-legend">${series
        .map((s, i) => {
          const col = SERIES_COLORS[i % SERIES_COLORS.length];
          return `<span class="radar-legend-item"><span class="radar-swatch" style="background:${col.stroke}"></span>${escapeHtml(s.label)}</span>`;
        })
        .join("")}</div>`
    : "";

  return `
    <div class="radar-box">
      <svg viewBox="0 0 ${size} ${size}" width="100%" style="max-width:300px;color:var(--text-muted);" role="img" aria-label="Performance radar chart">
        ${rings.join("")}
        ${spokes.join("")}
        ${polygons.join("")}
      </svg>
      ${legend}
    </div>
  `;
}

export function renderClusterTopology(clusters, totalCores, arch = "") {
  if (!clusters || !clusters.length) {
    const aLow = String(arch || "").toLowerCase();
    const archTag = aLow.includes("x86") || aLow.includes("amd64") || aLow === "x64"
      ? "x86_64"
      : aLow.includes("arm") || aLow.includes("aarch")
        ? "ARM64"
        : "CPU";
    return `<div class="cluster-bar"><div class="cluster-seg cluster-p" style="flex:1">${totalCores || 8}× ${archTag} Threads</div></div>`;
  }
  const segs = clusters
    .map((c) => {
      const cls = c.role === "Prime" ? "cluster-prime" : c.role === "P" ? "cluster-p" : "cluster-e";
      const mhz = c.max_mhz ? ` · ${(c.max_mhz / 1000).toFixed(2)} GHz` : "";
      return `<div class="cluster-seg ${cls}" style="flex:${c.count}" title="${escapeHtml(`${c.count}× ${c.microarch}${mhz}`)}">${c.count}× ${escapeHtml(c.microarch)}</div>`;
    })
    .join("");
  return `<div class="cluster-bar">${segs}</div>`;
}

export { SERIES_COLORS };
