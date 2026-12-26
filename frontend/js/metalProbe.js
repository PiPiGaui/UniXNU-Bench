/**
 * Live Metal / GPU Feature Compatibility Probe (BSD-2-Clause-Patent).
 *
 * Runs 36 real runtime checks across WebGL2, WebGL1 & WebGPU pipelines (which Safari/WebKit
 * maps directly onto Metal on macOS, iPadOS, iOS, and UniXNU). Rather than trusting
 * extension strings alone, critical features compile shaders, render to offscreen
 * FBOs, execute compute shaders, and read back pixels/buffers to catch broken,
 * stubbed, or channel-swapped GPU drivers (e.g., early AdrenoMetal bring-up).
 */

function makeCheck(id, group, zh, en, status, detail = "") {
  // status: "pass" | "compat" | "fail" | "unsupported"
  return { id, group, zh, en, status, detail: String(detail || "").slice(0, 240) };
}

function compileProgram(gl, vsSrc, fsSrc, varyings = null) {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  gl.shaderSource(vs, vsSrc);
  gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
    const err = gl.getShaderInfoLog(vs) || "VS compile failed";
    gl.deleteShader(vs);
    return { program: null, error: err.trim().split("\n")[0] };
  }
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  gl.shaderSource(fs, fsSrc);
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
    const err = gl.getShaderInfoLog(fs) || "FS compile failed";
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return { program: null, error: err.trim().split("\n")[0] };
  }
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  if (varyings && varyings.length) {
    gl.transformFeedbackVaryings(prog, varyings, gl.INTERLEAVED_ATTRIBS);
  }
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const err = gl.getProgramInfoLog(prog) || "Link failed";
    gl.deleteProgram(prog);
    return { program: null, error: err.trim().split("\n")[0] };
  }
  return { program: prog, error: "" };
}

function createQuadVao(gl) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  return { vao, buf };
}

