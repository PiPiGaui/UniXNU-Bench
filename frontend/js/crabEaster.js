/**
 * Rust Crab Anti-Stat-Padding Easter Egg
 * Triggered when a desktop device runs UniXNU-Bench on the UniXNU leaderboard.
 * Assets & SFX adapted with authorization from cubk.cn/rust-adventure.
 */

const ASSET_BASE = "/assets/crab";
const HERO_CRAB_SRC = `${ASSET_BASE}/crab_ferris.webp`;
const SWARM_CRAB_SRCS = [
  `${ASSET_BASE}/crab_haiku.webp`,
  `${ASSET_BASE}/crab_opus.webp`,
  `${ASSET_BASE}/crab_sonnet.webp`,
  `${ASSET_BASE}/crab_clawd.webp`,
];

const SFX_BANK = {
  alert: { files: ["fx_alert1.mp3"], vol: 0.6 },
  type: { files: ["fx_type1.mp3", "fx_type3.mp3", "fx_type5.mp3"], vol: 0.42 },
  popup: { files: ["fx_popup1.mp3"], vol: 0.68 },
  swoosh: { files: ["fx_swoosh1.mp3", "fx_swoosh2.mp3"], vol: 0.68 },
  hit: { files: ["fx_hit1.mp3"], vol: 0.64 },
  crash: { files: ["fx_crash1.mp3"], vol: 0.72 },
  pop: { files: ["fx_pop1.mp3", "fx_pop2.mp3", "fx_pop3.mp3"], vol: 0.56 },
  boom: { files: ["fx_boom1.mp3"], vol: 0.85 },
  kaboom: { files: ["fx_kaboom1.mp3"], vol: 0.96 },
  en: { files: ["en.mp3"], vol: 0.78 },
  angry: { files: ["angry.mp3"], vol: 0.8 },
  yohoho: { files: ["yohoho.mp3"], vol: 0.78 },
  bahaha: { files: ["bahaha.mp3"], vol: 0.78 },
  wow: { files: ["wow.mp3"], vol: 0.72 },
  scream1: { files: ["scream1.mp3"], vol: 0.82 },
  scream2: { files: ["scream2.mp3"], vol: 0.76 },
  aiyo: { files: ["aiyo.mp3"], vol: 0.9 },
  down: { files: ["fx_down1.mp3"], vol: 0.85 },
};

let audioCtx = null;
const decodedBuffers = new Map();
let preloadPromise = null;
let easterRunning = false;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getAudioContext() {
  if (!audioCtx) {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (Ctor) audioCtx = new Ctor();
  }
  return audioCtx;
}

