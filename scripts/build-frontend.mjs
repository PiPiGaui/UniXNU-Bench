#!/usr/bin/env node
/**
 * Reproducible deploy-time frontend build for UniXNU-Bench (BSD-2-Clause-Patent).
 *
 * Keeps readable open-source files under frontend/ untouched while producing a
 * bundled, minified/mangled, content-hashed dist/frontend/ bundle with real
 * SHA-384 Subresource Integrity (SRI) attributes and zero inline scripts.
 *
 * Requirements: esbuild (required), terser (optional second-pass mangling).
 * Override tool directory via BUILD_NODE_MODULES=/path/to/node_modules.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SRC_DIR = path.join(ROOT, "frontend");
const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const OUT_DIR = path.resolve(outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : path.join(ROOT, "dist", "frontend"));

const require = createRequire(import.meta.url);

function loadTool(name, optional = false) {
  const candidates = [];
  if (process.env.BUILD_NODE_MODULES) {
    candidates.push(path.join(process.env.BUILD_NODE_MODULES, name));
  }
  candidates.push(path.join(ROOT, "node_modules", name));
  candidates.push(name);
  for (const cand of candidates) {
    try {
      return require(cand);
    } catch {
      // try next
    }
  }
  if (!optional) {
    throw new Error(`Missing required build tool "${name}". Install via: npm install --no-save esbuild terser`);
  }
  return null;
}

function sha256Short(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex").slice(0, 12);
}

function sha384Sri(buf) {
  return `sha384-${crypto.createHash("sha384").update(buf).digest("base64")}`;
}

function copyDir(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDir(s, d);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

async function runTerser(terser, code, isModule) {
  if (!terser) return code;
  const res = await terser.minify(code, {
    module: isModule,
    ecma: 2020,
    compress: {
      passes: 2,
      drop_debugger: true,
      pure_getters: false,
      unsafe_math: false,
    },
    mangle: {
      toplevel: true,
    },
    format: {
      comments: false,
      ascii_only: false,
    },
  });
  if (!res || typeof res.code !== "string") {
    throw new Error("Terser minification returned empty output");
  }
  return res.code;
}

async function main() {
  const esbuild = loadTool("esbuild");
  const terser = loadTool("terser", true);

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT_DIR, "js"), { recursive: true });
  fs.mkdirSync(path.join(OUT_DIR, "styles"), { recursive: true });

  // 1. Bundle & minify ES module app graph (preserves WORKER_SOURCE string verbatim for fair benchmark timing)
  const appBuild = await esbuild.build({
    entryPoints: [path.join(SRC_DIR, "js", "main.js")],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["es2020"],
    minify: true,
    treeShaking: true,
    legalComments: "none",
    sourcemap: false,
    write: false,
    charset: "utf8",
  });
  let appCode = appBuild.outputFiles[0].text;
  appCode = await runTerser(terser, appCode, true);
  const appBuf = Buffer.from(appCode, "utf8");
  const appFile = `app.${sha256Short(appBuf)}.js`;
  const appSri = sha384Sri(appBuf);
  fs.writeFileSync(path.join(OUT_DIR, "js", appFile), appBuf);

  // 2. Minify synchronous theme bootstrapper (keeps zero inline <script> for strict CSP)
  const themeSrc = fs.readFileSync(path.join(SRC_DIR, "js", "theme-init.js"), "utf8");
  const themeTransformed = await esbuild.transform(themeSrc, {
    loader: "js",
    target: ["es2020"],
    minify: true,
    legalComments: "none",
    charset: "utf8",
  });
  const themeCode = await runTerser(terser, themeTransformed.code, false);
  const themeBuf = Buffer.from(themeCode, "utf8");
  const themeFile = `theme-init.${sha256Short(themeBuf)}.js`;
  const themeSri = sha384Sri(themeBuf);
  fs.writeFileSync(path.join(OUT_DIR, "js", themeFile), themeBuf);

  // 3. Concatenate & minify CSS in exact cascade order
  const cssParts = ["tokens.css", "layout.css", "components.css"].map((name) =>
    fs.readFileSync(path.join(SRC_DIR, "styles", name), "utf8")
  );
  const cssMin = await esbuild.transform(cssParts.join("\n"), {
    loader: "css",
    minify: true,
    legalComments: "none",
    charset: "utf8",
  });
  const cssBuf = Buffer.from(cssMin.code, "utf8");
  const cssFile = `app.${sha256Short(cssBuf)}.css`;
  const cssSri = sha384Sri(cssBuf);
  fs.writeFileSync(path.join(OUT_DIR, "styles", cssFile), cssBuf);

  // 4. Copy static media assets verbatim
  copyDir(path.join(SRC_DIR, "assets"), path.join(OUT_DIR, "assets"));

  // 5. Rewrite index.html with content-hashed assets & SHA-384 SRI integrity tags
  let html = fs.readFileSync(path.join(SRC_DIR, "index.html"), "utf8");

  const themeTagRe = /<script\s+src="js\/theme-init\.js"\s*><\/script>/;
  if (!themeTagRe.test(html)) {
    throw new Error("Could not find theme-init.js script tag in frontend/index.html");
  }
  html = html.replace(
    themeTagRe,
    `<script src="js/${themeFile}" integrity="${themeSri}" crossorigin="anonymous"></script>`
  );

  const cssBlockRe =
    /<link\s+rel="stylesheet"\s+href="styles\/tokens\.css"\s*\/>\s*<link\s+rel="stylesheet"\s+href="styles\/layout\.css"\s*\/>\s*<link\s+rel="stylesheet"\s+href="styles\/components\.css"\s*\/>/;
  if (!cssBlockRe.test(html)) {
    throw new Error("Could not find CSS link block in frontend/index.html");
  }
  html = html.replace(
    cssBlockRe,
    `<link rel="stylesheet" href="styles/${cssFile}" integrity="${cssSri}" crossorigin="anonymous" />`
  );

  const mainTagRe = /<script\s+type="module"\s+src="js\/main\.js"\s*><\/script>/;
  if (!mainTagRe.test(html)) {
    throw new Error("Could not find main.js module script tag in frontend/index.html");
  }
  html = html.replace(
    mainTagRe,
    `<script type="module" src="js/${appFile}" integrity="${appSri}" crossorigin="anonymous"></script>`
  );

  fs.writeFileSync(path.join(OUT_DIR, "index.html"), html, "utf8");

  // 6. Emit build manifest for deploy verification
  const manifest = {
    built_at: new Date().toISOString(),
    terser_applied: Boolean(terser),
    files: {
      [`js/${appFile}`]: { bytes: appBuf.length, integrity: appSri },
      [`js/${themeFile}`]: { bytes: themeBuf.length, integrity: themeSri },
      [`styles/${cssFile}`]: { bytes: cssBuf.length, integrity: cssSri },
    },
  };
  fs.writeFileSync(path.join(OUT_DIR, "build-manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");

  console.log(
    `Built frontend -> ${OUT_DIR}\n` +
      `  js/${appFile} (${appBuf.length} B) ${appSri}\n` +
      `  js/${themeFile} (${themeBuf.length} B) ${themeSri}\n` +
      `  styles/${cssFile} (${cssBuf.length} B) ${cssSri}\n` +
      `  terser_applied=${Boolean(terser)}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