function withTimeout(promise, ms, label) {
  let timer = 0;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timeout`)), ms);
    }),
  ]);
}

function probeWebGL1LegacyCheck() {
  // 26. WebGL 1.0 (GLSL ES 1.00) legacy shader translation -> Metal
  let canvas = null;
  let gl = null;
  try {
    canvas = document.createElement("canvas");
    canvas.width = 16;
    canvas.height = 16;
    gl = canvas.getContext("webgl", { antialias: false, preserveDrawingBuffer: false });
    if (!gl) {
      return makeCheck("glsl_es1_legacy", "translate", "WebGL1 GLSL ES 1.00 转译", "GLSL ES 1.00 (WebGL1)", "unsupported", "WebGL1 unavailable");
    }
    const vs = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(vs, `
      attribute vec2 aPos;
      varying vec2 vUv;
      void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }
    `);
    gl.compileShader(vs);
    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(fs, `
      precision mediump float;
      varying vec2 vUv;
      uniform sampler2D uTex;
      void main() { gl_FragColor = texture2D(uTex, vUv); }
    `);
    gl.compileShader(fs);
    if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS) || !gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      return makeCheck("glsl_es1_legacy", "translate", "WebGL1 GLSL ES 1.00 转译", "GLSL ES 1.00 (WebGL1)", "fail", "ES1 compile failed");
    }
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      return makeCheck("glsl_es1_legacy", "translate", "WebGL1 GLSL ES 1.00 转译", "GLSL ES 1.00 (WebGL1)", "fail", "ES1 link failed");
    }
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([42, 180, 220, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.viewport(0, 0, 16, 16);
    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(gl.getUniformLocation(prog, "uTex"), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const p = new Uint8Array(4);
    gl.readPixels(8, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
    gl.deleteBuffer(buf);
    gl.deleteTexture(tex);
    gl.deleteProgram(prog);
    const ok = Math.abs(p[0] - 42) <= 4 && Math.abs(p[1] - 180) <= 4 && Math.abs(p[2] - 220) <= 4;
    return makeCheck("glsl_es1_legacy", "translate", "WebGL1 GLSL ES 1.00 转译", "GLSL ES 1.00 (WebGL1)", ok ? "pass" : "fail", ok ? "ES1 tex2D OK" : `got ${p[0]},${p[1]},${p[2]}`);
  } catch (e) {
    return makeCheck("glsl_es1_legacy", "translate", "WebGL1 GLSL ES 1.00 转译", "GLSL ES 1.00 (WebGL1)", "fail", e?.message || "ES1 error");
  } finally {
    try { gl?.getExtension("WEBGL_lose_context")?.loseContext(); } catch {}
  }
}

function probeWebGLChecks() {
  const checks = [];
  let renderer = "";
  let vendor = "";
  let canvas = null;
  let gl = null;

  try {
    canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    gl = canvas.getContext("webgl2", {
      antialias: false,
      depth: true,
      stencil: true,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
  } catch (e) {
    checks.push(makeCheck("webgl2_context", "core", "WebGL2 渲染上下文", "WebGL2 Context", "fail", e?.message || "init error"));
    return { checks, renderer, vendor, extCount: 0 };
  }

  if (!gl) {
    checks.push(makeCheck("webgl2_context", "core", "WebGL2 渲染上下文", "WebGL2 Context", "fail", "WebGL2 unavailable"));
    return { checks, renderer, vendor, extCount: 0 };
  }

  let quad = null;
  try {
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    renderer = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) || "");
    vendor = String(dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR) || "");
    const exts = gl.getSupportedExtensions() || [];
    const extSet = new Set(exts);
    const hasExt = (name) => extSet.has(name) && Boolean(gl.getExtension(name));

    // 1. WebGL2 context + basic draw/readback
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, 16, 16);
    gl.clearColor(0.2, 0.4, 0.8, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const pxBase = new Uint8Array(4);
    gl.readPixels(8, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pxBase);
    const ctxOk = pxBase[0] > 30 && pxBase[1] > 80 && pxBase[2] > 180 && pxBase[3] === 255;
    checks.push(makeCheck("webgl2_context", "core", "WebGL2 上下文与回读", "WebGL2 Context & Readback", ctxOk ? "pass" : "fail", `RGBA(${pxBase[0]},${pxBase[1]},${pxBase[2]},${pxBase[3]})`));

    // 2. Hardware acceleration check (not software rasterizer)
    const rLow = renderer.toLowerCase();
    const isSoft = /(swiftshader|llvmpipe|softpipe|software|microsoft basic render|paravirt)/.test(rLow);
    checks.push(makeCheck("hw_accelerated", "core", "硬件 GPU 加速（非软件光栅）", "Hardware Acceleration", isSoft ? "fail" : "pass", isSoft ? renderer : (renderer || "HW GPU")));

    // 3. Metal backend routing check
    let metalStatus = "compat";
    let metalDetail = renderer || "Non-Metal backend";
    if (/(angle.*metal|agxmetal|nativeadrenometal|nativemetal|baldurnativemetal|apple gpu)/i.test(renderer)) {
      metalStatus = "pass";
      metalDetail = renderer.includes("Native") ? "NativeMetal" : (renderer.includes("ANGLE") ? "ANGLE Metal" : renderer);
    } else if (isSoft || !renderer) {
      metalStatus = "fail";
    } else if (/direct3d11|d3d11/i.test(renderer)) {
      metalDetail = "Direct3D 11";
    } else if (/vulkan/i.test(renderer)) {
      metalDetail = "Vulkan";
    } else if (/opengl/i.test(renderer)) {
      metalDetail = "OpenGL";
    }
    checks.push(makeCheck("metal_backend", "core", "Metal 渲染后端路由", "Metal Backend Routing", metalStatus, metalDetail));

    // Shared offscreen RGBA8 FBO helper
    const makeRgba8Fbo = (w = 16, h = 16) => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { tex, fb, destroy: () => { gl.deleteFramebuffer(fb); gl.deleteTexture(tex); } };
    };

    quad = createQuadVao(gl);
    const basicVS = `#version 300 es
      layout(location=0) in vec2 aPos;
      void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

    // 4. Channel order RGBA vs BGRA swap check
    const chFbo = makeRgba8Fbo(8, 8);
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, chFbo.fb);
      gl.viewport(0, 0, 8, 8);
      gl.clearColor(1.0, 64 / 255, 16 / 255, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const p = new Uint8Array(4);
      gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
      const ok = p[0] >= 250 && Math.abs(p[1] - 64) <= 3 && Math.abs(p[2] - 16) <= 3 && p[3] >= 250;
      const swapped = p[2] >= 250 && p[0] <= 24;
      checks.push(makeCheck(
        "channel_order_rgba",
        "color",
        "RGBA 通道顺序（防 BGRA 反色）",
        "RGBA Channel Order",
        ok ? "pass" : "fail",
        swapped ? `BGRA swap R=${p[0]} B=${p[2]}` : `R=${p[0]} G=${p[1]} B=${p[2]} A=${p[3]}`
      ));
    } finally {
      chFbo.destroy();
    }

    // 5. Shader highp float precision check (IEEE 24-bit mantissa boundary)
    const hpFbo = makeRgba8Fbo(8, 8);
    try {
      const { program, error } = compileProgram(gl, basicVS, `#version 300 es
        precision highp float;
        out vec4 fragColor;
        void main() {
          float a = 16777215.0;
          float b = a + 1.0;
          float d = b - a; // 1.0 in IEEE FP32, 0.0 if demoted to FP16/mediump
          float e = sin(1.0) * sin(1.0) + cos(1.0) * cos(1.0);
          fragColor = vec4(d, clamp(e - 0.5, 0.0, 1.0), 0.25, 1.0);
        }`);
      if (!program) {
        checks.push(makeCheck("shader_highp_float", "shader", "highp FP32 片元精度", "highp FP32 Precision", "fail", error));
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, hpFbo.fb);
        gl.viewport(0, 0, 8, 8);
        gl.useProgram(program);
        gl.bindVertexArray(quad.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const p = new Uint8Array(4);
        gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
        gl.deleteProgram(program);
        const ok = p[0] >= 250 && Math.abs(p[1] - 128) <= 6;
        const fPrec = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
        checks.push(makeCheck("shader_highp_float", "shader", "highp FP32 片元精度", "highp FP32 Precision", ok ? "pass" : "fail", `bits=${fPrec?.precision ?? "?"} R=${p[0]}`));
      }
    } finally {
      hpFbo.destroy();
    }

    // 6. Shader highp uint32 bitwise ops
    const intFbo = makeRgba8Fbo(8, 8);
    try {
      const { program, error } = compileProgram(gl, basicVS, `#version 300 es
        precision highp float;
        precision highp int;
        out vec4 fragColor;
        void main() {
          uint x = 0x12345678u ^ 0x0f0f0f0fu; // 0x1d3b5977
          uint r = (x >> 24) & 0xffu; // 29
          uint g = (x >> 16) & 0xffu; // 59
          uint b = (x >> 8) & 0xffu;  // 89
          uint a = x & 0xffu;         // 119
          fragColor = vec4(float(r)/255.0, float(g)/255.0, float(b)/255.0, float(a)/255.0);
        }`);
      if (!program) {
        checks.push(makeCheck("shader_highp_int32", "shader", "highp UInt32 位运算", "highp UInt32 Bitwise", "fail", error));
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, intFbo.fb);
        gl.viewport(0, 0, 8, 8);
        gl.useProgram(program);
        gl.bindVertexArray(quad.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const p = new Uint8Array(4);
        gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
        gl.deleteProgram(program);
        const ok = Math.abs(p[0] - 29) <= 2 && Math.abs(p[1] - 59) <= 2 && Math.abs(p[2] - 89) <= 2 && Math.abs(p[3] - 119) <= 2;
        checks.push(makeCheck("shader_highp_int32", "shader", "highp UInt32 位运算", "highp UInt32 Bitwise", ok ? "pass" : "fail", ok ? "0x1D3B5977 verified" : `got ${p[0]},${p[1]},${p[2]},${p[3]}`));
      }
    } finally {
      intFbo.destroy();
    }

    // 7. Derivatives dFdx/dFdy + textureLod
    const drvFbo = makeRgba8Fbo(16, 16);
    const sampleTex = gl.createTexture();
    try {
      gl.bindTexture(gl.TEXTURE_2D, sampleTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 2, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([
        255, 0, 0, 255,  0, 255, 0, 255,
        0, 0, 255, 255,  255, 255, 0, 255,
      ]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.generateMipmap(gl.TEXTURE_2D);

      const { program, error } = compileProgram(gl, basicVS, `#version 300 es
        precision highp float;
        uniform sampler2D uTex;
        out vec4 fragColor;
        void main() {
          vec2 uv = gl_FragCoord.xy / 16.0;
          float dx = dFdx(uv.x) * 16.0; // ~1.0
          float dy = dFdy(uv.y) * 16.0; // ~1.0
          vec3 s = textureLod(uTex, vec2(0.25, 0.25), 0.0).rgb;
          fragColor = vec4(clamp(dx, 0.0, 1.0), clamp(dy, 0.0, 1.0), s.r, 1.0);
        }`);
      if (!program) {
        checks.push(makeCheck("shader_derivatives", "shader", "dFdx/dFdy 导数与 textureLod", "Derivatives & textureLod", "fail", error));
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, drvFbo.fb);
        gl.viewport(0, 0, 16, 16);
        gl.useProgram(program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, sampleTex);
        gl.uniform1i(gl.getUniformLocation(program, "uTex"), 0);
        gl.bindVertexArray(quad.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const p = new Uint8Array(4);
        gl.readPixels(8, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
        gl.deleteProgram(program);
        const ok = p[0] >= 220 && p[1] >= 220 && p[2] >= 240;
        checks.push(makeCheck("shader_derivatives", "shader", "dFdx/dFdy 导数与 textureLod", "Derivatives & textureLod", ok ? "pass" : "fail", `R=${p[0]} G=${p[1]} B=${p[2]}`));
      }
    } finally {
      gl.deleteTexture(sampleTex);
      drvFbo.destroy();
    }

    // 8. VAO + Instanced Drawing (gl_InstanceID)
    const instFbo = makeRgba8Fbo(16, 4);
    try {
      const { program, error } = compileProgram(gl, `#version 300 es
        layout(location=0) in vec2 aPos;
        flat out int vId;
        void main() {
          float x0 = -1.0 + float(gl_InstanceID) * 0.5;
          float x = x0 + (aPos.x * 0.5 + 0.5) * 0.5;
          vId = gl_InstanceID;
          gl_Position = vec4(x, aPos.y, 0.0, 1.0);
        }`, `#version 300 es
        precision highp float;
        flat in int vId;
        out vec4 fragColor;
        void main() {
          fragColor = vec4(float(vId + 1) * 0.25, 0.5, 1.0, 1.0);
        }`);
      if (!program) {
        checks.push(makeCheck("vao_instancing", "shader", "VAO 与实例化绘制", "VAO & Instanced Draw", "fail", error));
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, instFbo.fb);
        gl.viewport(0, 0, 16, 4);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(program);
        gl.bindVertexArray(quad.vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 4);
        const px = new Uint8Array(16 * 4);
        gl.readPixels(0, 2, 16, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        gl.deleteProgram(program);
        const hits = [px[2 * 4], px[6 * 4], px[10 * 4], px[14 * 4]];
        const ok = Math.abs(hits[0] - 64) <= 6 && Math.abs(hits[1] - 128) <= 6 && Math.abs(hits[2] - 191) <= 6 && hits[3] >= 248;
        checks.push(makeCheck("vao_instancing", "shader", "VAO 与实例化绘制", "VAO & Instanced Draw", ok ? "pass" : "fail", `4 inst: ${hits.join("/")}`));
      }
    } finally {
      instFbo.destroy();
    }

    // 9. Uniform Buffer Object (UBO std140)
    const uboFbo = makeRgba8Fbo(8, 8);
    const ubo = gl.createBuffer();
    try {
      const { program, error } = compileProgram(gl, basicVS, `#version 300 es
        precision highp float;
        layout(std140) uniform Params { vec4 uColor; };
        out vec4 fragColor;
        void main() { fragColor = uColor; }`);
      if (!program) {
        checks.push(makeCheck("ubo_std140", "shader", "UBO 常量缓冲 (std140)", "UBO (std140)", "fail", error));
      } else {
        const blkIdx = gl.getUniformBlockIndex(program, "Params");
        gl.uniformBlockBinding(program, blkIdx, 0);
        gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
        gl.bufferData(gl.UNIFORM_BUFFER, new Float32Array([0.2, 0.6, 0.9, 1.0]), gl.STATIC_DRAW);
        gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, ubo);
        gl.bindFramebuffer(gl.FRAMEBUFFER, uboFbo.fb);
        gl.viewport(0, 0, 8, 8);
        gl.useProgram(program);
        gl.bindVertexArray(quad.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const p = new Uint8Array(4);
        gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
        gl.deleteProgram(program);
        const ok = Math.abs(p[0] - 51) <= 4 && Math.abs(p[1] - 153) <= 4 && Math.abs(p[2] - 230) <= 4;
        checks.push(makeCheck("ubo_std140", "shader", "UBO 常量缓冲 (std140)", "UBO (std140)", ok ? "pass" : "fail", `R=${p[0]} G=${p[1]} B=${p[2]}`));
      }
    } finally {
      gl.deleteBuffer(ubo);
      uboFbo.destroy();
    }

    // 10. MRT (4 color attachments simultaneously)
    const maxAtt = gl.getParameter(gl.MAX_COLOR_ATTACHMENTS) || 1;
    const maxDrawBufs = gl.getParameter(gl.MAX_DRAW_BUFFERS) || 1;
    const mrts = [];
    const mrtFb = gl.createFramebuffer();
    try {
      const attCount = Math.min(4, maxAtt, maxDrawBufs);
      gl.bindFramebuffer(gl.FRAMEBUFFER, mrtFb);
      for (let i = 0; i < attCount; i++) {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 8, 8, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0);
        mrts.push(t);
      }
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      const { program, error } = compileProgram(gl, basicVS, `#version 300 es
        precision highp float;
        layout(location=0) out vec4 c0;
        layout(location=1) out vec4 c1;
        layout(location=2) out vec4 c2;
        layout(location=3) out vec4 c3;
        void main() {
          c0 = vec4(1.0, 0.0, 0.0, 1.0);
          c1 = vec4(0.0, 1.0, 0.0, 1.0);
          c2 = vec4(0.0, 0.0, 1.0, 1.0);
          c3 = vec4(1.0, 1.0, 0.0, 1.0);
        }`);
      if (attCount < 4 || !complete || !program) {
        if (program) gl.deleteProgram(program);
        checks.push(makeCheck("mrt_4_attachments", "shader", "MRT 4 路多渲染目标", "MRT (4 Attachments)", "fail", error || `att=${attCount} complete=${complete}`));
      } else {
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2, gl.COLOR_ATTACHMENT3]);
        gl.viewport(0, 0, 8, 8);
        gl.useProgram(program);
        gl.bindVertexArray(quad.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const results = [];
        for (let i = 0; i < 4; i++) {
          gl.readBuffer(gl.COLOR_ATTACHMENT0 + i);
          const p = new Uint8Array(4);
          gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
          results.push(p);
        }
        gl.deleteProgram(program);
        const ok =
          results[0][0] > 240 && results[0][1] < 15 &&
          results[1][1] > 240 && results[1][0] < 15 &&
          results[2][2] > 240 && results[2][0] < 15 &&
          results[3][0] > 240 && results[3][1] > 240 && results[3][2] < 15;
        checks.push(makeCheck("mrt_4_attachments", "shader", "MRT 4 路多渲染目标", "MRT (4 Attachments)", ok ? "pass" : "fail", ok ? `4/4 OK (max ${maxAtt})` : "Attachment mismatch"));
      }
    } finally {
      gl.deleteFramebuffer(mrtFb);
      mrts.forEach((t) => gl.deleteTexture(t));
    }

    // 11. Transform Feedback (VS buffer writeback)
    const tfObj = gl.createTransformFeedback();
    const tfBuf = gl.createBuffer();
    try {
      const { program, error } = compileProgram(
        gl,
        `#version 300 es
         layout(location=0) in vec2 aPos;
         out float vOut;
         void main() { vOut = aPos.x * 3.0 + aPos.y * 5.0; gl_Position = vec4(aPos, 0.0, 1.0); }`,
        `#version 300 es
         precision highp float;
         out vec4 fragColor;
         void main() { fragColor = vec4(1.0); }`,
        ["vOut"]
      );
      if (!program) {
        checks.push(makeCheck("transform_feedback", "shader", "Transform Feedback 顶点写出", "Transform Feedback", "fail", error));
      } else {
        gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, tfBuf);
        gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, 16, gl.DYNAMIC_READ);
        gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, null);
        gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tfObj);
        gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, tfBuf);
        gl.useProgram(program);
        gl.bindVertexArray(quad.vao);
        gl.enable(gl.RASTERIZER_DISCARD);
        gl.beginTransformFeedback(gl.POINTS);
        gl.drawArrays(gl.POINTS, 0, 4);
        gl.endTransformFeedback();
        gl.disable(gl.RASTERIZER_DISCARD);
        gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
        gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
        const out = new Float32Array(4);
        gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, tfBuf);
        gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, out);
        gl.deleteProgram(program);
        const exp = [-8, -2, 2, 8];
        const ok = exp.every((v, idx) => Math.abs(out[idx] - v) < 0.01);
        checks.push(makeCheck("transform_feedback", "shader", "Transform Feedback 顶点写出", "Transform Feedback", ok ? "pass" : "fail", ok ? `[${exp.join(",")}] OK` : `got [${Array.from(out).map((n) => n.toFixed(1)).join(",")}]`));
      }
    } catch (e) {
      checks.push(makeCheck("transform_feedback", "shader", "Transform Feedback 顶点写出", "Transform Feedback", "fail", e?.message || "TF error"));
    } finally {
      gl.deleteBuffer(tfBuf);
      gl.deleteTransformFeedback(tfObj);
    }

    const hasColorFloat = hasExt("EXT_color_buffer_float");
    const hasColorHalf = hasExt("EXT_color_buffer_half_float") || hasColorFloat;
    const hasFloatLinear = hasExt("OES_texture_float_linear");

    // 12. RGBA16F render target + render + sample verification
    if (!hasColorHalf) {
      checks.push(makeCheck("fbo_rgba16f", "color", "RGBA16F 半浮点渲染目标", "RGBA16F Render Target", "unsupported", "No half-float ext"));
    } else {
      const fbo16 = gl.createFramebuffer();
      const tex16 = gl.createTexture();
      const dst8 = makeRgba8Fbo(8, 8);
      try {
        gl.bindTexture(gl.TEXTURE_2D, tex16);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 8, 8, 0, gl.RGBA, gl.HALF_FLOAT, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo16);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex16, 0);
        const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        if (!complete) {
          checks.push(makeCheck("fbo_rgba16f", "color", "RGBA16F 半浮点渲染目标", "RGBA16F Render Target", "fail", "FBO incomplete"));
        } else {
          gl.viewport(0, 0, 8, 8);
          gl.clearColor(2.0, 0.5, 0.25, 1.0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          const { program } = compileProgram(gl, basicVS, `#version 300 es
            precision highp float;
            uniform sampler2D uTex;
            out vec4 fragColor;
            void main() {
              vec4 v = texelFetch(uTex, ivec2(2, 2), 0);
              fragColor = vec4(v.r * 0.4, v.g, v.b, 1.0); // HDR 2.0 -> 0.8
            }`);
          if (!program) {
            checks.push(makeCheck("fbo_rgba16f", "color", "RGBA16F 半浮点渲染目标", "RGBA16F Render Target", "fail", "Sample shader failed"));
          } else {
            gl.bindFramebuffer(gl.FRAMEBUFFER, dst8.fb);
            gl.useProgram(program);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, tex16);
            gl.uniform1i(gl.getUniformLocation(program, "uTex"), 0);
            gl.bindVertexArray(quad.vao);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            const p = new Uint8Array(4);
            gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
            gl.deleteProgram(program);
            const ok = Math.abs(p[0] - 204) <= 8 && Math.abs(p[1] - 128) <= 8 && Math.abs(p[2] - 64) <= 8;
            checks.push(makeCheck("fbo_rgba16f", "color", "RGBA16F 半浮点渲染目标", "RGBA16F Render Target", ok ? "pass" : "fail", ok ? "HDR 2.0 preserved" : `got ${p[0]},${p[1]},${p[2]}`));
          }
        }
      } finally {
        gl.deleteFramebuffer(fbo16);
        gl.deleteTexture(tex16);
        dst8.destroy();
      }
    }

    // 13. RGBA32F render target + FLOAT readback
    if (!hasColorFloat) {
      checks.push(makeCheck("fbo_rgba32f", "color", "RGBA32F 全浮点渲染目标", "RGBA32F Render Target", "unsupported", "No EXT_color_buffer_float"));
    } else {
      const fbo32 = gl.createFramebuffer();
      const tex32 = gl.createTexture();
      try {
        gl.bindTexture(gl.TEXTURE_2D, tex32);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 8, 8, 0, gl.RGBA, gl.FLOAT, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo32);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex32, 0);
        const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        if (!complete) {
          checks.push(makeCheck("fbo_rgba32f", "color", "RGBA32F 全浮点渲染目标", "RGBA32F Render Target", "fail", "FBO incomplete"));
        } else {
          gl.viewport(0, 0, 8, 8);
          gl.clearColor(3.25, -1.5, 12.75, 1.0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          const pf = new Float32Array(4);
          gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.FLOAT, pf);
          const ok = Math.abs(pf[0] - 3.25) < 0.01 && Math.abs(pf[1] + 1.5) < 0.01 && Math.abs(pf[2] - 12.75) < 0.01;
          checks.push(makeCheck("fbo_rgba32f", "color", "RGBA32F 全浮点渲染目标", "RGBA32F Render Target", ok ? "pass" : "fail", ok ? "FP32 R/W OK" : `got ${pf[0]},${pf[1]},${pf[2]}`));
        }
      } catch (e) {
        checks.push(makeCheck("fbo_rgba32f", "color", "RGBA32F 全浮点渲染目标", "RGBA32F Render Target", "fail", e?.message || "FP32 error"));
      } finally {
        gl.deleteFramebuffer(fbo32);
        gl.deleteTexture(tex32);
      }
    }

    // 14. Float32 linear filtering (OES_texture_float_linear)
    if (!hasFloatLinear) {
      checks.push(makeCheck("float32_linear", "color", "FP32 纹理线性过滤", "FP32 Linear Filtering", "unsupported", "No OES_texture_float_linear"));
    } else {
      const fTex = gl.createTexture();
      const dst8 = makeRgba8Fbo(8, 8);
      try {
        gl.bindTexture(gl.TEXTURE_2D, fTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 2, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array([
          0, 0, 0, 1,  1, 0, 0, 1,
        ]));
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        const { program } = compileProgram(gl, basicVS, `#version 300 es
          precision highp float;
          uniform sampler2D uTex;
          out vec4 fragColor;
          void main() { fragColor = texture(uTex, vec2(0.5, 0.5)); }`);
        if (!program) {
          checks.push(makeCheck("float32_linear", "color", "FP32 纹理线性过滤", "FP32 Linear Filtering", "fail", "Shader failed"));
        } else {
          gl.bindFramebuffer(gl.FRAMEBUFFER, dst8.fb);
          gl.viewport(0, 0, 8, 8);
          gl.useProgram(program);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, fTex);
          gl.uniform1i(gl.getUniformLocation(program, "uTex"), 0);
          gl.bindVertexArray(quad.vao);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          const p = new Uint8Array(4);
          gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
          gl.deleteProgram(program);
          const ok = Math.abs(p[0] - 128) <= 8;
          checks.push(makeCheck("float32_linear", "color", "FP32 纹理线性过滤", "FP32 Linear Filtering", ok ? "pass" : "fail", `interp R=${p[0]}`));
        }
      } finally {
        gl.deleteTexture(fTex);
        dst8.destroy();
      }
    }

    // 15. HDR R11F_G11F_B10F / RGB10_A2 render target
    const hdrFb = gl.createFramebuffer();
    const hdrRb = gl.createRenderbuffer();
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, hdrFb);
      gl.bindRenderbuffer(gl.RENDERBUFFER, hdrRb);
      let fmtLabel = "";
      if (hasColorFloat) {
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.R11F_G11F_B10F, 8, 8);
        fmtLabel = "R11F_G11F_B10F";
      } else {
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGB10_A2, 8, 8);
        fmtLabel = "RGB10_A2";
      }
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, hdrRb);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      checks.push(makeCheck("fbo_hdr", "color", "HDR 打包格式缓冲 (R11G11B10F/10b)", "HDR Packed RT", ok ? "pass" : "fail", ok ? `${fmtLabel} complete` : `${fmtLabel} incomplete`));
    } finally {
      gl.deleteFramebuffer(hdrFb);
      gl.deleteRenderbuffer(hdrRb);
    }

    // 16. sRGB8_Alpha8 framebuffer linear-to-sRGB encode check
    const srgbFb = gl.createFramebuffer();
    const srgbTex = gl.createTexture();
    try {
      gl.bindTexture(gl.TEXTURE_2D, srgbTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, 8, 8, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, srgbFb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, srgbTex, 0);
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      if (!complete) {
        checks.push(makeCheck("srgb_framebuffer", "color", "sRGB 色彩空间帧缓冲", "sRGB Framebuffer", "fail", "FBO incomplete"));
      } else {
        const { program } = compileProgram(gl, basicVS, `#version 300 es
          precision highp float;
          out vec4 fragColor;
          void main() { fragColor = vec4(0.214, 0.214, 0.214, 1.0); }`); // ~0.5 / 127 in sRGB
        if (!program) {
          checks.push(makeCheck("srgb_framebuffer", "color", "sRGB 色彩空间帧缓冲", "sRGB Framebuffer", "fail", "Shader failed"));
        } else {
          gl.viewport(0, 0, 8, 8);
          gl.useProgram(program);
          gl.bindVertexArray(quad.vao);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          const p = new Uint8Array(4);
          gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
          gl.deleteProgram(program);
          const ok = p[0] >= 118 && p[0] <= 138;
          checks.push(makeCheck("srgb_framebuffer", "color", "sRGB 色彩空间帧缓冲", "sRGB Framebuffer", ok ? "pass" : "fail", ok ? `0.214->${p[0]} sRGB` : `got ${p[0]} (linear?)`));
        }
      }
    } finally {
      gl.deleteFramebuffer(srgbFb);
      gl.deleteTexture(srgbTex);
    }

    // 17. Depth24_Stencil8 mask test
    const dsFbo = makeRgba8Fbo(16, 16);
    const dsRb = gl.createRenderbuffer();
    try {
      gl.bindRenderbuffer(gl.RENDERBUFFER, dsRb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, 16, 16);
      gl.bindFramebuffer(gl.FRAMEBUFFER, dsFbo.fb);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, dsRb);
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      if (!complete) {
        checks.push(makeCheck("depth24_stencil8", "color", "Depth24/Stencil8 深度模板", "Depth24/Stencil8", "fail", "FBO incomplete"));
      } else {
        gl.viewport(0, 0, 16, 16);
        gl.clearColor(0, 0, 0, 1);
        gl.clearStencil(0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
        gl.enable(gl.STENCIL_TEST);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(0, 0, 8, 16);
        gl.stencilFunc(gl.ALWAYS, 1, 0xff);
        gl.stencilOp(gl.REPLACE, gl.REPLACE, gl.REPLACE);
        const { program } = compileProgram(gl, basicVS, `#version 300 es
          precision highp float;
          uniform vec4 uColor;
          out vec4 fragColor;
          void main() { fragColor = uColor; }`);
        if (program) {
          const uColor = gl.getUniformLocation(program, "uColor");
          gl.useProgram(program);
          gl.uniform4f(uColor, 0.0, 1.0, 0.0, 1.0);
          gl.bindVertexArray(quad.vao);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          gl.scissor(0, 0, 16, 16);
          gl.stencilFunc(gl.EQUAL, 1, 0xff);
          gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
          gl.uniform4f(uColor, 0.0, 0.0, 1.0, 1.0);
          gl.colorMask(true, false, true, true);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          gl.colorMask(true, true, true, true);
          gl.disable(gl.SCISSOR_TEST);
          gl.disable(gl.STENCIL_TEST);
          const pIn = new Uint8Array(4);
          const pOut = new Uint8Array(4);
          gl.readPixels(4, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pIn);
          gl.readPixels(12, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pOut);
          gl.deleteProgram(program);
          const ok = pIn[1] > 240 && pIn[2] > 240 && pOut[1] < 10 && pOut[2] < 10;
          checks.push(makeCheck("depth24_stencil8", "color", "Depth24/Stencil8 深度模板", "Depth24/Stencil8", ok ? "pass" : "fail", ok ? "Stencil mask OK" : `in=${pIn[1]}/${pIn[2]} out=${pOut[1]}/${pOut[2]}`));
        } else {
          checks.push(makeCheck("depth24_stencil8", "color", "Depth24/Stencil8 深度模板", "Depth24/Stencil8", "fail", "Shader failed"));
        }
      }
    } finally {
      gl.disable(gl.SCISSOR_TEST);
      gl.disable(gl.STENCIL_TEST);
      gl.deleteRenderbuffer(dsRb);
      dsFbo.destroy();
    }

    // 18. MSAA 4x Renderbuffer + blitFramebuffer resolve
    const maxSamples = gl.getParameter(gl.MAX_SAMPLES) || 0;
    const msaaFb = gl.createFramebuffer();
    const msaaRb = gl.createRenderbuffer();
    const resFbo = makeRgba8Fbo(16, 16);
    try {
      const sCount = Math.min(4, maxSamples);
      if (sCount < 2) {
        checks.push(makeCheck("msaa_4x_resolve", "color", "4× MSAA 渲染与 Resolve", "4× MSAA & Resolve", "unsupported", `MAX_SAMPLES=${maxSamples}`));
      } else {
        gl.bindRenderbuffer(gl.RENDERBUFFER, msaaRb);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, sCount, gl.RGBA8, 16, 16);
        gl.bindFramebuffer(gl.FRAMEBUFFER, msaaFb);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, msaaRb);
        const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        if (!complete) {
          checks.push(makeCheck("msaa_4x_resolve", "color", "4× MSAA 渲染与 Resolve", "4× MSAA & Resolve", "fail", `${sCount}x FBO incomplete`));
        } else {
          gl.viewport(0, 0, 16, 16);
          gl.clearColor(0.2, 0.9, 0.4, 1.0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, msaaFb);
          gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, resFbo.fb);
          gl.blitFramebuffer(0, 0, 16, 16, 0, 0, 16, 16, gl.COLOR_BUFFER_BIT, gl.NEAREST);
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, resFbo.fb);
          const p = new Uint8Array(4);
          gl.readPixels(8, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
          const ok = Math.abs(p[0] - 51) <= 6 && p[1] >= 220 && Math.abs(p[2] - 102) <= 6;
          checks.push(makeCheck("msaa_4x_resolve", "color", "4× MSAA 渲染与 Resolve", "4× MSAA & Resolve", ok ? "pass" : "fail", ok ? `${sCount}× resolve OK (max ${maxSamples}×)` : `got ${p[0]},${p[1]},${p[2]}`));
        }
      }
    } catch (e) {
      checks.push(makeCheck("msaa_4x_resolve", "color", "4× MSAA 渲染与 Resolve", "4× MSAA & Resolve", "fail", e?.message || "MSAA error"));
    } finally {
      gl.deleteRenderbuffer(msaaRb);
      gl.deleteFramebuffer(msaaFb);
      resFbo.destroy();
    }

    // 19–22. Texture Compression & Anisotropic Filtering
    const astcExt = hasExt("WEBGL_compressed_texture_astc");
    const astcProfiles = astcExt && typeof gl.getExtension("WEBGL_compressed_texture_astc").getSupportedProfiles === "function"
      ? (gl.getExtension("WEBGL_compressed_texture_astc").getSupportedProfiles() || []).join(",")
      : "";
    checks.push(makeCheck("tex_astc", "texture", "ASTC 压缩纹理", "ASTC Textures", astcExt ? "pass" : "unsupported", astcExt ? (astcProfiles || "Supported") : "Missing"));

    const etcExt = hasExt("WEBGL_compressed_texture_etc");
    checks.push(makeCheck("tex_etc2", "texture", "ETC2 / EAC 压缩纹理", "ETC2 / EAC Textures", etcExt ? "pass" : "unsupported", etcExt ? "Supported" : "Missing"));

    const bcList = [];
    if (hasExt("WEBGL_compressed_texture_s3tc")) bcList.push("S3TC");
    if (hasExt("EXT_texture_compression_bptc")) bcList.push("BPTC");
    if (hasExt("EXT_texture_compression_rgtc")) bcList.push("RGTC");
    checks.push(makeCheck("tex_bc", "texture", "BC / S3TC / BPTC 纹理", "BC / S3TC / BPTC", bcList.length ? "pass" : "unsupported", bcList.length ? bcList.join("+") : "Missing"));

    const anisoExt = gl.getExtension("EXT_texture_filter_anisotropic") || gl.getExtension("WEBKIT_EXT_texture_filter_anisotropic");
    const maxAniso = anisoExt ? Number(gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 0) : 0;
    checks.push(makeCheck("tex_aniso", "texture", "各向异性过滤", "Anisotropic Filtering", maxAniso >= 4 ? "pass" : (anisoExt ? "compat" : "unsupported"), maxAniso ? `${maxAniso}×` : "Unavailable"));

    // ---- Shader Translation Stress Probes (GLSL ES 3.00 -> ANGLE/MSL/AIR edge cases) ----

    // 23. Non-square matrix & transpose + std140 UBO layout
    const matFbo = makeRgba8Fbo(8, 8);
    const matUbo = gl.createBuffer();
    try {
      const { program, error } = compileProgram(gl, basicVS, `#version 300 es
        precision highp float;
        layout(std140) uniform MatBlk {
          mat2x3 uM;
          vec4 uV;
        };
        out vec4 fragColor;
        void main() {
          mat3x2 mt = transpose(uM);
          vec2 r = mt * uV.xyz;
          // col0=(0.1,0.2,0.3), col1=(0.4,0.0,0.2) dotted with (1,1,1) => (0.6, 0.6)
          vec3 m2 = uM * vec2(0.5, 1.0); // (0.45, 0.10, 0.35)
          fragColor = vec4(r.x, r.y, m2.x, 1.0);
        }`);
      if (!program) {
        checks.push(makeCheck("glsl_non_square_mat", "translate", "非方阵 mat2x3 与 transpose", "mat2x3 & transpose", "fail", error));
      } else {
        const blk = gl.getUniformBlockIndex(program, "MatBlk");
        gl.uniformBlockBinding(program, blk, 1);
        // std140: mat2x3 occupies two vec4 columns (8 floats = 32 B), then vec4 (4 floats)
        gl.bindBuffer(gl.UNIFORM_BUFFER, matUbo);
        gl.bufferData(gl.UNIFORM_BUFFER, new Float32Array([
          0.1, 0.2, 0.3, 0.0,
          0.4, 0.0, 0.2, 0.0,
          1.0, 1.0, 1.0, 0.0,
        ]), gl.STATIC_DRAW);
        gl.bindBufferBase(gl.UNIFORM_BUFFER, 1, matUbo);
        gl.bindFramebuffer(gl.FRAMEBUFFER, matFbo.fb);
        gl.viewport(0, 0, 8, 8);
        gl.useProgram(program);
        gl.bindVertexArray(quad.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const p = new Uint8Array(4);
        gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
        gl.deleteProgram(program);
        const ok = Math.abs(p[0] - 153) <= 6 && Math.abs(p[1] - 153) <= 6 && Math.abs(p[2] - 115) <= 6;
        checks.push(makeCheck("glsl_non_square_mat", "translate", "非方阵 mat2x3 与 transpose", "mat2x3 & transpose", ok ? "pass" : "fail", ok ? "std140 mat OK" : `got ${p[0]},${p[1]},${p[2]}`));
      }
    } finally {
      gl.deleteBuffer(matUbo);
      matFbo.destroy();
    }

    // 24. Flat integer varying propagation (VS -> FS [[flat]])
    const flatFbo = makeRgba8Fbo(8, 8);
    try {
      const { program, error } = compileProgram(gl, `#version 300 es
        layout(location=0) in vec2 aPos;
        flat out ivec2 vI;
        flat out uint vU;
        void main() {
          vI = ivec2(73, 149);
          vU = 211u;
          gl_Position = vec4(aPos, 0.0, 1.0);
        }`, `#version 300 es
        precision highp float;
        precision highp int;
        flat in ivec2 vI;
        flat in uint vU;
        out vec4 fragColor;
        void main() {
          fragColor = vec4(float(vI.x)/255.0, float(vI.y)/255.0, float(vU)/255.0, 1.0);
        }`);
      if (!program) {
        checks.push(makeCheck("glsl_flat_int_varying", "translate", "flat 整数 Varying 传递", "flat Int Varyings", "fail", error));
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, flatFbo.fb);
        gl.viewport(0, 0, 8, 8);
        gl.useProgram(program);
        gl.bindVertexArray(quad.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const p = new Uint8Array(4);
        gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
        gl.deleteProgram(program);
        const ok = Math.abs(p[0] - 73) <= 2 && Math.abs(p[1] - 149) <= 2 && Math.abs(p[2] - 211) <= 2;
        checks.push(makeCheck("glsl_flat_int_varying", "translate", "flat 整数 Varying 传递", "flat Int Varyings", ok ? "pass" : "fail", ok ? "73/149/211 OK" : `got ${p[0]},${p[1]},${p[2]}`));
      }
    } finally {
      flatFbo.destroy();
    }

    // 25. Flat struct + array varying flattening (VS -> FS stage-in struct)
    // Note: GLSL ES 3.00 forbids in/out interface blocks and structs containing arrays/structs.
    const svFbo = makeRgba8Fbo(8, 8);
    try {
      const { program, error } = compileProgram(gl, `#version 300 es
        layout(location=0) in vec2 aPos;
        struct VOut { vec2 c; vec2 w; };
        out VOut vOut;
        out float vArr[2];
        void main() {
          vOut.c = vec2(0.25, 0.75);
          vOut.w = vec2(0.1, 0.2);
          vArr[0] = 0.2;
          vArr[1] = 0.1;
          gl_Position = vec4(aPos, 0.0, 1.0);
        }`, `#version 300 es
        precision highp float;
        struct VOut { vec2 c; vec2 w; };
        in VOut vOut;
        in float vArr[2];
        out vec4 fragColor;
        void main() {
          fragColor = vec4(vOut.c.x, vOut.c.y, vOut.w.x + vOut.w.y + vArr[0] + vArr[1], 1.0);
        }`);
      if (!program) {
        checks.push(makeCheck("glsl_struct_array_varying", "translate", "Struct 与数组 Varying 拍平", "Struct & Array Varying", "fail", error));
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, svFbo.fb);
        gl.viewport(0, 0, 8, 8);
        gl.useProgram(program);
        gl.bindVertexArray(quad.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const p = new Uint8Array(4);
        gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
        gl.deleteProgram(program);
        const ok = Math.abs(p[0] - 64) <= 6 && Math.abs(p[1] - 191) <= 6 && Math.abs(p[2] - 153) <= 6;
        checks.push(makeCheck("glsl_struct_array_varying", "translate", "Struct 与数组 Varying 拍平", "Struct & Array Varying", ok ? "pass" : "fail", ok ? "Struct+arr OK" : `got ${p[0]},${p[1]},${p[2]}`));
      }
    } finally {
      svFbo.destroy();
    }

    // 26. Dynamic switch with fall-through + deferred discard_fragment()
    // Deferred kill avoids ANGLE D3D11/FXC GL_INVALID_OPERATION on inline discard inside switch.
    const swFbo = makeRgba8Fbo(16, 4);
    try {
      const { program, error } = compileProgram(gl, basicVS, `#version 300 es
        precision highp float;
        precision highp int;
        out vec4 fragColor;
        void main() {
          int sel = int(floor(gl_FragCoord.x / 4.0));
          float acc = 0.0;
          bool kill = false;
          switch (sel) {
            case 0:
              acc += 0.2;
              // intentional fall-through
            case 1:
              acc += 0.4;
              break;
            case 2:
              kill = true;
              break;
            default:
              acc = 0.9;
              break;
          }
          if (kill) discard;
          fragColor = vec4(acc, 0.5, 1.0, 1.0);
        }`);
      if (!program) {
        checks.push(makeCheck("glsl_switch_fallthrough", "translate", "switch 穿透与 discard 控制流", "switch Fall-through & discard", "fail", error));
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, swFbo.fb);
        gl.viewport(0, 0, 16, 4);
        // Clear to bright green so case 2 proves discard preserved the background instead of drawing zero.
        gl.clearColor(0.0, 0.8, 0.0, 1.0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(program);
        gl.bindVertexArray(quad.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const px = new Uint8Array(16 * 4);
        gl.readPixels(0, 2, 16, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        gl.deleteProgram(program);
        const c0 = px[2 * 4], c1 = px[6 * 4], c2g = px[10 * 4 + 1], c2b = px[10 * 4 + 2], c3 = px[14 * 4];
        const ok = Math.abs(c0 - 153) <= 8 && Math.abs(c1 - 102) <= 8 && c2g >= 190 && c2b <= 10 && Math.abs(c3 - 230) <= 8;
        checks.push(makeCheck("glsl_switch_fallthrough", "translate", "switch 穿透与 discard 控制流", "switch Fall-through & discard", ok ? "pass" : "fail", ok ? "4 cases OK" : `got ${c0}/${c1}/g${c2g}b${c2b}/${c3}`));
      }
    } finally {
      swFbo.destroy();
    }

    // 27. Dynamic loop (uniform bound) + continue/break + overloaded helper functions
    const lpFbo = makeRgba8Fbo(8, 8);
    try {
      const { program, error } = compileProgram(gl, basicVS, `#version 300 es
        precision highp float;
        uniform int uN;
        out vec4 fragColor;
        float helper(float x) { return x * 0.1; }
        vec2 helper(vec2 v) { return v * 0.25; }
        void main() {
          float s = 0.0;
          for (int i = 0; i < 32; i++) {
            if (i >= uN) break;
            if (i == 2) continue;
            s += helper(1.0);
          }
          // uN=6, skip i=2 => 5 * 0.1 = 0.5
          vec2 ov = helper(vec2(1.0, 2.0)); // (0.25, 0.5)
          fragColor = vec4(s, ov.x, ov.y, 1.0);
        }`);
      if (!program) {
        checks.push(makeCheck("glsl_dynamic_loop_break", "translate", "动态循环 break/continue 与重载", "Dynamic Loop & Overload", "fail", error));
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, lpFbo.fb);
        gl.viewport(0, 0, 8, 8);
        gl.useProgram(program);
        gl.uniform1i(gl.getUniformLocation(program, "uN"), 6);
        gl.bindVertexArray(quad.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const p = new Uint8Array(4);
        gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
        gl.deleteProgram(program);
        const ok = Math.abs(p[0] - 128) <= 6 && Math.abs(p[1] - 64) <= 6 && Math.abs(p[2] - 128) <= 6;
        checks.push(makeCheck("glsl_dynamic_loop_break", "translate", "动态循环 break/continue 与重载", "Dynamic Loop & Overload", ok ? "pass" : "fail", ok ? "Loop/overload OK" : `got ${p[0]},${p[1]},${p[2]}`));
      }
    } finally {
      lpFbo.destroy();
    }

    // 28. Integer texture (RGBA8UI / usampler2D) + texelFetch
    const uiFbo = makeRgba8Fbo(8, 8);
    const uiTex = gl.createTexture();
    try {
      gl.bindTexture(gl.TEXTURE_2D, uiTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8UI, 2, 2, 0, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, new Uint8Array([
        10, 20, 30, 255,   13, 200, 7, 255,
        40, 50, 60, 255,   70, 80, 90, 255,
      ]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      const { program, error } = compileProgram(gl, basicVS, `#version 300 es
        precision highp float;
        precision highp usampler2D;
        uniform usampler2D uTex;
        out vec4 fragColor;
        void main() {
          uvec4 v = texelFetch(uTex, ivec2(1, 0), 0);
          fragColor = vec4(float(v.r)/255.0, float(v.g)/255.0, float(v.b)/255.0, 1.0);
        }`);
      if (!program) {
        checks.push(makeCheck("glsl_int_sampler", "translate", "整数纹理 usampler2D + texelFetch", "usampler2D & texelFetch", "fail", error));
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, uiFbo.fb);
        gl.viewport(0, 0, 8, 8);
        gl.useProgram(program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, uiTex);
        gl.uniform1i(gl.getUniformLocation(program, "uTex"), 0);
        gl.bindVertexArray(quad.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const p = new Uint8Array(4);
        gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
        gl.deleteProgram(program);
        const ok = Math.abs(p[0] - 13) <= 2 && Math.abs(p[1] - 200) <= 2 && Math.abs(p[2] - 7) <= 2;
        checks.push(makeCheck("glsl_int_sampler", "translate", "整数纹理 usampler2D + texelFetch", "usampler2D & texelFetch", ok ? "pass" : "fail", ok ? "13/200/7 OK" : `got ${p[0]},${p[1]},${p[2]}`));
      }
    } catch (e) {
      checks.push(makeCheck("glsl_int_sampler", "translate", "整数纹理 usampler2D + texelFetch", "usampler2D & texelFetch", "fail", e?.message || "UI tex error"));
    } finally {
      gl.deleteTexture(uiTex);
      uiFbo.destroy();
    }

    // 29. sampler2DArray + sampler3D binding & sampling
    const a3Fbo = makeRgba8Fbo(8, 8);
    const arrTex = gl.createTexture();
    const volTex = gl.createTexture();
    try {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, arrTex);
      gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 1, 1, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([
        255, 0, 0, 255,  0, 220, 180, 255,
      ]));
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

      gl.bindTexture(gl.TEXTURE_3D, volTex);
      const volData = new Uint8Array(2 * 2 * 2 * 4);
      volData.fill(0);
      // (1,1,1) => index 7
      volData[7 * 4] = 190;
      volData[7 * 4 + 3] = 255;
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 2, 2, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, volData);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

      const { program, error } = compileProgram(gl, basicVS, `#version 300 es
        precision highp float;
        precision highp sampler2DArray;
        precision highp sampler3D;
        uniform sampler2DArray uArr;
        uniform sampler3D uVol;
        out vec4 fragColor;
        void main() {
          vec4 l1 = texelFetch(uArr, ivec3(0, 0, 1), 0);
          vec4 v1 = texelFetch(uVol, ivec3(1, 1, 1), 0);
          fragColor = vec4(v1.r, l1.g, l1.b, 1.0);
        }`);
      if (!program) {
        checks.push(makeCheck("glsl_array_texture_2d", "translate", "2DArray 与 3D 纹理采样", "sampler2DArray & 3D", "fail", error));
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, a3Fbo.fb);
        gl.viewport(0, 0, 8, 8);
        gl.useProgram(program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, arrTex);
        gl.uniform1i(gl.getUniformLocation(program, "uArr"), 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_3D, volTex);
        gl.uniform1i(gl.getUniformLocation(program, "uVol"), 1);
        gl.bindVertexArray(quad.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const p = new Uint8Array(4);
        gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
        gl.deleteProgram(program);
        const ok = Math.abs(p[0] - 190) <= 6 && Math.abs(p[1] - 220) <= 6 && Math.abs(p[2] - 180) <= 6;
        checks.push(makeCheck("glsl_array_texture_2d", "translate", "2DArray 与 3D 纹理采样", "sampler2DArray & 3D", ok ? "pass" : "fail", ok ? "Array+3D OK" : `got ${p[0]},${p[1]},${p[2]}`));
      }
    } catch (e) {
      checks.push(makeCheck("glsl_array_texture_2d", "translate", "2DArray 与 3D 纹理采样", "sampler2DArray & 3D", "fail", e?.message || "3D tex error"));
    } finally {
      gl.deleteTexture(arrTex);
      gl.deleteTexture(volTex);
      a3Fbo.destroy();
    }

    // 30. packHalf2x16 / unpackHalf2x16 / floatBitsToUint (MSL half2 & as_type ABI)
    const pkFbo = makeRgba8Fbo(8, 8);
    try {
      const { program, error } = compileProgram(gl, basicVS, `#version 300 es
        precision highp float;
        precision highp int;
        out vec4 fragColor;
        void main() {
          uint h = packHalf2x16(vec2(0.25, 0.75));
          vec2 u = unpackHalf2x16(h);
          uint bits = floatBitsToUint(1.0); // 0x3f800000
          float bChk = (bits == 0x3f800000u) ? 1.0 : 0.0;
          fragColor = vec4(u.x, u.y, bChk, 1.0);
        }`);
      if (!program) {
        checks.push(makeCheck("glsl_float_pack_bits", "translate", "Half2 打包与 floatBits 位转", "packHalf2x16 & Bitcast", "fail", error));
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, pkFbo.fb);
        gl.viewport(0, 0, 8, 8);
        gl.useProgram(program);
        gl.bindVertexArray(quad.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const p = new Uint8Array(4);
        gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
        gl.deleteProgram(program);
        const ok = Math.abs(p[0] - 64) <= 6 && Math.abs(p[1] - 191) <= 6 && p[2] >= 250;
        checks.push(makeCheck("glsl_float_pack_bits", "translate", "Half2 打包与 floatBits 位转", "packHalf2x16 & Bitcast", ok ? "pass" : "fail", ok ? "0x3F800000 OK" : `got ${p[0]},${p[1]},${p[2]}`));
      }
    } finally {
      pkFbo.destroy();
    }

    // 31. Indexed drawElements + Depth Z-occlusion (GL [-1,1] -> Metal [0,1] clip-Z fix)
    const dpFbo = makeRgba8Fbo(16, 16);
    const dpRb = gl.createRenderbuffer();
    const dpVao = gl.createVertexArray();
    const dpVbo = gl.createBuffer();
    const dpIbo = gl.createBuffer();
    try {
      gl.bindRenderbuffer(gl.RENDERBUFFER, dpRb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, 16, 16);
      gl.bindFramebuffer(gl.FRAMEBUFFER, dpFbo.fb);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, dpRb);
      const { program, error } = compileProgram(gl, `#version 300 es
        layout(location=0) in vec3 aPos;
        void main() { gl_Position = vec4(aPos, 1.0); }`, `#version 300 es
        precision highp float;
        uniform vec4 uColor;
        out vec4 fragColor;
        void main() { fragColor = uColor; }`);
      if (!program) {
        checks.push(makeCheck("glsl_draw_elements_depth", "translate", "索引绘制与深度 Z 映射 (GL→MTL)", "drawElements & Clip-Z", "fail", error));
      } else {
        gl.bindVertexArray(dpVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, dpVbo);
        // Two overlapping quads: near (z=-0.5 in GL NDC) drawn FIRST, far (z=+0.5) drawn SECOND
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
          -1, -1, -0.5,  1, -1, -0.5,  -1, 1, -0.5,  1, 1, -0.5,
          -1, -1,  0.5,  1, -1,  0.5,  -1, 1,  0.5,  1, 1,  0.5,
        ]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, dpIbo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 2, 1, 3, 4, 5, 6, 6, 5, 7]), gl.STATIC_DRAW);

        gl.viewport(0, 0, 16, 16);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LESS);
        gl.clearDepth(1.0);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.useProgram(program);
        const uColor = gl.getUniformLocation(program, "uColor");
        gl.uniform4f(uColor, 0.0, 0.3, 1.0, 1.0); // near = blue
        gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
        gl.uniform4f(uColor, 1.0, 0.0, 0.0, 1.0); // far = red (must be occluded!)
        gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 12);
        gl.disable(gl.DEPTH_TEST);
        const p = new Uint8Array(4);
        gl.readPixels(8, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
        gl.deleteProgram(program);
        const ok = p[2] > 240 && p[0] < 10;
        checks.push(makeCheck("glsl_draw_elements_depth", "translate", "索引绘制与深度 Z 映射 (GL→MTL)", "drawElements & Clip-Z", ok ? "pass" : "fail", ok ? "Near occludes far" : `Z inverted R=${p[0]} B=${p[2]}`));
      }
    } finally {
      gl.disable(gl.DEPTH_TEST);
      gl.deleteBuffer(dpIbo);
      gl.deleteBuffer(dpVbo);
      gl.deleteVertexArray(dpVao);
      gl.deleteRenderbuffer(dpRb);
      dpFbo.destroy();
    }

    return { checks, renderer, vendor, extCount: exts.length };
  } finally {
    if (quad && gl) {
      gl.deleteBuffer(quad.buf);
      gl.deleteVertexArray(quad.vao);
    }
    if (gl) {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }
}