/** Call on user gesture (e.g. clicking Start / Verify / Publish) to unlock audio & preload assets. */
export function unlockCrabAudio() {
  try {
    const ctx = getAudioContext();
    if (ctx && ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
  } catch {}
  preloadCrabAssets();
}

function preloadCrabAssets() {
  if (preloadPromise) return preloadPromise;
  preloadPromise = (async () => {
    // Warm browser image cache
    for (const src of new Set([HERO_CRAB_SRC, ...SWARM_CRAB_SRCS])) {
      const img = new Image();
      img.decoding = "async";
      img.src = src;
    }
    const ctx = getAudioContext();
    if (!ctx) return;
    const allFiles = [...new Set(Object.values(SFX_BANK).flatMap((entry) => entry.files))];
    await Promise.allSettled(
      allFiles.map(async (file) => {
        if (decodedBuffers.has(file)) return;
        const res = await fetch(`${ASSET_BASE}/${file}`);
        if (!res.ok) return;
        const ab = await res.arrayBuffer();
        const decoded = await ctx.decodeAudioData(ab.slice(0));
        decodedBuffers.set(file, decoded);
      })
    );
  })();
  return preloadPromise;
}

function playSfx(name, { rate = 1.0, volScale = 1.0 } = {}) {
  const entry = SFX_BANK[name];
  if (!entry) return;
  const file = entry.files[Math.floor(Math.random() * entry.files.length)];
  const volume = Math.min(1, entry.vol * volScale);

  try {
    const ctx = getAudioContext();
    const buf = decodedBuffers.get(file);
    if (ctx && buf) {
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      const src = ctx.createBufferSource();
      const gain = ctx.createGain();
      src.buffer = buf;
      src.playbackRate.value = rate;
      gain.gain.value = volume;
      src.connect(gain);
      gain.connect(ctx.destination);
      src.start(0);
      return;
    }
  } catch {}

  // Lightweight HTMLAudio fallback if WebAudio buffer wasn't decoded yet
  try {
    const el = new Audio(`${ASSET_BASE}/${file}`);
    el.volume = volume;
    el.playbackRate = rate;
    el.play().catch(() => {});
  } catch {}
}

/** Damped screen shake on page & swarm layers (never transforms body so fixed caption stays steady). */
function getShakeTargets() {
  return [
    document.querySelector(".topbar"),
    document.getElementById("app"),
    document.querySelector(".site-footer"),
    document.querySelector(".crab-easter-swarm"),
  ].filter(Boolean);
}

function clearShakeTargets() {
  for (const el of getShakeTargets()) {
    el.style.transform = "";
  }
}

function shakeScreen(intensity, durationMs = 360) {
  const targets = getShakeTargets();
  const start = performance.now();
  function tick(now) {
    const p = Math.min(1, (now - start) / durationMs);
    if (p >= 1) {
      for (const el of targets) el.style.transform = "";
      return;
    }
    const decay = (1 - p) * (1 - p);
    const amp = intensity * decay;
    const dx = (Math.random() * 2 - 1) * amp;
    const dy = (Math.random() * 2 - 1) * amp;
    const rot = (Math.random() * 2 - 1) * (amp * 0.06);
    const tf = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) rotate(${rot.toFixed(2)}deg)`;
    for (const el of targets) el.style.transform = tf;
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

/** Detect whether a device resolution/OS is a non-UniXNU desktop client. */
export function isDesktopNonUniXnu(det, runObj = null) {
  const res = runObj?.soc || det?.resolution || {};
  const pt = String(res.platform_type || "").toLowerCase();
  if (res.is_unixnu || pt === "unixnu") return false;
  const osFam = String(runObj?.os?.family || det?.os?.family || "");
  if (["hackintosh", "windows_x64", "woa", "linux"].includes(pt)) return true;
  if (pt === "apple_stock" && osFam === "macOS") return true;
  if (["Windows", "Linux", "macOS"].includes(osFam)) return true;
  return false;
}

/**
 * Run the full 5-act Rust crab easter egg sequence.
 * @param {object} opts
 * @param {"zh"|"en"} [opts.lang="zh"]
 * @param {() => Promise<void>|void} [opts.onExplodeToDesktop]
 */
export async function playCrabEasterEgg({ lang = "zh", onExplodeToDesktop } = {}) {
  if (easterRunning) return;
  easterRunning = true;

  const activeAnims = [];
  const restoredText = [];
  const restoredStyle = [];
  let stage = null;

  const prevOverflow = document.documentElement.style.overflow;
  const prevBodyOverflow = document.body.style.overflow;

  try {
    await Promise.race([preloadCrabAssets(), sleep(350)]);

    const parts =
      lang === "zh"
        ? [
            { str: "你刚刚", charDelay: 95, pauseAfter: 240, rate: 1.0 },
            { str: "...", charDelay: 220, pauseAfter: 260, rate: 0.78 },
            { str: "刷分了对吧", charDelay: 95, pauseAfter: 0, rate: 1.12 },
          ]
        : [
            { str: "You just", charDelay: 60, pauseAfter: 200, rate: 1.0 },
            { str: "...", charDelay: 200, pauseAfter: 240, rate: 0.78 },
            { str: " stat-padded, didn't you", charDelay: 46, pauseAfter: 0, rate: 1.12 },
          ];
    const fullCaption = parts.map((p) => p.str).join("");

    // Build full-viewport overlay stage
    stage = document.createElement("div");
    stage.className = "crab-easter-stage";
    stage.innerHTML = `
      <div class="crab-easter-dim"></div>
      <div class="crab-easter-swarm"></div>
      <div class="crab-easter-caption" aria-live="assertive">
        <span class="crab-easter-inner">
          <span class="crab-easter-sizer" aria-hidden="true">${fullCaption}<span class="crab-easter-cursor"></span></span>
          <span class="crab-easter-live"><span class="crab-easter-text"></span><span class="crab-easter-cursor"></span></span>
        </span>
      </div>
      <div class="crab-easter-hero-wrap">
        <img class="crab-easter-hero" src="${HERO_CRAB_SRC}" alt="Rust Crab" />
      </div>
      <div class="crab-easter-shockwave"></div>
      <div class="crab-easter-whiteout"></div>
    `;
    document.body.appendChild(stage);

    const dimEl = stage.querySelector(".crab-easter-dim");
    const swarmEl = stage.querySelector(".crab-easter-swarm");
    const captionEl = stage.querySelector(".crab-easter-caption");
    const textEl = stage.querySelector(".crab-easter-text");
    const heroWrap = stage.querySelector(".crab-easter-hero-wrap");
    const heroImg = stage.querySelector(".crab-easter-hero");
    const shockwaveEl = stage.querySelector(".crab-easter-shockwave");
    const whiteoutEl = stage.querySelector(".crab-easter-whiteout");

    document.documentElement.style.overflow = "hidden";
    document.body.style.overflow = "hidden";

    // =========================================================================
    // ACT 1: 统计图页面突然清零 (0.0s – 0.9s)
    // =========================================================================
    const chartCard = document.querySelector(".aa-chart-card");
    if (chartCard) {
      const rect = chartCard.getBoundingClientRect();
      if (rect.top < 0 || rect.top > window.innerHeight * 0.65) {
        chartCard.scrollIntoView({ behavior: "smooth", block: "center" });
        await sleep(220);
      }
    }

    playSfx("alert", { rate: 0.92 });
    setTimeout(() => playSfx("en", { rate: 1.0 }), 140);
    shakeScreen(7, 320);

    document.querySelectorAll(".aa-bar").forEach((bar) => {
      restoredStyle.push([bar, bar.getAttribute("style")]);
      bar.style.transition = "height 260ms cubic-bezier(0.22, 1, 0.36, 1)";
      bar.style.height = "6%";
    });
    document.querySelectorAll(".aa-bar-val, #aa-chart-kpis strong, .score-mini").forEach((el) => {
      restoredText.push([el, el.textContent]);
      el.textContent = "0";
    });
    document.querySelectorAll(".score-fill").forEach((fill) => {
      restoredStyle.push([fill, fill.getAttribute("style")]);
      fill.style.transition = "width 260ms cubic-bezier(0.22, 1, 0.36, 1)";
      fill.style.width = "0%";
    });
    document.querySelectorAll(".score-primary, .score-pct").forEach((el) => {
      restoredText.push([el, el.textContent]);
      el.textContent = el.classList.contains("score-pct") ? "0%" : "0";
    });

    dimEl.classList.add("is-visible");
    await sleep(680);

    // =========================================================================
    // ACT 2: 显示「你刚刚...刷分了对吧」 (0.9s – 2.65s)
    // =========================================================================
    captionEl.classList.add("is-visible");

    for (const part of parts) {
      for (const ch of part.str) {
        textEl.textContent += ch;
        if (ch.trim()) {
          playSfx("type", { rate: part.rate + (Math.random() - 0.5) * 0.14 });
        }
        await sleep(part.charDelay);
      }
      if (part.pauseAfter) await sleep(part.pauseAfter);
    }

    // Punch beat on final syllable (page shakes behind while caption stays steady)
    playSfx("hit", { rate: 0.85 });
    playSfx("angry", { rate: 1.02 });
    shakeScreen(6, 220);
    await sleep(460);

    // =========================================================================
    // ACT 3: Rust 螃蟹从底下探头，然后把页面控件全部抡飞 (2.65s – 4.55s)
    // =========================================================================
    heroWrap.classList.add("is-peeking");
    playSfx("popup", { rate: 0.9 });
    playSfx("yohoho", { rate: 1.04 });
    await sleep(480);

    // Pop fully up & wind up
    heroWrap.classList.remove("is-peeking");
    heroWrap.classList.add("is-risen");
    playSfx("popup", { rate: 1.18 });
    shakeScreen(9, 240);
    await sleep(300);

    // Ferris sweeps wildly across the viewport while flinging every widget off-screen
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const heroSweep = heroWrap.animate(
      [
        { transform: "translate(-50%, 0) scale(1) rotate(0deg)" },
        { transform: `translate(calc(-50% - ${Math.round(vw * 0.34)}px), -${Math.round(vh * 0.18)}px) scale(1.2) rotate(-28deg)`, offset: 0.22 },
        { transform: `translate(calc(-50% + ${Math.round(vw * 0.36)}px), -${Math.round(vh * 0.44)}px) scale(1.38) rotate(32deg)`, offset: 0.52 },
        { transform: `translate(calc(-50% - ${Math.round(vw * 0.24)}px), -${Math.round(vh * 0.62)}px) scale(1.48) rotate(-26deg)`, offset: 0.78 },
        { transform: `translate(-50%, -${Math.round(vh * 0.35)}px) scale(1.65) rotate(720deg)` },
      ],
      { duration: 1220, easing: "cubic-bezier(0.25, 0.9, 0.3, 1)", fill: "forwards" }
    );
    activeAnims.push(heroSweep);

    // Collect distinct UI controls & blocks to fling
    const widgetSelectors = [
      ".topbar",
      ".hero-slim-left h1",
      ".hero-title",
      ".detect-bar",
      ".mode-selector",
      ".hero-login-btn",
      ".start-btn",
      ".hero-slim-hint",
      ".oauth-notice",
      ".hw-drawer",
      ".probe-card",
      ".run-stage",
      ".result-card",
      ".aa-chart-head",
      ".aa-chart-sub",
      ".aa-bar-col",
      ".aa-legend",
      ".board-head",
      "#board-table-wrap thead",
      "#board-table-wrap tbody tr",
      ".footer",
    ];
    const widgets = [];
    const seen = new Set();
    for (const sel of widgetSelectors) {
      document.querySelectorAll(sel).forEach((el) => {
        if (seen.has(el)) return;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return;
        if (r.bottom < -40 || r.top > vh + 120) return;
        seen.add(el);
        widgets.push({ el, cx: r.left + r.width / 2, cy: r.top + r.height / 2, extraDelay: 0 });
      });
    }
    // Sort bottom-to-top so Ferris sweeps them up from below
    widgets.sort((a, b) => b.cy - a.cy);
    // Also fling the outer chart & board card shells right after their inner widgets fly
    [".aa-chart-card", ".board-section", ".board-card"].forEach((sel) => {
      document.querySelectorAll(sel).forEach((el) => {
        if (seen.has(el)) return;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return;
        seen.add(el);
        widgets.push({ el, cx: r.left + r.width / 2, cy: r.top + r.height / 2, extraDelay: 260 });
      });
    });

    playSfx("swoosh", { rate: 0.95 });
    setTimeout(() => {
      playSfx("crash", { rate: 1.0 });
      playSfx("scream2", { rate: 1.12 });
      shakeScreen(15, 420);
    }, 180);
    setTimeout(() => {
      playSfx("swoosh", { rate: 1.15 });
      playSfx("hit", { rate: 1.05 });
      playSfx("wow", { rate: 0.96 });
      shakeScreen(16, 420);
    }, 460);
    setTimeout(() => {
      playSfx("crash", { rate: 0.92 });
      playSfx("scream2", { rate: 0.88 });
      shakeScreen(18, 400);
    }, 760);

    widgets.forEach(({ el, cx, extraDelay }, idx) => {
      const delay = Math.min(620, idx * 24) + (extraDelay || 0);
      const dir = cx < vw * 0.5 ? -1 : 1;
      const throwX = dir * (vw * (0.75 + Math.random() * 0.65));
      const throwY = -(vh * (0.45 + Math.random() * 0.75));
      const spin = dir * (220 + Math.random() * 440);
      const anim = el.animate(
        [
          { transform: "translate3d(0, 0, 0) rotate(0deg) scale(1)", opacity: 1 },
          {
            transform: `translate3d(${(throwX * 0.25).toFixed(0)}px, ${(throwY * 0.35).toFixed(0)}px, 0) rotate(${(spin * 0.3).toFixed(0)}deg) scale(1.06)`,
            opacity: 1,
            offset: 0.28,
          },
          {
            transform: `translate3d(${throwX.toFixed(0)}px, ${throwY.toFixed(0)}px, 0) rotate(${spin.toFixed(0)}deg) scale(0.55)`,
            opacity: 0,
          },
        ],
        {
          duration: 760 + Math.round(Math.random() * 240),
          delay,
          easing: "cubic-bezier(0.2, 0.85, 0.35, 1)",
          fill: "forwards",
        }
      );
      activeAnims.push(anim);
    });

    await sleep(1180);
    captionEl.classList.remove("is-visible");

    // =========================================================================
    // ACT 4: 一堆 Rust 螃蟹从四角溢出并疯狂放大 (4.55s – 6.25s)
    // =========================================================================
    const corners = [
      { x: -80, y: -80 },
      { x: vw + 80, y: -80 },
      { x: -80, y: vh + 80 },
      { x: vw + 80, y: vh + 80 },
    ];

    const spawnCornerCrab = ({ cornerIdx, size, targetX, targetY, peakScale, duration, delay, zIndex }) => {
      const c = corners[cornerIdx % 4];
      const img = document.createElement("img");
      img.className = "crab-swarm-item";
      img.src = SWARM_CRAB_SRCS[Math.floor(Math.random() * SWARM_CRAB_SRCS.length)];
      img.alt = "";
      img.style.width = `${size}px`;
      img.style.left = "0px";
      img.style.top = "0px";
      img.style.zIndex = String(zIndex);
      swarmEl.appendChild(img);

      const startRot = (Math.random() * 2 - 1) * 40;
      const midRot = (Math.random() * 2 - 1) * 35;
      const endRot = (Math.random() * 2 - 1) * 24;

      const anim = img.animate(
        [
          {
            transform: `translate3d(${c.x}px, ${c.y}px, 0) translate(-50%, -50%) scale(0.22) rotate(${startRot}deg)`,
            opacity: 0.7,
          },
          {
            transform: `translate3d(${targetX.toFixed(0)}px, ${targetY.toFixed(0)}px, 0) translate(-50%, -50%) scale(${(peakScale * 0.45).toFixed(2)}) rotate(${midRot}deg)`,
            opacity: 1,
            offset: 0.48,
          },
          {
            transform: `translate3d(${(targetX * 0.55 + vw * 0.225).toFixed(0)}px, ${(targetY * 0.55 + vh * 0.225).toFixed(0)}px, 0) translate(-50%, -50%) scale(${peakScale.toFixed(2)}) rotate(${endRot}deg)`,
            opacity: 1,
          },
        ],
        {
          duration,
          delay,
          easing: "cubic-bezier(0.22, 0.85, 0.35, 1)",
          fill: "forwards",
        }
      );
      activeAnims.push(anim);
    };

    // Wave 1: 20 crabs burst simultaneously from all 4 corners
    playSfx("bahaha", { rate: 1.02 });
    for (let i = 0; i < 20; i++) {
      const burstDelay = Math.floor(i / 4) * 55 + Math.round(Math.random() * 25);
      spawnCornerCrab({
        cornerIdx: i,
        size: 130 + Math.round(Math.random() * 60),
        targetX: vw * (0.1 + Math.random() * 0.8),
        targetY: vh * (0.1 + Math.random() * 0.8),
        peakScale: 2.5 + Math.random() * 1.2,
        duration: 1220,
        delay: burstDelay,
        zIndex: 10 + i,
      });
      if (i % 4 === 0) {
        setTimeout(() => playSfx("pop", { rate: 0.85 + Math.random() * 0.45 }), burstDelay);
      }
    }

    await sleep(340);
    playSfx("scream2", { rate: 1.24 });
    shakeScreen(15, 520);

    // Wave 2: 28 bigger crabs flood from all 4 corners & swell to engulf the viewport
    for (let i = 0; i < 28; i++) {
      const burstDelay = Math.floor(i / 4) * 48 + Math.round(Math.random() * 20);
      spawnCornerCrab({
        cornerIdx: i + 1,
        size: 165 + Math.round(Math.random() * 80),
        targetX: vw * (0.05 + Math.random() * 0.9),
        targetY: vh * (0.05 + Math.random() * 0.9),
        peakScale: 3.8 + Math.random() * 2.0,
        duration: 1040,
        delay: burstDelay,
        zIndex: 30 + i,
      });
      if (i % 4 === 0) {
        setTimeout(() => playSfx("pop", { rate: 0.78 + Math.random() * 0.52, volScale: 1.15 }), burstDelay);
      }
    }

    // Center hero Ferris swells to colossal proportions before detonation
    const heroBlowup = heroImg.animate(
      [
        { transform: "scale(1) rotate(0deg)", filter: "brightness(1)" },
        { transform: "scale(2.8) rotate(-8deg)", filter: "brightness(1.3)", offset: 0.65 },
        { transform: "scale(5.4) rotate(8deg)", filter: "brightness(2.4)" },
      ],
      { duration: 960, easing: "cubic-bezier(0.55, 0.05, 0.85, 0.25)", fill: "forwards" }
    );
    activeAnims.push(heroBlowup);

    playSfx("boom", { rate: 0.88, volScale: 0.9 });
    setTimeout(() => playSfx("scream1", { rate: 0.82 }), 240);
    shakeScreen(22, 850);
    await sleep(920);

    // =========================================================================
    // ACT 5: 爆炸白屏 + 被打败死亡音效 -> 切换为桌面端排行榜 -> 淡出白屏
    // =========================================================================
    playSfx("kaboom", { rate: 1.0, volScale: 1.0 });
    playSfx("boom", { rate: 0.72, volScale: 0.95 });
    playSfx("down", { rate: 0.95, volScale: 1.0 });
    setTimeout(() => playSfx("aiyo", { rate: 0.92, volScale: 1.0 }), 140);
    shakeScreen(28, 420);

    shockwaveEl.classList.add("is-active");
    whiteoutEl.classList.add("is-flash");
    await sleep(220);

    // Under full whiteout cover: clear flung animations, clear swarm, switch to Desktop board
    for (const anim of activeAnims) {
      try { anim.cancel(); } catch {}
    }
    activeAnims.length = 0;

    for (const [el, prev] of restoredText) {
      if (el.isConnected) el.textContent = prev;
    }
    for (const [el, prev] of restoredStyle) {
      if (!el.isConnected) continue;
      if (prev === null) el.removeAttribute("style");
      else el.setAttribute("style", prev);
    }

    swarmEl.innerHTML = "";
    heroWrap.style.display = "none";
    dimEl.classList.remove("is-visible");
    shockwaveEl.classList.remove("is-active");

    if (typeof onExplodeToDesktop === "function") {
      await onExplodeToDesktop();
    }
    await sleep(220);

    // Fade whiteout smoothly to reveal the clean Desktop leaderboard
    whiteoutEl.classList.add("is-fadeout");
    await sleep(760);
  } finally {
    for (const anim of activeAnims) {
      try { anim.cancel(); } catch {}
    }
    clearShakeTargets();
    document.body.style.transform = "";
    document.documentElement.style.overflow = prevOverflow;
    document.body.style.overflow = prevBodyOverflow;
    stage?.remove();
    easterRunning = false;
  }
}