async function probeWebGPUChecks() {
  const checks = [];
  if (!navigator.gpu?.requestAdapter) {
    checks.push(makeCheck("webgpu_adapter", "core", "WebGPU 适配器与设备", "WebGPU Adapter & Device", "unsupported", "navigator.gpu absent"));
    checks.push(makeCheck("webgpu_compute", "webgpu", "WebGPU Compute Shader 实测", "WebGPU Compute Execution", "unsupported", "No WebGPU"));
    checks.push(makeCheck("webgpu_features", "webgpu", "WebGPU 高级特性集", "WebGPU Feature Set", "unsupported", "No WebGPU"));
    return { checks, gpuFeatures: [] };
  }

  let adapter = null;
  let device = null;
  try {
    adapter = await withTimeout(navigator.gpu.requestAdapter({ powerPreference: "high-performance" }), 2000, "requestAdapter");
    if (!adapter) {
      checks.push(makeCheck("webgpu_adapter", "core", "WebGPU 适配器与设备", "WebGPU Adapter & Device", "fail", "requestAdapter returned null"));
      checks.push(makeCheck("webgpu_compute", "webgpu", "WebGPU Compute Shader 实测", "WebGPU Compute Execution", "unsupported", "No adapter"));
      checks.push(makeCheck("webgpu_features", "webgpu", "WebGPU 高级特性集", "WebGPU Feature Set", "unsupported", "No adapter"));
      return { checks, gpuFeatures: [] };
    }
    const gpuFeatures = Array.from(adapter.features || []);
    const info = adapter.info || {};
    const adpDesc = [info.vendor, info.architecture, info.description].filter(Boolean).join(" ").trim() || "Adapter OK";
    device = await withTimeout(adapter.requestDevice(), 2000, "requestDevice");
    checks.push(makeCheck("webgpu_adapter", "core", "WebGPU 适配器与设备", "WebGPU Adapter & Device", "pass", adpDesc));

    // Real WGSL compute shader execution + mapAsync verification
    const shader = device.createShaderModule({
      code: `
        @group(0) @binding(0) var<storage, read_write> data: array<u32>;
        @compute @workgroup_size(16)
        fn main(@builtin(global_invocation_id) id: vec3<u32>) {
          let i = id.x;
          if (i < 16u) { data[i] = data[i] * 3u + 7u; }
        }
      `,
    });
    const initData = new Uint32Array(16);
    for (let i = 0; i < 16; i++) initData[i] = i + 1;
    const gpuBuf = device.createBuffer({
      size: initData.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    const readBuf = device.createBuffer({
      size: initData.byteLength,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(gpuBuf, 0, initData);
    const pipe = await withTimeout(device.createComputePipelineAsync({
      layout: "auto",
      compute: { module: shader, entryPoint: "main" },
    }), 2500, "computePipeline");
    const bg = device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: gpuBuf } }],
    });
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(1);
    pass.end();
    enc.copyBufferToBuffer(gpuBuf, 0, readBuf, 0, initData.byteLength);
    device.queue.submit([enc.finish()]);
    await withTimeout(readBuf.mapAsync(GPUMapMode.READ), 2500, "mapAsync");
    const out = new Uint32Array(readBuf.getMappedRange().slice(0));
    readBuf.unmap();
    gpuBuf.destroy();
    readBuf.destroy();
    const ok = initData.every((v, idx) => out[idx] === v * 3 + 7);
    checks.push(makeCheck("webgpu_compute", "webgpu", "WebGPU Compute Shader 实测", "WebGPU Compute Execution", ok ? "pass" : "fail", ok ? "16/16 WGSL OK" : "Compute mismatch"));

    const interesting = [
      "shader-f16",
      "timestamp-query",
      "texture-compression-astc",
      "texture-compression-bc",
      "float32-filterable",
      "rg11b10ufloat-renderable",
      "bgra8unorm-storage",
      "indirect-first-instance",
      "subgroups",
    ];
    const matched = interesting.filter((f) => gpuFeatures.includes(f));
    checks.push(makeCheck(
      "webgpu_features",
      "webgpu",
      "WebGPU 高级特性集",
      "WebGPU Feature Set",
      matched.length >= 3 ? "pass" : (matched.length ? "compat" : "unsupported"),
      matched.length ? matched.join(", ") : `${gpuFeatures.length} features`
    ));

    // WGSL -> MSL advanced translation: workgroup shared memory + barrier + atomicAdd + uniform struct
    try {
      const advShader = device.createShaderModule({
        code: `
          struct Cfg { factor: u32, bias: u32 };
          @group(0) @binding(0) var<uniform> cfg: Cfg;
          @group(0) @binding(1) var<storage, read_write> acc: atomic<u32>;
          var<workgroup> sharedBuf: array<u32, 16>;
          @compute @workgroup_size(16)
          fn main(@builtin(local_invocation_id) lid: vec3<u32>) {
            sharedBuf[lid.x] = (lid.x + 1u) * cfg.factor + cfg.bias;
            workgroupBarrier();
            if (lid.x < 16u) {
              atomicAdd(&acc, sharedBuf[15u - lid.x]);
            }
          }
        `,
      });
      const cfgBuf = device.createBuffer({ size: 8, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const accBuf = device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      const accRead = device.createBuffer({ size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(cfgBuf, 0, new Uint32Array([2, 3])); // sum_{i=1..16}(2i+3) = 2*136 + 48 = 320
      device.queue.writeBuffer(accBuf, 0, new Uint32Array([0]));
      const advPipe = await withTimeout(device.createComputePipelineAsync({
        layout: "auto",
        compute: { module: advShader, entryPoint: "main" },
      }), 2500, "advComputePipeline");
      const advBg = device.createBindGroup({
        layout: advPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: cfgBuf } },
          { binding: 1, resource: { buffer: accBuf } },
        ],
      });
      const advEnc = device.createCommandEncoder();
      const advPass = advEnc.beginComputePass();
      advPass.setPipeline(advPipe);
      advPass.setBindGroup(0, advBg);
      advPass.dispatchWorkgroups(1);
      advPass.end();
      advEnc.copyBufferToBuffer(accBuf, 0, accRead, 0, 4);
      device.queue.submit([advEnc.finish()]);
      await withTimeout(accRead.mapAsync(GPUMapMode.READ), 2500, "advMapAsync");
      const sumVal = new Uint32Array(accRead.getMappedRange().slice(0))[0];
      accRead.unmap();
      cfgBuf.destroy();
      accBuf.destroy();
      accRead.destroy();
      checks.push(makeCheck(
        "wgsl_advanced_translate",
        "webgpu",
        "WGSL 共享内存与原子操作",
        "WGSL Barrier & Atomics",
        sumVal === 320 ? "pass" : "fail",
        sumVal === 320 ? "sum=320 OK" : `got ${sumVal} (exp 320)`
      ));
    } catch (e) {
      checks.push(makeCheck("wgsl_advanced_translate", "webgpu", "WGSL 共享内存与原子操作", "WGSL Barrier & Atomics", "fail", e?.message || "WGSL error"));
    }
    return { checks, gpuFeatures };
  } catch (e) {
    checks.push(makeCheck("webgpu_compute", "webgpu", "WebGPU Compute Shader 实测", "WebGPU Compute Execution", "fail", e?.message || "WebGPU error"));
    if (!checks.some((c) => c.id === "webgpu_adapter")) {
      checks.push(makeCheck("webgpu_adapter", "core", "WebGPU 适配器与设备", "WebGPU Adapter & Device", "fail", e?.message || "WebGPU error"));
    }
    return { checks, gpuFeatures: [] };
  } finally {
    try { device?.destroy?.(); } catch {}
  }
}

export async function runMetalFeatureProbe() {
  const t0 = performance.now();
  const glRes = probeWebGLChecks();
  const es1Check = probeWebGL1LegacyCheck();
  const wgpuRes = await probeWebGPUChecks();
  const all = [...glRes.checks, es1Check, ...wgpuRes.checks];
  const passed = all.filter((c) => c.status === "pass").length;
  const compat = all.filter((c) => c.status === "compat").length;
  const failed = all.filter((c) => c.status === "fail").length;
  const unsupported = all.filter((c) => c.status === "unsupported").length;
  return {
    source: "web_pipeline_probe",
    renderer: glRes.renderer,
    extCount: glRes.extCount,
    elapsedMs: Math.round(performance.now() - t0),
    passed,
    compat,
    failed,
    unsupported,
    total: all.length,
    webgpuFeatures: wgpuRes.gpuFeatures,
    checks: all,
  };
}
