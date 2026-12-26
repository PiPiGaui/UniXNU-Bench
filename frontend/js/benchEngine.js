/**
 * UniXNU-Bench Full 22-Subtest Real Benchmark Engine
 *
 * Categories:
 *   1. CPU Single-Core (7 subtests): Prime Sieve, FP64 GEMM, FP32 N-Body,
 *      Native WebAssembly, WebCrypto AES-256-GCM + SHA-256, LZ77 + JSON, Raytracing
 *   2. CPU Multi-Core (5 subtests): All-Core Int/Crypto, FP64 GEMM, Raytracing,
 *      Parallel Compression, Scaling & 3-Wave Sustained Thermal Stability
 *   3. Memory & Cache (5 subtests): 64 MiB Seq Read, 64 MiB Seq Write,
 *      STREAM Triad, 4-Tier Cache Staircase (32K/512K/4M/32M), Multi-Thread Aggregate BW
 *   4. GPU Graphics & Compute (4-5 subtests + LIVE preview canvas):
 *      FP32 Fractal ALU Shader, 3D SDF Raymarching, 150K Triangle 3D Mesh,
 *      2048x2048 Mipmap Texture Fillrate, WebGPU WGSL Compute Shader (when supported)
 */

export const BENCH_VERSION = "v2.3";
export const BENCH_CLIENT_VERSION = "web-2.3";

const WORKER_SOURCE = `
// ---- Tiny programmatic WASM encoder so bytecode is guaranteed valid ----
function uleb(v) {
  const out = [];
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
  return out;
}
function sleb(v) {
  const out = [];
  let more = true;
  while (more) {
    let b = v & 0x7f;
    v >>= 7;
    if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) more = false;
    else b |= 0x80;
    out.push(b);
  }
  return out;
}
function section(id, body) {
  return [id, ...uleb(body.length), ...body];
}
function buildWasmBenchModule() {
  // func bench(n: i32) -> i32  (locals: i, a, b: i32)
  const typeSec = section(1, [1, 0x60, 1, 0x7f, 1, 0x7f]);
  const funcSec = section(3, [1, 0]);
  const expName = [0x62, 0x65, 0x6e, 0x63, 0x68]; // "bench"
  const exportSec = section(7, [1, expName.length, ...expName, 0x00, 0]);
  const body = [
    1, 3, 0x7f, // 3 local i32s: local 1 (i), local 2 (a), local 3 (b)
    0x41, ...sleb(305419896), 0x21, 2,      // a = 0x12345678
    0x41, ...sleb(-1640531527), 0x21, 3,    // b = 0x9e3779b9
    0x03, 0x40,                             // loop
      0x20, 2, 0x20, 3, 0x6a,               // a + b
      0x20, 2, 0x41, ...sleb(13), 0x76,     // a >>> 13
      0x73, 0x21, 2,                        // a = (a+b) ^ (a>>>13)
      0x20, 3, 0x41, ...sleb(1664525), 0x6c,// b * 1664525
      0x41, ...sleb(1013904223), 0x6a,      // + 1013904223
      0x21, 3,                              // local.set b
      0x20, 2, 0x20, 3, 0x73, 0x21, 2,      // a ^= b
      0x20, 1, 0x41, 1, 0x6a, 0x22, 1,      // i = i + 1
      0x20, 0, 0x49,                        // i <u n
      0x0d, 0,                              // br_if 0
    0x0b,                                   // end loop
    0x20, 2, 0x20, 3, 0x73,                 // return a ^ b
    0x0b                                    // end func
  ];
  const codeEntry = [...uleb(body.length), ...body];
  const codeSec = section(10, [1, ...codeEntry]);
  return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...typeSec, ...funcSec, ...exportSec, ...codeSec]);
}

let cachedWasmBench = null;
function getWasmBench() {
  if (cachedWasmBench) return cachedWasmBench;
  try {
    const mod = new WebAssembly.Module(buildWasmBenchModule());
    const inst = new WebAssembly.Instance(mod);
    cachedWasmBench = inst.exports.bench;
  } catch {
    cachedWasmBench = null;
  }
  return cachedWasmBench;
}

// 1. Segmented Prime Sieve + Integer Branching
function benchIntSieve(durationMs) {
  const LIMIT = 131072;
  const sieve = new Uint8Array(LIMIT);
  const start = performance.now();
  let passes = 0;
  let primeSum = 0;
  while (performance.now() - start < durationMs) {
    sieve.fill(1);
    sieve[0] = 0; sieve[1] = 0;
    for (let p = 2; p * p < LIMIT; p++) {
      if (sieve[p]) {
        for (let m = p * p; m < LIMIT; m += p) sieve[m] = 0;
      }
    }
    let cnt = 0;
    for (let i = 2; i < LIMIT; i++) cnt += sieve[i];
    primeSum += cnt;
    passes++;
  }
  const sec = Math.max(0.05, (performance.now() - start) / 1000);
  // ~420K inner integer ops per pass
  const mops = (passes * 0.42) / sec;
  return { mops, passes, checksum: primeSum };
}

// 2. Dense 64x64 FP64 Matrix Multiplication
function benchFp64Gemm(durationMs) {
  const N = 64;
  const A = new Float64Array(N * N);
  const B = new Float64Array(N * N);
  const C = new Float64Array(N * N);
  for (let i = 0; i < N * N; i++) {
    A[i] = ((i * 19 + 5) % 101) * 0.011;
    B[i] = ((i * 37 + 11) % 97) * 0.013;
  }
  const start = performance.now();
  let flops = 0;
  let sink = 0;
  while (performance.now() - start < durationMs) {
    C.fill(0);
    for (let i = 0; i < N; i++) {
      const iN = i * N;
      for (let k = 0; k < N; k++) {
        const aik = A[iN + k];
        const kN = k * N;
        for (let j = 0; j < N; j++) {
          C[iN + j] += aik * B[kN + j];
        }
      }
    }
    sink += C[flops & 4095];
    flops += N * N * N * 2;
  }
  const sec = Math.max(0.05, (performance.now() - start) / 1000);
  return { gflops: (flops / 1e9) / sec, checksum: sink };
}

// 3. FP32 N-Body Vector Physics Simulation
function benchFp32Nbody(durationMs) {
  const N = 320;
  const px = new Float32Array(N), py = new Float32Array(N), pz = new Float32Array(N);
  const vx = new Float32Array(N), vy = new Float32Array(N), vz = new Float32Array(N);
  const mass = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    px[i] = Math.sin(i * 1.3) * 10;
    py[i] = Math.cos(i * 0.7) * 10;
    pz[i] = Math.sin(i * 2.1) * 10;
    mass[i] = 0.5 + (i % 7) * 0.25;
  }
  const start = performance.now();
  let steps = 0;
  while (performance.now() - start < durationMs) {
    for (let i = 0; i < N; i++) {
      let fx = 0, fy = 0, fz = 0;
      const xi = px[i], yi = py[i], zi = pz[i];
      for (let j = 0; j < N; j++) {
        const dx = px[j] - xi;
        const dy = py[j] - yi;
        const dz = pz[j] - zi;
        const d2 = dx * dx + dy * dy + dz * dz + 0.01;
        const inv = mass[j] / (d2 * Math.sqrt(d2));
        fx += dx * inv; fy += dy * inv; fz += dz * inv;
      }
      vx[i] += fx * 0.001; vy[i] += fy * 0.001; vz[i] += fz * 0.001;
    }
    for (let i = 0; i < N; i++) {
      px[i] += vx[i]; py[i] += vy[i]; pz[i] += vz[i];
    }
    steps++;
  }
  const sec = Math.max(0.05, (performance.now() - start) / 1000);
  // ~20 FP32 ops per pair
  const gflops = (steps * N * N * 20 / 1e9) / sec;
  return { gflops, checksum: px[0] + py[1] };
}

// 4. Native WebAssembly Compute Kernel
function benchWasm(durationMs) {
  const fn = getWasmBench();
  const start = performance.now();
  let totalIters = 0;
  let sink = 0;
  const BATCH = 2000000;
  if (fn) {
    while (performance.now() - start < durationMs) {
      sink ^= fn(BATCH);
      totalIters += BATCH;
    }
  } else {
    let a = 0x12345678 | 0, b = 0x9e3779b9 | 0;
    while (performance.now() - start < durationMs) {
      for (let i = 0; i < 400000; i++) {
        a = ((a + b) ^ (a >>> 13)) | 0;
        b = (Math.imul(b, 1664525) + 1013904223) | 0;
        a ^= b;
      }
      totalIters += 400000;
    }
    sink = a ^ b;
  }
  const sec = Math.max(0.05, (performance.now() - start) / 1000);
  // ~7 native integer ops per iter
  return { mops: (totalIters * 7 / 1e6) / sec, usedWasm: Boolean(fn), checksum: sink >>> 0 };
}

// 5. ChaCha20 ARX + Real WebCrypto AES-256-GCM & SHA-256
async function benchCrypto(durationMs) {
  const start = performance.now();
  let bytesProcessed = 0;
  const subtle = self.crypto && self.crypto.subtle;

  if (subtle) {
    const key = await subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const block = new Uint8Array(256 * 1024);
    for (let i = 0; i < block.length; i += 37) block[i] = i & 255;
    const iv = new Uint8Array(12);
    const half = durationMs * 0.65;
    while (performance.now() - start < half) {
      iv[0] = (iv[0] + 1) & 255;
      const enc = await subtle.encrypt({ name: "AES-GCM", iv }, key, block);
      await subtle.digest("SHA-256", enc);
      bytesProcessed += block.length * 2;
    }
  }

  // Fill remainder with pure ChaCha20 quarter-round stream cipher
  let a = 0x61707865 | 0, b = 0x3320646e | 0, c = 0x79622d32 | 0, d = 0x6b206574 | 0;
  let arxBytes = 0;
  while (performance.now() - start < durationMs) {
    for (let i = 0; i < 65536; i++) {
      a = (a + b) | 0; d ^= a; d = (d << 16) | (d >>> 16);
      c = (c + d) | 0; b ^= c; b = (b << 12) | (b >>> 20);
      a = (a + b) | 0; d ^= a; d = (d << 8)  | (d >>> 24);
      c = (c + d) | 0; b ^= c; b = (b << 7)  | (b >>> 25);
    }
    arxBytes += 65536 * 16;
  }
  const sec = Math.max(0.05, (performance.now() - start) / 1000);
  const mbps = ((bytesProcessed + arxBytes) / (1024 * 1024)) / sec;
  return { mbps, hwCrypto: Boolean(subtle), checksum: (a ^ b ^ c ^ d) >>> 0 };
}

// 6. LZ77 Hash-Chain Compression + Structured JSON Parse/Stringify
function benchCompressJson(durationMs) {
  const sample = [];
  for (let i = 0; i < 600; i++) {
    sample.push({
      id: "uxb_" + i,
      soc: i % 2 === 0 ? "SM8850P" : "SM8550",
      cores: [2, 6, i % 8],
      compat: ["K114cAP", "lenovo,baldur", "qcom,sm8850"],
      metrics: { s: 3380 + (i % 50), m: 10620 + (i % 120), g: 14250 - (i % 90) },
    });
  }
  const rawStr = JSON.stringify(sample);
  const src = new Uint8Array(rawStr.length);
  for (let i = 0; i < rawStr.length; i++) src[i] = rawStr.charCodeAt(i) & 255;
  const head = new Int32Array(4096);

  const start = performance.now();
  let bytesTotal = 0;
  let checksum = 0;
  while (performance.now() - start < durationMs) {
    // Mini LZ77 hash-match pass
    head.fill(-1);
    let matches = 0;
    for (let i = 0; i < src.length - 4; i++) {
      const h = ((src[i] << 4) ^ (src[i + 1] << 2) ^ src[i + 2] ^ (src[i + 3] << 6)) & 4095;
      const prev = head[h];
      head[h] = i;
      if (prev >= 0 && i - prev < 4096 && src[prev] === src[i] && src[prev + 1] === src[i + 1] && src[prev + 2] === src[i + 2]) {
        matches++;
        i += 2;
      }
    }
    const parsed = JSON.parse(rawStr);
    const reStr = JSON.stringify(parsed);
    checksum += matches + reStr.length;
    bytesTotal += src.length * 3;
  }
  const sec = Math.max(0.05, (performance.now() - start) / 1000);
  return { mbps: (bytesTotal / (1024 * 1024)) / sec, checksum };
}

// 7. CPU Raytracing (Multi-sphere intersection + reflection bounces)
function benchRaytrace(durationMs) {
  const spheres = [
    { x: 0, y: 0, z: -4, r2: 1.0 },
    { x: -1.6, y: 0.3, z: -4.8, r2: 0.81 },
    { x: 1.7, y: -0.2, z: -4.4, r2: 0.64 },
    { x: 0, y: -101, z: -4, r2: 10000 },
  ];
  const W = 128, H = 96;
  const start = performance.now();
  let rays = 0;
  let lum = 0;
  while (performance.now() - start < durationMs) {
    const phase = (rays % 1000) * 0.001;
    for (let y = 0; y < H; y++) {
      const dy0 = (y / H - 0.5) * 1.1;
      for (let x = 0; x < W; x++) {
        const dx0 = (x / W - 0.5) * 1.45;
        let ox = 0, oy = 0.2, oz = 0;
        let dx = dx0, dy = dy0, dz = -1;
        const invL = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
        dx *= invL; dy *= invL; dz *= invL;

        for (let bounce = 0; bounce < 2; bounce++) {
          rays++;
          let bestT = 1e9, hit = -1;
          for (let s = 0; s < spheres.length; s++) {
            const sp = spheres[s];
            const ocx = ox - sp.x, ocy = oy - sp.y, ocz = oz - sp.z;
            const b = ocx * dx + ocy * dy + ocz * dz;
            const c = ocx * ocx + ocy * ocy + ocz * ocz - sp.r2;
            const disc = b * b - c;
            if (disc > 0) {
              const t = -b - Math.sqrt(disc);
              if (t > 0.001 && t < bestT) { bestT = t; hit = s; }
            }
          }
          if (hit < 0) { lum += 0.1 + dy * 0.2; break; }
          const sp = spheres[hit];
          ox += dx * bestT; oy += dy * bestT; oz += dz * bestT;
          let nx = ox - sp.x, ny = oy - sp.y, nz = oz - sp.z;
          const nInv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
          nx *= nInv; ny *= nInv; nz *= nInv;
          const ndotl = Math.max(0, nx * 0.57 + ny * 0.7 + nz * 0.42 + phase);
          lum += ndotl;
          const dot2 = 2 * (dx * nx + dy * ny + dz * nz);
          dx -= dot2 * nx; dy -= dot2 * ny; dz -= dot2 * nz;
        }
      }
    }
  }
  const sec = Math.max(0.05, (performance.now() - start) / 1000);
  return { mrays: (rays / 1e6) / sec, checksum: lum };
}

// ---- Memory Subtests ----
function benchMemSeqRead(durationMs) {
  const N = 8 * 1024 * 1024; // 64 MiB Float64
  const buf = new Float64Array(N);
  for (let i = 0; i < N; i += 256) buf[i] = i * 0.25;
  const start = performance.now();
  let bytes = 0, sink = 0;
  while (performance.now() - start < durationMs) {
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
    for (let i = 0; i < N; i += 8) {
      s0 += buf[i]; s1 += buf[i + 2]; s2 += buf[i + 4]; s3 += buf[i + 6];
    }
    sink += s0 + s1 + s2 + s3;
    bytes += N * 8;
  }
  const sec = Math.max(0.05, (performance.now() - start) / 1000);
  return { gbs: (bytes / 1e9) / sec, checksum: sink };
}

function benchMemSeqWrite(durationMs) {
  const N = 8 * 1024 * 1024; // 64 MiB Float64
  const buf = new Float64Array(N);
  const start = performance.now();
  let bytes = 0, pass = 1;
  while (performance.now() - start < durationMs) {
    buf.fill(pass * 1.125);
    bytes += N * 8;
    pass++;
  }
  const sec = Math.max(0.05, (performance.now() - start) / 1000);
  return { gbs: (bytes / 1e9) / sec, checksum: buf[0] };
}

function benchMemStreamTriad(durationMs) {
  const N = 4 * 1024 * 1024; // 32 MiB * 3 arrays = 96 MiB working set
  const a = new Float64Array(N);
  const b = new Float64Array(N);
  const c = new Float64Array(N);
  for (let i = 0; i < N; i += 128) { b[i] = 1.5; c[i] = 2.25; }
  const scalar = 3.0;
  const start = performance.now();
  let bytes = 0;
  while (performance.now() - start < durationMs) {
    a.set(b);
    for (let i = 0; i < N; i += 4) {
      a[i] = b[i] + scalar * c[i];
      a[i + 1] = b[i + 1] + scalar * c[i + 1];
      a[i + 2] = b[i + 2] + scalar * c[i + 2];
      a[i + 3] = b[i + 3] + scalar * c[i + 3];
    }
    bytes += N * 8 * 5;
  }
  const sec = Math.max(0.05, (performance.now() - start) / 1000);
  return { gbs: (bytes / 1e9) / sec, checksum: a[0] };
}

function measurePointerChaseNs(sizeBytes, durationMs) {
  const N = Math.max(1024, Math.floor(sizeBytes / 4));
  const ring = new Uint32Array(N);
  const idx = new Uint32Array(N);
  for (let i = 0; i < N; i++) idx[i] = i;
  let seed = (0x243f6a88 ^ N) >>> 0;
  for (let i = N - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % i;
    const tmp = idx[i]; idx[i] = idx[j]; idx[j] = tmp;
  }
  for (let i = 0; i < N; i++) ring[idx[i]] = idx[(i + 1) % N];

  const start = performance.now();
  let cur = 0, hops = 0;
  while (performance.now() - start < durationMs) {
    for (let k = 0; k < 200000; k++) cur = ring[cur];
    hops += 200000;
  }
  const ms = Math.max(1, performance.now() - start);
  return Number(((ms * 1e6) / Math.max(hops, 1)).toFixed(1));
}

function benchCacheStaircase(durationMs) {
  const slice = Math.max(180, durationMs / 4);
  const l1_32k = measurePointerChaseNs(32 * 1024, slice);
  const l2_512k = measurePointerChaseNs(512 * 1024, slice);
  const l3_4m = measurePointerChaseNs(4 * 1024 * 1024, slice);
  const dram_32m = measurePointerChaseNs(32 * 1024 * 1024, slice * 1.2);
  return { l1_32k, l2_512k, l3_4m, dram_32m };
}

function benchExtremeFp64(durationMs) {
  // 128x128 unrolled dense FP64 matrix multiply — saturates CPU FPU pipelines & L2 cache at 100% TDP
  const N = 128;
  const a = new Float64Array(N * N);
  const b = new Float64Array(N * N);
  const c = new Float64Array(N * N);
  for (let i = 0; i < N * N; i++) {
    a[i] = ((i * 19 + 7) % 97) * 0.011;
    b[i] = ((i * 29 + 13) % 89) * 0.013;
  }
  const start = performance.now();
  let ops = 0;
  const flopsPerIter = 2 * N * N * N;
  while (performance.now() - start < durationMs) {
    for (let i = 0; i < N; i++) {
      const rowA = i * N;
      const rowC = i * N;
      for (let k = 0; k < N; k++) {
        const aik = a[rowA + k];
        const rowB = k * N;
        for (let j = 0; j < N; j += 4) {
          c[rowC + j]     += aik * b[rowB + j];
          c[rowC + j + 1] += aik * b[rowB + j + 1];
          c[rowC + j + 2] += aik * b[rowB + j + 2];
          c[rowC + j + 3] += aik * b[rowB + j + 3];
        }
      }
    }
    ops += flopsPerIter;
    // Prevent denormals / infinity over long extreme burn
    c[0] *= 0.0001;
  }
  const sec = Math.max(0.05, (performance.now() - start) / 1000);
  return { gflops: (ops / 1e9) / sec, checksum: c[0] };
}

async function benchExtremeWasmCrypto(durationMs) {
  const fn = getWasmBench();
  const hasCrypto = Boolean(self.crypto && self.crypto.subtle);
  const data = new Uint8Array(256 * 1024);
  for (let i = 0; i < data.length; i += 257) data[i] = (i * 41) & 255;
  let key = null;
  if (hasCrypto) {
    try {
      key = await self.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt"]);
    } catch {}
  }
  const iv = new Uint8Array(12);
  const start = performance.now();
  let units = 0, acc = 0, round = 0;
  while (performance.now() - start < durationMs) {
    if (fn) {
      acc ^= fn(1200000);
    } else {
      let x = 0x12345678 ^ round;
      for (let i = 0; i < 600000; i++) x = (Math.imul(x, 1664525) + 1013904223) | 0;
      acc ^= x;
    }
    units += 1.2;
    if (key) {
      iv[0] = round & 255;
      iv[1] = (round >> 8) & 255;
      await self.crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data);
      await self.crypto.subtle.digest("SHA-256", data);
      units += 0.9;
    }
    round++;
  }
  const sec = Math.max(0.05, (performance.now() - start) / 1000);
  return { gops: (units / 1000) / sec, checksum: acc };
}

self.onmessage = async (e) => {
  const { task, durationMs } = e.data;
  try {
    if (task === "int_sieve") self.postMessage(benchIntSieve(durationMs));
    else if (task === "fp64_gemm") self.postMessage(benchFp64Gemm(durationMs));
    else if (task === "fp32_nbody") self.postMessage(benchFp32Nbody(durationMs));
    else if (task === "wasm_native") self.postMessage(benchWasm(durationMs));
    else if (task === "crypto") self.postMessage(await benchCrypto(durationMs));
    else if (task === "compress_json") self.postMessage(benchCompressJson(durationMs));
    else if (task === "raytrace") self.postMessage(benchRaytrace(durationMs));
    else if (task === "mem_read") self.postMessage(benchMemSeqRead(durationMs));
    else if (task === "mem_write") self.postMessage(benchMemSeqWrite(durationMs));
    else if (task === "mem_triad") self.postMessage(benchMemStreamTriad(durationMs));
    else if (task === "cache_staircase") self.postMessage(benchCacheStaircase(durationMs));
    else if (task === "extreme_fp64") self.postMessage(benchExtremeFp64(durationMs));
    else if (task === "extreme_wasm_crypto") self.postMessage(await benchExtremeWasmCrypto(durationMs));
  } catch (err) {
    self.postMessage({ error: String(err && err.message || err) });
  }
};
`;

function createWorker() {
  const blob = new Blob([WORKER_SOURCE], { type: "application/javascript" });
  const url = URL.createObjectURL(blob);
  const w = new Worker(url);
  w._blobUrl = url;
  return w;
}

function killWorker(w) {
  try { w.terminate(); } catch {}
  if (w._blobUrl) URL.revokeObjectURL(w._blobUrl);
}

function runWorker(task, durationMs, signal) {
  return new Promise((resolve, reject) => {
    const w = createWorker();
    const onAbort = () => {
      killWorker(w);
      reject(new DOMException("Aborted", "AbortError"));
    };
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
    }
    w.onmessage = (e) => {
      if (signal) signal.removeEventListener("abort", onAbort);
      killWorker(w);
      if (e.data && e.data.error) reject(new Error(e.data.error));
      else resolve(e.data);
    };
    w.onerror = (err) => {
      if (signal) signal.removeEventListener("abort", onAbort);
      killWorker(w);
      reject(err);
    };
    w.postMessage({ task, durationMs });
  });
}

function runParallelWorkers(task, count, durationMs, signal) {
  return Promise.all(Array.from({ length: count }, () => runWorker(task, durationMs, signal)));
}

function geoMean(nums) {
  const valid = nums.filter((n) => Number.isFinite(n) && n > 0);
  if (!valid.length) return 100;
  const sumLog = valid.reduce((s, n) => s + Math.log(n), 0);
  return Math.round(Math.exp(sumLog / valid.length));
}

function clampScore(val, max = 2000000) {
  return Math.min(max, Math.max(80, Math.round(val)));
}

// ============================================================
// GPU BENCHMARKS (High-Duty-Cycle Adaptive FBO + iOS Safari Safe)
// ============================================================
const SYNC_PX = new Uint8Array(4);

function isMobileOrSafari() {
  const ua = navigator.userAgent || "";
  const isIOS = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1);
  const isAndroidOrHarmony = /Android|HarmonyOS|OpenHarmony/i.test(ua);
  const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|Edg/i.test(ua);
  return { isIOS, isMobile: isIOS || isAndroidOrHarmony, isSafari };
}

function fastYield() {
  return new Promise((resolve) => {
    if (typeof MessageChannel !== "undefined") {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => resolve();
      ch.port2.postMessage(0);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function rafYield() {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(finish);
      setTimeout(finish, 48); // fallback if tab is headless/backgrounded
    } else {
      setTimeout(finish, 16);
    }
  });
}

function withTimeout(promise, ms, label = "GPU op") {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    Promise.resolve(promise).then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });
}

function gpuSync(gl) {
  // 1x1 readPixels forces a genuine GPU fence drain across D3D11, Metal, Vulkan, OpenGL ES & iOS Safari
  gl.flush();
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, SYNC_PX);
}

function getFragPrecision(gl) {
  try {
    const fmt = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    if (fmt && fmt.precision > 0) return "highp";
  } catch {}
  return "mediump";
}

function createGL(canvas) {
  // Note: preserveDrawingBuffer: false avoids iOS Safari IOSurface double-copy stalls & context loss!
  const attrs = {
    antialias: false,
    alpha: false,
    depth: true,
    stencil: false,
    powerPreference: "high-performance",
    preserveDrawingBuffer: false,
    failIfMajorPerformanceCaveat: false,
  };
  const tryCtx = (el) => {
    if (!el) return null;
    try {
      return el.getContext("webgl2", attrs)
        || el.getContext("webgl", attrs)
        || el.getContext("experimental-webgl", attrs);
    } catch {
      return null;
    }
  };
  let gl = tryCtx(canvas);
  if (!gl) {
    // Fallback to a fresh detached canvas (recovers if visible canvas lost context or failed layout on iOS Safari)
    const fallback = document.createElement("canvas");
    fallback.width = 640;
    fallback.height = 400;
    gl = tryCtx(fallback);
  }
  if (gl && gl.canvas && !gl.canvas._uxbCtxBound) {
    gl.canvas._uxbCtxBound = true;
    gl.canvas.addEventListener("webglcontextlost", (e) => e.preventDefault(), false);
  }
  return gl;
}

function createOffscreenTarget(gl, reqW, reqH, withDepth = false) {
  try {
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048;
    const maxRb = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 2048;
    const w = Math.max(256, Math.min(reqW, maxTex, maxRb));
    const h = Math.max(256, Math.min(reqH, maxTex, maxRb));
    const fbo = gl.createFramebuffer();
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    let depthRb = null;
    if (withDepth) {
      depthRb = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, depthRb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRb);
    }
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      if (depthRb) gl.deleteRenderbuffer(depthRb);
      gl.deleteTexture(tex);
      gl.deleteFramebuffer(fbo);
      return null;
    }
    return {
      fbo,
      tex,
      depthRb,
      width: w,
      height: h,
      destroy() {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        if (depthRb) gl.deleteRenderbuffer(depthRb);
        gl.deleteTexture(tex);
        gl.deleteFramebuffer(fbo);
      },
    };
  } catch {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return null;
  }
}

/**
 * Adaptive high-duty-cycle GPU loop:
 * Scales draws-per-burst dynamically so each GPU submission runs ~85ms (48ms on mobile/iOS)
 * at 95–100% real GPU load without triggering mobile Metal watchdog or setTimeout(0) 4ms throttling!
 */
async function runAdaptiveGpuLoop({ gl, target, durationMs, signal, drawOne, drawPreview, maxBatch = 160 }) {
  const { isMobile, isIOS } = isMobileOrSafari();
  const targetBurstMs = isIOS ? 42 : isMobile ? 55 : 88;
  const fboW = target ? target.width : gl.canvas.width;
  const fboH = target ? target.height : gl.canvas.height;

  // Warmup single draw to compile pipeline & calibrate GPU speed
  if (target) gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
  gl.viewport(0, 0, fboW, fboH);
  const w0 = performance.now();
  drawOne(0);
  gpuSync(gl);
  const singleMs = Math.max(0.25, performance.now() - w0);

  let batch = Math.max(1, Math.min(maxBatch, Math.round(targetBurstMs / singleMs)));
  let totalDraws = 0;
  let lastPreviewAt = performance.now();
  const start = performance.now();

  while (performance.now() - start < durationMs) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (gl.isContextLost()) break;

    if (target) gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, fboW, fboH);

    const b0 = performance.now();
    for (let k = 0; k < batch; k++) {
      drawOne(totalDraws++);
    }
    gpuSync(gl);
    const bMs = Math.max(0.2, performance.now() - b0);

    // Smoothly adjust burst size to keep GPU ~95-99% busy while staying safely below watchdog/TDR limits
    const ratio = targetBurstMs / bMs;
    const nextBatch = Math.round(batch * Math.max(0.45, Math.min(2.2, ratio)));
    batch = Math.max(1, Math.min(maxBatch, nextBatch));

    const now = performance.now();
    if (now - lastPreviewAt >= 135) {
      if (target) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
        drawPreview ? drawPreview(totalDraws) : drawOne(totalDraws);
      }
      lastPreviewAt = now;
      await rafYield();
    } else {
      await fastYield();
    }
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const sec = Math.max(0.05, (performance.now() - start) / 1000);
  return { totalDraws, sec, width: fboW, height: fboH };
}

function buildProgram(gl, vsSrc, fsSrc) {
  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      gl.deleteShader(s);
      return null;
    }
    return s;
  };
  const vs = compile(gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    gl.deleteProgram(p);
    return null;
  }
  return p;
}

const FULLSCREEN_VS = `
  attribute vec2 p;
  varying vec2 uv;
  void main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }
`;

async function gpuBenchFractalAlu(gl, durationMs, signal) {
  const prec = getFragPrecision(gl);
  const fs = `
    precision ${prec} float;
    varying vec2 uv;
    uniform float u_t;
    void main() {
      vec2 z = (uv - 0.5) * 2.5;
      vec2 c = vec2(-0.745 + sin(u_t) * 0.05, 0.186 + cos(u_t * 1.3) * 0.05);
      vec3 acc = vec3(0.0);
      for (int i = 0; i < 96; i++) {
        z = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) + c;
        float m2 = dot(z, z);
        acc += vec3(sin(z.x + u_t), cos(z.y - u_t), exp(-m2 * 0.35));
        if (m2 > 16.0) z *= 0.25;
      }
      vec3 col = 0.5 + 0.5 * cos(acc * 0.08 + vec3(0.2, 1.4, 2.7));
      gl_FragColor = vec4(col, 1.0);
    }
  `;
  const prog = buildProgram(gl, FULLSCREEN_VS, fs);
  if (!prog) return null;
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const uT = gl.getUniformLocation(prog, "u_t");

  const { isMobile } = isMobileOrSafari();
  const target = createOffscreenTarget(gl, isMobile ? 768 : 1024, isMobile ? 768 : 1024, false);
  try {
    const { totalDraws, sec, width, height } = await runAdaptiveGpuLoop({
      gl,
      target,
      durationMs,
      signal,
      drawOne: (f) => {
        gl.uniform1f(uT, f * 0.04);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      },
    });
    const pixels = width * height;
    const gflops = (totalDraws * pixels * 96 * 14 / 1e9) / sec;
    return { score: clampScore(gflops * 135), value: Number(gflops.toFixed(1)), unit: "GFLOPS" };
  } finally {
    if (target) target.destroy();
    gl.deleteBuffer(buf);
    gl.deleteProgram(prog);
  }
}

async function gpuBenchRaymarch3D(gl, durationMs, signal) {
  const prec = getFragPrecision(gl);
  const fs = `
    precision ${prec} float;
    varying vec2 uv;
    uniform float u_t;
    float sdTorus(vec3 p, vec2 t) { vec2 q = vec2(length(p.xz) - t.x, p.y); return length(q) - t.y; }
    float map(vec3 p) {
      float c = cos(u_t), s = sin(u_t);
      p.xz = mat2(c, -s, s, c) * p.xz;
      p.xy = mat2(cos(u_t*0.7), -sin(u_t*0.7), sin(u_t*0.7), cos(u_t*0.7)) * p.xy;
      float d1 = sdTorus(p, vec2(0.85, 0.28));
      float d2 = length(p - vec3(sin(u_t*2.0)*0.55, cos(u_t*1.6)*0.45, 0.0)) - 0.38;
      float d3 = p.y + 1.35;
      return min(min(d1, d2), d3);
    }
    vec3 calcNormal(vec3 p) {
      vec2 e = vec2(0.002, -0.002);
      return normalize(e.xyy * map(p + e.xyy) + e.yyx * map(p + e.yyx) + e.yxy * map(p + e.yxy) + e.xxx * map(p + e.xxx));
    }
    void main() {
      vec2 p = (uv - 0.5) * vec2(1.6, 1.0);
      vec3 ro = vec3(0.0, 0.15, 2.7);
      vec3 rd = normalize(vec3(p, -1.4));
      float t = 0.0;
      for (int i = 0; i < 64; i++) {
        float h = map(ro + rd * t);
        if (h < 0.0015 || t > 14.0) break;
        t += h;
      }
      vec3 col = mix(vec3(0.08, 0.10, 0.14), vec3(0.16, 0.21, 0.29), uv.y);
      if (t < 14.0) {
        vec3 pos = ro + rd * t;
        vec3 n = calcNormal(pos);
        vec3 l = normalize(vec3(0.6, 0.85, 0.55));
        float diff = max(dot(n, l), 0.0);
        float spec = pow(max(dot(reflect(-l, n), -rd), 0.0), 36.0);
        float fres = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);
        col = vec3(0.12, 0.36, 0.78) * diff + vec3(0.88, 0.93, 1.0) * spec + vec3(0.35, 0.52, 0.82) * fres * 0.5;
      }
      gl_FragColor = vec4(pow(col, vec3(0.85)), 1.0);
    }
  `;
  const prog = buildProgram(gl, FULLSCREEN_VS, fs);
  if (!prog) return null;
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const uT = gl.getUniformLocation(prog, "u_t");

  const { isMobile } = isMobileOrSafari();
  const target = createOffscreenTarget(gl, isMobile ? 640 : 1024, isMobile ? 480 : 640, false);
  try {
    const { totalDraws, sec, width, height } = await runAdaptiveGpuLoop({
      gl,
      target,
      durationMs,
      signal,
      drawOne: (f) => {
        gl.uniform1f(uT, f * 0.05);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      },
    });
    // Normalize FPS to 640x400 reference pixel count so high-res FBO scaling remains fair across all GPUs
    const normFps = (totalDraws / sec) * ((width * height) / (640 * 400));
    return { score: clampScore(normFps * 62), value: Number(normFps.toFixed(1)), unit: "FPS (eq)" };
  } finally {
    if (target) target.destroy();
    gl.deleteBuffer(buf);
    gl.deleteProgram(prog);
  }
}

async function gpuBenchGeometryTris(gl, durationMs, signal) {
  // High-density 3D wave torus mesh (~153,600 triangles per draw)
  const vs = `
    attribute vec3 pos;
    attribute vec3 norm;
    uniform float u_t;
    varying vec3 vNorm;
    void main() {
      float c = cos(u_t), s = sin(u_t);
      vec3 p = pos;
      p.xz = mat2(c, -s, s, c) * p.xz;
      p.yz = mat2(cos(u_t*0.6), -sin(u_t*0.6), sin(u_t*0.6), cos(u_t*0.6)) * p.yz;
      vec3 n = norm;
      n.xz = mat2(c, -s, s, c) * n.xz;
      vNorm = normalize(n);
      float z = p.z - 2.6;
      gl_Position = vec4(p.x * 1.45, p.y * 2.1, z * 0.2, -z);
    }
  `;
  const fs = `
    precision mediump float;
    varying vec3 vNorm;
    void main() {
      float d = max(dot(vNorm, normalize(vec3(0.5, 0.8, 0.6))), 0.12);
      gl_FragColor = vec4(vec3(0.22, 0.72, 0.98) * d + vec3(0.08, 0.1, 0.24), 1.0);
    }
  `;
  const prog = buildProgram(gl, vs, fs);
  if (!prog) return null;

  const U = 160, V = 160;
  const verts = new Float32Array(U * V * 6);
  let ptr = 0;
  for (let i = 0; i < U; i++) {
    const a = (i / U) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    for (let j = 0; j < V; j++) {
      const b = (j / V) * Math.PI * 2;
      const cb = Math.cos(b), sb = Math.sin(b);
      const r = 0.78 + 0.26 * cb;
      verts[ptr++] = r * ca;
      verts[ptr++] = 0.26 * sb;
      verts[ptr++] = r * sa;
      verts[ptr++] = cb * ca;
      verts[ptr++] = sb;
      verts[ptr++] = cb * sa;
    }
  }
  const indices = new Uint32Array(U * V * 6);
  const useU32 = (typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext)
    || Boolean(gl.getExtension("OES_element_index_uint"));
  const indexArr = useU32 ? indices : new Uint16Array(Math.min(U * V * 6, 65000));
  let ip = 0;
  const maxVerts = useU32 ? U * V : 10000;
  const uLim = useU32 ? U : 100;
  const vLim = useU32 ? V : 100;
  for (let i = 0; i < uLim; i++) {
    const ni = (i + 1) % uLim;
    for (let j = 0; j < vLim; j++) {
      const nj = (j + 1) % vLim;
      const a = i * vLim + j, b = ni * vLim + j, c = ni * vLim + nj, d = i * vLim + nj;
      if (ip + 6 <= indexArr.length && d < maxVerts) {
        indexArr[ip++] = a; indexArr[ip++] = b; indexArr[ip++] = c;
        indexArr[ip++] = a; indexArr[ip++] = c; indexArr[ip++] = d;
      }
    }
  }
  const trisPerDraw = Math.floor(ip / 3);

  gl.useProgram(prog);
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
  const ibo = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indexArr.subarray(0, ip), gl.STATIC_DRAW);

  const pLoc = gl.getAttribLocation(prog, "pos");
  const nLoc = gl.getAttribLocation(prog, "norm");
  gl.enableVertexAttribArray(pLoc);
  gl.vertexAttribPointer(pLoc, 3, gl.FLOAT, false, 24, 0);
  gl.enableVertexAttribArray(nLoc);
  gl.vertexAttribPointer(nLoc, 3, gl.FLOAT, false, 24, 12);
  const uT = gl.getUniformLocation(prog, "u_t");

  gl.enable(gl.DEPTH_TEST);
  const idxType = useU32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
  const { isMobile } = isMobileOrSafari();
  const target = createOffscreenTarget(gl, isMobile ? 640 : 1024, isMobile ? 480 : 640, true);
  try {
    const { totalDraws, sec } = await runAdaptiveGpuLoop({
      gl,
      target,
      durationMs,
      signal,
      drawOne: (step) => {
        gl.clearColor(0.03, 0.05, 0.1, 1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        for (let layer = 0; layer < 3; layer++) {
          gl.uniform1f(uT, step * 0.04 + layer * 0.5);
          gl.drawElements(gl.TRIANGLES, ip, idxType, 0);
        }
      },
    });
    const mtris = ((totalDraws * 3 * trisPerDraw) / 1e6) / sec;
    return { score: clampScore(mtris * 260), value: Number(mtris.toFixed(1)), unit: "MTris/s" };
  } finally {
    gl.disable(gl.DEPTH_TEST);
    gl.disableVertexAttribArray(nLoc);
    if (target) target.destroy();
    gl.deleteBuffer(vbo);
    gl.deleteBuffer(ibo);
    gl.deleteProgram(prog);
  }
}

async function gpuBenchTextureFill(gl, durationMs, signal) {
  const TEX = 1024;
  const data = new Uint8Array(TEX * TEX * 4);
  for (let y = 0; y < TEX; y++) {
    for (let x = 0; x < TEX; x++) {
      const i = (y * TEX + x) * 4;
      data[i] = (x ^ y) & 255;
      data[i + 1] = ((x * 3 + y) & 255);
      data[i + 2] = 200;
      data[i + 3] = 96;
    }
  }
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, TEX, TEX, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  const fs = `
    precision mediump float;
    varying vec2 uv;
    uniform sampler2D u_tex;
    uniform float u_t;
    void main() {
      vec2 a = fract(uv * 2.0 + vec2(u_t, -u_t * 0.7));
      vec2 b = fract(uv * 4.0 + vec2(-u_t * 0.5, u_t * 1.1));
      vec4 c = texture2D(u_tex, a) * 0.5 + texture2D(u_tex, b) * 0.5;
      gl_FragColor = vec4(c.rgb * vec3(0.35, 0.85, 1.0), 0.35);
    }
  `;
  const prog = buildProgram(gl, FULLSCREEN_VS, fs);
  if (!prog) {
    gl.deleteTexture(tex);
    return null;
  }
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const uT = gl.getUniformLocation(prog, "u_t");

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  const { isMobile } = isMobileOrSafari();
  const target = createOffscreenTarget(gl, isMobile ? 768 : 1024, isMobile ? 768 : 1024, false);
  try {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const { totalDraws, sec, width, height } = await runAdaptiveGpuLoop({
      gl,
      target,
      durationMs,
      signal,
      drawOne: (step) => {
        for (let layer = 0; layer < 16; layer++) {
          gl.uniform1f(uT, (step * 16 + layer) * 0.015);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      },
    });
    const gpix = (totalDraws * 16 * width * height / 1e9) / sec;
    return { score: clampScore(gpix * 9200), value: Number(gpix.toFixed(2)), unit: "GPix/s" };
  } finally {
    gl.disable(gl.BLEND);
    if (target) target.destroy();
    gl.deleteTexture(tex);
    gl.deleteBuffer(buf);
    gl.deleteProgram(prog);
  }
}

async function gpuBenchWebGPUCompute(durationMs, signal, extreme = false) {
  let device = null, storageBuf = null, readbackBuf = null;
  try {
    if (!navigator.gpu?.requestAdapter) return null;
    const adapter = await withTimeout(
      navigator.gpu.requestAdapter({ powerPreference: "high-performance" }),
      4000,
      "WebGPU adapter"
    );
    if (!adapter) return null;
    device = await withTimeout(adapter.requestDevice(), 4000, "WebGPU device");

    const { isMobile } = isMobileOrSafari();
    const COUNT = extreme ? (isMobile ? 1048576 : 4194304) : (isMobile ? 262144 : 1048576);
    const ITERS = extreme ? 256 : 128;
    const wgsl = `
      @group(0) @binding(0) var<storage, read_write> data: array<vec4<f32>>;
      @compute @workgroup_size(64)
      fn main(@builtin(global_invocation_id) id: vec3<u32>) {
        let idx = id.x;
        if (idx >= ${COUNT / 4}u) { return; }
        var v = data[idx];
        let a = vec4<f32>(1.000123, 0.999871, 1.000231, 0.999743);
        let b = vec4<f32>(0.00031, -0.00029, 0.00017, -0.00019);
        for (var i = 0u; i < ${ITERS}u; i = i + 1u) {
          v = fma(v, a, b);
          v = fma(v, vec4<f32>(0.99991), vec4<f32>(0.00011));
        }
        data[idx] = v;
      }
    `;
    storageBuf = device.createBuffer({
      size: COUNT * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    readbackBuf = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const init = new Float32Array(COUNT);
    for (let i = 0; i < COUNT; i += 17) init[i] = 1.0 + (i % 97) * 0.01;
    init[0] = 1.25;
    device.queue.writeBuffer(storageBuf, 0, init);

    const pipeline = device.createComputePipeline({
      layout: "auto",
      compute: { module: device.createShaderModule({ code: wgsl }), entryPoint: "main" },
    });
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: storageBuf } }],
    });

    const groups = Math.ceil((COUNT / 4) / 64);
    const targetBurstMs = isMobile ? 55 : 95;
    let dispatchesPerBurst = extreme ? 16 : 8;
    let totalDispatches = 0;
    let verifiedCompute = false;

    const start = performance.now();
    while (performance.now() - start < durationMs) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const b0 = performance.now();
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      for (let k = 0; k < dispatchesPerBurst; k++) {
        pass.dispatchWorkgroups(groups);
        totalDispatches++;
      }
      pass.end();
      enc.copyBufferToBuffer(storageBuf, 0, readbackBuf, 0, 64);
      device.queue.submit([enc.finish()]);
      await withTimeout(readbackBuf.mapAsync(GPUMapMode.READ), 6000, "WebGPU mapAsync");
      const sample = new Float32Array(readbackBuf.getMappedRange(0, 64));
      if (Number.isFinite(sample[0]) && Math.abs(sample[0] - init[0]) > 1e-4) {
        verifiedCompute = true;
      }
      readbackBuf.unmap();
      const bMs = Math.max(0.5, performance.now() - b0);
      dispatchesPerBurst = Math.max(2, Math.min(512, Math.round(dispatchesPerBurst * Math.max(0.5, Math.min(2.2, targetBurstMs / bMs)))));
    }
    const sec = Math.max(0.05, (performance.now() - start) / 1000);
    // COUNT floats * ITERS * 4 flops (2 FMAs) per dispatch
    const gflops = (totalDispatches * COUNT * ITERS * 4 / 1e9) / sec;
    if (!verifiedCompute) return null;
    const mult = extreme ? 10 : 36;
    return {
      score: clampScore(gflops * mult),
      value: Number(gflops.toFixed(1)),
      unit: extreme ? "GFLOPS (WGSL 极限)" : "GFLOPS (WGSL)",
    };
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    return null;
  } finally {
    try { readbackBuf?.destroy(); } catch {}
    try { storageBuf?.destroy(); } catch {}
    try { device?.destroy(); } catch {}
  }
}

async function gpuBenchPsoCompile(gl, signal) {
  // Compiles 16 distinct complex fragment shaders with a valid bound fullscreen quad VBO (iOS Safari safe!)
  const prec = getFragPrecision(gl);
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);

  const start = performance.now();
  let compiled = 0;
  try {
    for (let i = 0; i < 16; i++) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (gl.isContextLost()) break;
      const fs = `
        precision ${prec} float;
        varying vec2 uv;
        uniform float u_t;
        float f${i}(vec3 p) {
          vec3 q = sin(p * ${(1.3 + i * 0.17).toFixed(2)}) * cos(p.yzx * ${(1.7 + i * 0.13).toFixed(2)});
          return dot(q, q) + length(p) - ${(0.6 + i * 0.03).toFixed(2)};
        }
        void main() {
          vec3 p = vec3(uv * 2.0 - 1.0, u_t * 0.1 + ${(i * 0.11).toFixed(2)});
          float acc = 0.0;
          for (int k = 0; k < ${12 + (i % 5) * 2}; k++) {
            acc += f${i}(p + vec3(float(k) * 0.07));
            p = p.yzx * 0.91 + vec3(acc * 0.01);
          }
          gl_FragColor = vec4(fract(vec3(acc, acc * 0.5, acc * 0.25)), 1.0);
        }
      `;
      const prog = buildProgram(gl, FULLSCREEN_VS, fs);
      if (prog) {
        gl.useProgram(prog);
        const loc = gl.getAttribLocation(prog, "p");
        if (loc >= 0) {
          gl.enableVertexAttribArray(loc);
          gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gpuSync(gl);
        gl.deleteProgram(prog);
        compiled++;
      }
      await fastYield();
    }
  } finally {
    gl.deleteBuffer(vbo);
  }
  if (compiled === 0) return null;
  const avgMs = Math.max(0.5, (performance.now() - start) / compiled);
  const score = clampScore(95000 / Math.max(avgMs, 1.0));
  return { score, value: Number(avgMs.toFixed(1)), unit: "ms/PSO" };
}

// ---- EXTREME GPU BURN-IN KERNELS (95-100% Real GPU Saturation) ----
async function gpuBenchExtremeFp32Burn(gl, durationMs, signal) {
  const prec = getFragPrecision(gl);
  const fs = `
    precision ${prec} float;
    varying vec2 uv;
    uniform float u_t;
    void main() {
      vec4 v = vec4(uv * 2.0 - 1.0, sin(u_t) * 0.5, cos(u_t) * 0.5);
      vec4 k1 = vec4(1.0007, 0.9993, 1.0011, 0.9989);
      vec4 k2 = vec4(0.0031, -0.0029, 0.0017, -0.0023);
      vec3 acc = vec3(0.0);
      for (int i = 0; i < 256; i++) {
        v = v * k1 + k2;
        v.xy = vec2(v.x * v.x - v.y * v.y, 2.0 * v.x * v.y) * 0.52 + vec2(-0.42, 0.27);
        v.zw = vec2(sin(v.z + v.x), cos(v.w - v.y));
        acc += abs(v.xyz) * 0.004;
      }
      gl_FragColor = vec4(fract(acc + vec3(0.1, 0.3, 0.6)), 1.0);
    }
  `;
  const prog = buildProgram(gl, FULLSCREEN_VS, fs);
  if (!prog) return null;
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const uT = gl.getUniformLocation(prog, "u_t");

  const { isMobile } = isMobileOrSafari();
  const sz = isMobile ? 1024 : 2048;
  const target = createOffscreenTarget(gl, sz, sz, false);
  try {
    const { totalDraws, sec, width, height } = await runAdaptiveGpuLoop({
      gl,
      target,
      durationMs,
      signal,
      maxBatch: 256,
      drawOne: (f) => {
        gl.uniform1f(uT, f * 0.03);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      },
    });
    // ~24 FLOPs per iteration * 256 iters per pixel
    const gflops = (totalDraws * width * height * 256 * 24 / 1e9) / sec;
    return { score: clampScore(gflops * 10), value: Number(gflops.toFixed(1)), unit: "GFLOPS (2K Burn)" };
  } finally {
    if (target) target.destroy();
    gl.deleteBuffer(buf);
    gl.deleteProgram(prog);
  }
}

async function gpuBenchExtremeRaymarch(gl, durationMs, signal) {
  const prec = getFragPrecision(gl);
  const fs = `
    precision ${prec} float;
    varying vec2 uv;
    uniform float u_t;
    float sdTorus(vec3 p, vec2 t) { vec2 q = vec2(length(p.xz) - t.x, p.y); return length(q) - t.y; }
    float sdBox(vec3 p, vec3 b) { vec3 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0); }
    float map(vec3 p) {
      float c = cos(u_t), s = sin(u_t);
      vec3 q = p;
      q.xz = mat2(c, -s, s, c) * q.xz;
      q.xy = mat2(cos(u_t*0.7), -sin(u_t*0.7), sin(u_t*0.7), cos(u_t*0.7)) * q.xy;
      float d1 = sdTorus(q, vec2(0.85, 0.25));
      float d2 = sdBox(q - vec3(sin(u_t*1.5)*0.4, 0.0, 0.0), vec3(0.28));
      float d3 = length(p - vec3(cos(u_t*2.1)*0.7, sin(u_t*1.7)*0.4, 0.2)) - 0.34;
      float d4 = p.y + 1.35;
      return min(min(min(d1, d2), d3), d4);
    }
    vec3 calcNormal(vec3 p) {
      vec2 e = vec2(0.0015, -0.0015);
      return normalize(e.xyy * map(p + e.xyy) + e.yyx * map(p + e.yyx) + e.yxy * map(p + e.yxy) + e.xxx * map(p + e.xxx));
    }
    float softShadow(vec3 ro, vec3 rd) {
      float res = 1.0, t = 0.04;
      for (int i = 0; i < 24; i++) {
        float h = map(ro + rd * t);
        res = min(res, 8.0 * h / t);
        t += clamp(h, 0.02, 0.3);
        if (res < 0.01 || t > 6.0) break;
      }
      return clamp(res, 0.0, 1.0);
    }
    void main() {
      vec2 p = (uv - 0.5) * vec2(1.6, 1.0);
      vec3 ro = vec3(0.0, 0.2, 2.8);
      vec3 rd = normalize(vec3(p, -1.45));
      float t = 0.0;
      for (int i = 0; i < 112; i++) {
        float h = map(ro + rd * t);
        if (h < 0.001 || t > 14.0) break;
        t += h;
      }
      vec3 col = mix(vec3(0.06, 0.08, 0.12), vec3(0.14, 0.19, 0.27), uv.y);
      if (t < 14.0) {
        vec3 pos = ro + rd * t;
        vec3 n = calcNormal(pos);
        vec3 l = normalize(vec3(0.6, 0.9, 0.55));
        float sh = softShadow(pos + n * 0.005, l);
        float ao = clamp(map(pos + n * 0.15) * 5.0, 0.2, 1.0);
        float diff = max(dot(n, l), 0.0) * sh;
        float spec = pow(max(dot(reflect(-l, n), -rd), 0.0), 48.0) * sh;
        col = (vec3(0.12, 0.42, 0.85) * diff + vec3(0.95, 0.96, 1.0) * spec + vec3(0.12, 0.16, 0.24)) * ao;
      }
      gl_FragColor = vec4(pow(col, vec3(0.85)), 1.0);
    }
  `;
  const prog = buildProgram(gl, FULLSCREEN_VS, fs);
  if (!prog) return null;
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const uT = gl.getUniformLocation(prog, "u_t");

  const { isMobile } = isMobileOrSafari();
  const target = createOffscreenTarget(gl, isMobile ? 896 : 1536, isMobile ? 640 : 1024, false);
  try {
    const { totalDraws, sec, width, height } = await runAdaptiveGpuLoop({
      gl,
      target,
      durationMs,
      signal,
      maxBatch: 96,
      drawOne: (f) => {
        gl.uniform1f(uT, f * 0.04);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      },
    });
    const normFps = (totalDraws / sec) * ((width * height) / (1024 * 640));
    return { score: clampScore(normFps * 18), value: Number(normFps.toFixed(1)), unit: "FPS (RT/AO)" };
  } finally {
    if (target) target.destroy();
    gl.deleteBuffer(buf);
    gl.deleteProgram(prog);
  }
}

async function gpuBenchExtremeVramOverdraw(gl, durationMs, signal) {
  const TEX = 1024;
  const data = new Uint8Array(TEX * TEX * 4);
  for (let y = 0; y < TEX; y++) {
    for (let x = 0; x < TEX; x++) {
      const i = (y * TEX + x) * 4;
      data[i] = (x ^ y) & 255;
      data[i + 1] = ((x * 5 + y * 3) & 255);
      data[i + 2] = ((x + y * 7) & 255);
      data[i + 3] = 80;
    }
  }
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, TEX, TEX, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  const fs = `
    precision mediump float;
    varying vec2 uv;
    uniform sampler2D u_tex;
    uniform float u_t;
    void main() {
      vec2 a = fract(uv * 3.0 + vec2(u_t, -u_t * 0.7));
      vec2 b = fract(uv * 5.0 + vec2(-u_t * 0.6, u_t * 1.1));
      vec2 c = fract(uv * 7.0 + vec2(u_t * 0.4, u_t * 0.9));
      vec4 s = (texture2D(u_tex, a) + texture2D(u_tex, b) + texture2D(u_tex, c)) * 0.3333;
      gl_FragColor = vec4(s.rgb * vec3(0.4, 0.75, 1.0), 0.25);
    }
  `;
  const prog = buildProgram(gl, FULLSCREEN_VS, fs);
  if (!prog) {
    gl.deleteTexture(tex);
    return null;
  }
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const uT = gl.getUniformLocation(prog, "u_t");

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  const { isMobile } = isMobileOrSafari();
  const sz = isMobile ? 1024 : 1536;
  const target = createOffscreenTarget(gl, sz, sz, false);
  try {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const { totalDraws, sec, width, height } = await runAdaptiveGpuLoop({
      gl,
      target,
      durationMs,
      signal,
      maxBatch: 48,
      drawOne: (step) => {
        for (let layer = 0; layer < 48; layer++) {
          gl.uniform1f(uT, (step * 48 + layer) * 0.012);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      },
    });
    const gpix = (totalDraws * 48 * width * height / 1e9) / sec;
    return { score: clampScore(gpix * 1800), value: Number(gpix.toFixed(1)), unit: "GPix/s (48L)" };
  } finally {
    gl.disable(gl.BLEND);
    if (target) target.destroy();
    gl.deleteTexture(tex);
    gl.deleteBuffer(buf);
    gl.deleteProgram(prog);
  }
}

async function benchVsyncCompositor(signal, previewContainer) {
  // Stress GPU layer compositor (CoreAnimation / WindowServer) visibly over 240 frames so sustained pacing is measured
  const host = document.createElement("div");
  host.style.cssText = previewContainer
    ? "position:relative;width:100%;height:204px;overflow:hidden;background:#f4f4f0;"
    : "position:fixed;right:16px;bottom:16px;width:220px;height:120px;overflow:hidden;border-radius:10px;background:#f4f4f0;border:1px solid #d3d3cb;pointer-events:none;z-index:30;";
  const layers = [];
  const palette = ["#141413", "#0a58ca", "#3f3f3c", "#5a7fb8", "#787872"];
  for (let i = 0; i < 64; i++) {
    const el = document.createElement("div");
    const color = palette[i % palette.length];
    el.style.cssText = `position:absolute;width:20px;height:20px;border-radius:5px;background:${color};will-change:transform,opacity;`;
    host.appendChild(el);
    layers.push(el);
  }
  const canvasEl = previewContainer?.querySelector("canvas");
  if (canvasEl) canvasEl.style.display = "none";
  (previewContainer || document.body).appendChild(host);

  try {
    const deltas = [];
    let last = performance.now();
    const vsStart = last;
    await new Promise((resolve, reject) => {
      let frame = 0;
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          clearTimeout(safetyTimer);
          resolve();
        }
      };
      const safetyTimer = setTimeout(done, 6000);
      const w = host.clientWidth || 300;
      const h = host.clientHeight || 190;
      function tick(now) {
        if (settled) return;
        if (signal?.aborted) {
          settled = true;
          clearTimeout(safetyTimer);
          return reject(new DOMException("Aborted", "AbortError"));
        }
        const dt = now - last;
        last = now;
        if (frame > 8 && dt > 0 && dt < 200) deltas.push(dt);
        for (let i = 0; i < layers.length; i++) {
          const ang = frame * 0.065 + i * 0.24;
          const x = w * 0.5 - 10 + Math.cos(ang) * (w * 0.36);
          const y = h * 0.5 - 10 + Math.sin(ang * 1.35) * (h * 0.34);
          layers[i].style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) rotate(${(ang * 36).toFixed(0)}deg)`;
          layers[i].style.opacity = String(0.28 + 0.65 * Math.abs(Math.sin(ang)));
        }
        frame++;
        if (frame >= 240 || now - vsStart >= 5500) return done();
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    });

    if (!deltas.length) return { score: 800, value: 30, unit: "FPS", avgFps: 30, low1Fps: 15, jitterMs: 25 };
    const avgDt = deltas.reduce((a, b) => a + b, 0) / deltas.length;
    const avgFps = 1000 / Math.max(avgDt, 1);
    const sorted = [...deltas].sort((a, b) => b - a);
    const worstDt = sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * 0.05)))];
    const low1Fps = 1000 / Math.max(worstDt, 1);
    const variance = deltas.reduce((s, d) => s + Math.pow(d - avgDt, 2), 0) / deltas.length;
    const jitterMs = Math.sqrt(variance);

    const fpsTerm = Math.min(165, avgFps) * 26;
    const lowTerm = Math.min(165, low1Fps) * 18;
    const jitterPenalty = Math.max(0.35, 1 - jitterMs / 28);
    const score = clampScore((fpsTerm + lowTerm) * jitterPenalty, 30000);
    return {
      score,
      value: Number(avgFps.toFixed(0)),
      unit: `FPS (${jitterMs.toFixed(1)}ms jit)`,
      avgFps: Number(avgFps.toFixed(1)),
      low1Fps: Number(low1Fps.toFixed(1)),
      jitterMs: Number(jitterMs.toFixed(2)),
    };
  } finally {
    host.remove();
    if (canvasEl) canvasEl.style.display = "block";
  }
}

async function benchStorageIO(signal) {
  // Real persistent storage write + readback test (OPFS preferred -> IndexedDB fallback)
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const SIZE = 8 * 1024 * 1024; // 8 MiB payload written & read 4 times = 64 MiB real I/O
  const payload = new Uint8Array(SIZE);
  for (let i = 0; i < SIZE; i += 257) payload[i] = (i * 31) & 255;

  // Try OPFS first (modern Safari / macOS / iPadOS / Chrome)
  try {
    if (navigator.storage?.getDirectory) {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle("unixnu_bench_io.tmp", { create: true });
      const start = performance.now();
      const PASSES = 4;
      for (let pass = 0; pass < PASSES; pass++) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const writable = await handle.createWritable();
        await writable.write(payload);
        await writable.close();
        const file = await handle.getFile();
        const buf = await file.arrayBuffer();
        if (buf.byteLength !== SIZE) throw new Error("Short read");
      }
      const sec = Math.max(0.02, (performance.now() - start) / 1000);
      await root.removeEntry("unixnu_bench_io.tmp").catch(() => {});
      const mbps = (SIZE * PASSES * 2 / (1024 * 1024)) / sec;
      return { score: clampScore(mbps * 14, 200000), value: Number(mbps.toFixed(0)), unit: "MB/s (OPFS)" };
    }
  } catch (err) {
    if (err?.name === "AbortError") throw err;
  }

  // Fallback: IndexedDB binary blob roundtrip
  try {
    const start = performance.now();
    await new Promise((resolve, reject) => {
      const req = indexedDB.open("unixnu_bench_io", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("io");
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction("io", "readwrite");
        tx.objectStore("io").put(payload, "blk");
        tx.oncomplete = () => {
          const rtx = db.transaction("io", "readonly");
          const getReq = rtx.objectStore("io").get("blk");
          getReq.onsuccess = () => {
            db.close();
            indexedDB.deleteDatabase("unixnu_bench_io");
            resolve();
          };
          getReq.onerror = () => reject(getReq.error);
        };
        tx.onerror = () => reject(tx.error);
      };
    });
    const sec = Math.max(0.02, (performance.now() - start) / 1000);
    const mbps = (SIZE * 2 / (1024 * 1024)) / sec;
    return { score: clampScore(mbps * 16, 200000), value: Number(mbps.toFixed(0)), unit: "MB/s (IDB)" };
  } catch {
    return { score: 400, value: 0, unit: "MB/s (Blocked)" };
  }
}

async function benchAudioDsp(signal) {
  // Real WebAudio OfflineAudioContext 48kHz stereo multi-voice DSP graph (tests CoreAudio/DSP stack)
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineCtx) return { score: 300, value: 0, unit: "x RT (No Audio)" };

  const sampleRate = 48000;
  const durationSec = 18;
  const ctx = new OfflineCtx(2, sampleRate * durationSec, sampleRate);
  const comp = ctx.createDynamicsCompressor();
  comp.connect(ctx.destination);

  for (let v = 0; v < 8; v++) {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = v % 2 === 0 ? "sawtooth" : "triangle";
    osc.frequency.setValueAtTime(110 * (v + 1), 0);
    osc.frequency.exponentialRampToValueAtTime(220 * (v + 1), durationSec);
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(1800, 0);
    gain.gain.setValueAtTime(0.08, 0);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(comp);
    osc.start(0);
    osc.stop(durationSec);
  }

  const start = performance.now();
  const rendered = await ctx.startRendering();
  const sec = Math.max(0.01, (performance.now() - start) / 1000);
  const realtimeX = durationSec / sec;
  const peak = rendered.getChannelData(0)[1024] || 0;
  return { score: clampScore(realtimeX * 68, 200000), value: Number(realtimeX.toFixed(1)), unit: "x RT (48kHz)", checksum: peak };
}

export function computeLocalAdaptation({ scores, diagnostics, capabilities, gpuName, gpuBackend, cpuCores }) {
  const checks = {};
  let pts = 0;
  const gpuLow = (gpuName || "").toLowerCase();
  const isSw = gpuBackend === "Software" || /swiftshader|llvmpipe|software|basic render|warp/i.test(gpuLow);

  if (!(scores.gpu || scores.gpu_extreme) || gpuBackend === "None") {
    checks.metal = "missing";
  } else if (isSw) {
    checks.metal = "degraded";
    pts += 8;
  } else if (gpuBackend === "VulkanCompat") {
    checks.metal = "compat";
    pts += 24;
  } else {
    checks.metal = "ok";
    pts += 30;
  }

  if ((cpuCores || 1) <= 1) {
    checks.smp = "missing";
  } else if (scores.cpu_single && scores.cpu_multi) {
    const ratio = scores.cpu_multi / Math.max(scores.cpu_single, 1);
    const stab = diagnostics?.thermalStabilityPct;
    if (ratio < 1.35 || (stab && stab < 75)) { checks.smp = "degraded"; pts += 12; }
    else { checks.smp = "ok"; pts += 20; }
  } else if (scores.cpu_extreme) {
    const stab = diagnostics?.thermalStabilityPct;
    if (stab && stab < 75) { checks.smp = "degraded"; pts += 14; }
    else { checks.smp = "ok"; pts += 20; }
  } else {
    checks.smp = "ok";
    pts += 18;
  }

  const vs = scores.subtests?.apple_vsync_compositor;
  if (vs) {
    if (vs.score >= 2200) { checks.vsync = "ok"; pts += 15; }
    else if (vs.score >= 1100) { checks.vsync = "degraded"; pts += 9; }
    else { checks.vsync = "missing"; pts += 3; }
  } else {
    checks.vsync = checks.metal === "ok" ? "ok" : "degraded";
    pts += checks.vsync === "ok" ? 13 : 7;
  }

  const cr = scores.subtests?.cpu_crypto_aes_sha;
  if (cr) {
    checks.crypto = cr.score >= 1200 ? "ok" : "degraded";
    pts += checks.crypto === "ok" ? 15 : 7;
  } else {
    checks.crypto = capabilities?.webCrypto ? "ok" : "degraded";
    pts += checks.crypto === "ok" ? 13 : 6;
  }

  const codecs = capabilities?.codecs || {};
  const hwCodecs = Object.values(codecs).filter((v) => v === "hw").length;
  if (Object.keys(codecs).length) {
    if (hwCodecs >= 2) { checks.codecs = "ok"; pts += 10; }
    else if (hwCodecs === 1) { checks.codecs = "degraded"; pts += 6; }
    else { checks.codecs = "missing"; }
  } else {
    checks.codecs = "degraded";
    pts += 5;
  }

  const st = scores.subtests?.apple_storage_io;
  const au = scores.subtests?.apple_audio_dsp;
  if (st || au) {
    const okCnt = (st && st.score >= 900 ? 1 : 0) + (au && au.score >= 900 ? 1 : 0);
    checks.io_audio = okCnt === 2 ? "ok" : okCnt === 1 ? "degraded" : "missing";
    pts += okCnt === 2 ? 10 : okCnt === 1 ? 6 : 2;
  } else {
    checks.io_audio = "ok";
    pts += 9;
  }

  return { score: Math.max(0, Math.min(100, Math.round(pts))), checks };
}

export function computeLocalOverall(scores, adaptation) {
  const { cpu_single, cpu_multi, memory, gpu } = scores;
  if (!cpu_single || !cpu_multi || !memory) return null;
  const s = cpu_single / 2000;
  const m = cpu_multi / 6000;
  const mem = memory / 5000;
  let effGpu = gpu ? gpu : 550;
  if (gpu && adaptation?.checks?.metal === "degraded") effGpu *= 0.55;
  const g = effGpu / 8000;
  const adaptFactor = adaptation ? (0.85 + 0.15 * (adaptation.score / 100)) : 1;
  return Math.round(5000 * Math.pow(s, 0.25) * Math.pow(m, 0.3) * Math.pow(mem, 0.15) * Math.pow(g, 0.3) * adaptFactor);
}

async function sha256Hex(text) {
  const enc = new TextEncoder();
  const buf = new Uint8Array(await window.crypto.subtle.digest("SHA-256", enc.encode(text)));
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

function canonicalPayloadString(mode, subtests) {
  const parts = [`mode=${String(mode || "").trim()}`];
  const keys = Object.keys(subtests || {}).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const key of keys) {
    const item = subtests[key] || {};
    let val = Number(item.value);
    if (!Number.isFinite(val) || val < 0) val = 0;
    const milli = Math.floor(val * 1000 + 0.5);
    const unit = String(item.unit || "").trim();
    parts.push(`${key}=${milli}:${unit}`);
  }
  return parts.join("\n");
}

async function computeBoundProof(baseHash, mode, subtests) {
  if (!baseHash || !window.crypto?.subtle) return baseHash || "";
  const payloadDigest = await sha256Hex(canonicalPayloadString(mode, subtests));
  return sha256Hex(`${String(baseHash).trim().toLowerCase()}:${payloadDigest}`);
}

async function computeSequentialProof(nonce, iters = 3000, signal) {
  if (!nonce || !iters || !window.crypto?.subtle) return "";
  const enc = new TextEncoder();
  let hashBuf = new Uint8Array(await window.crypto.subtle.digest("SHA-256", enc.encode(nonce)));
  for (let i = 1; i <= iters; i++) {
    if ((i & 255) === 0 && signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const suffix = enc.encode(`:${i}`);
    const merged = new Uint8Array(hashBuf.length + suffix.length);
    merged.set(hashBuf, 0);
    merged.set(suffix, hashBuf.length);
    hashBuf = new Uint8Array(await window.crypto.subtle.digest("SHA-256", merged));
  }
  return Array.from(hashBuf, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Full Thorough Benchmark Execution
 * @param {string} mode - "overall" | "cpu_single" | "cpu_multi" | "memory" | "gpu"
 * @param {object} opts - { cores, getGpuCanvas, onProgress, onStepDone, challenge, signal }
 */
export async function executeBenchmark(mode, opts) {
  const { cores, getGpuCanvas, onProgress, onStepDone, challenge, signal, capabilities, gpuName, gpuBackend } = opts;
  const workers = Math.min(96, Math.max(1, cores || navigator.hardwareConcurrency || 4));
  const hasWebGPU = Boolean(navigator.gpu?.requestAdapter);

  const plan = [];
  if (mode === "overall" || mode === "cpu_single") {
    plan.push(
      { cat: "cpu_single", key: "cpu_int_sieve", zh: "CPU 单核 · 素数筛与整数分支", en: "CPU 1T · Prime Sieve & Branching" },
      { cat: "cpu_single", key: "cpu_fp64_gemm", zh: "CPU 单核 · FP64 矩阵科学计算", en: "CPU 1T · FP64 Dense GEMM" },
      { cat: "cpu_single", key: "cpu_fp32_nbody", zh: "CPU 单核 · FP32 N-Body 物理向量", en: "CPU 1T · FP32 N-Body Physics" },
      { cat: "cpu_single", key: "cpu_wasm_native", zh: "CPU 单核 · WebAssembly 原生算力", en: "CPU 1T · Native WebAssembly" },
      { cat: "cpu_single", key: "cpu_crypto_aes_sha", zh: "Apple 安全 · AES-256-GCM + SHA-256 加密", en: "Crypto · AES-256-GCM + SHA-256" },
      { cat: "cpu_single", key: "cpu_compress_json", zh: "CPU 单核 · LZ77 压缩与 JSON 解析", en: "CPU 1T · LZ77 Compress & JSON" },
      { cat: "cpu_single", key: "cpu_raytrace_1t", zh: "CPU 单核 · 光线追踪渲染", en: "CPU 1T · Raytracing Kernel" },
    );
  }
  if (mode === "overall" || mode === "cpu_multi") {
    plan.push(
      { cat: "cpu_multi", key: "cpu_multi_int_crypto", zh: `CPU 多核 · 全核整数与密码 (${workers}T)`, en: `CPU ${workers}T · Int & Crypto` },
      { cat: "cpu_multi", key: "cpu_multi_fp64", zh: `CPU 多核 · 全核 FP64 矩阵 (${workers}T)`, en: `CPU ${workers}T · FP64 GEMM` },
      { cat: "cpu_multi", key: "cpu_multi_raytrace", zh: `CPU 多核 · 全核光线追踪 (${workers}T)`, en: `CPU ${workers}T · Tiled Raytracing` },
      { cat: "cpu_multi", key: "cpu_multi_compress", zh: `CPU 多核 · 全核并行压缩 (${workers}T)`, en: `CPU ${workers}T · Parallel LZ77` },
      { cat: "cpu_multi", key: "cpu_multi_sustained", zh: `ArmCpu 调度与稳态 · 5 波 12.5 秒全核持续压测 (${workers}T)`, en: `Scheduler & Thermal · 5-Wave 12.5s Sustained (${workers}T)` },
    );
  }
  if (mode === "overall" || mode === "memory") {
    plan.push(
      { cat: "memory", key: "mem_seq_read", zh: "内存 · 64 MiB 顺序读取带宽", en: "Memory · 64 MiB Seq Read" },
      { cat: "memory", key: "mem_seq_write", zh: "内存 · 64 MiB 顺序写入带宽", en: "Memory · 64 MiB Seq Write" },
      { cat: "memory", key: "mem_stream_triad", zh: "内存 · STREAM Triad 复合带宽", en: "Memory · STREAM Triad BW" },
      { cat: "memory", key: "mem_cache_staircase", zh: "缓存 · L1/L2/L3/DRAM 四级延迟阶梯", en: "Cache · L1/L2/L3/DRAM Staircase" },
      { cat: "memory", key: "mem_multi_bw", zh: "内存 · 多线程聚合总线带宽", en: "Memory · Multi-Thread Aggregate BW" },
      { cat: "memory", key: "apple_storage_io", zh: "Apple 存储 · APFS / OPFS 持久化读写", en: "Storage · Persistent OPFS/APFS I/O" },
      { cat: "memory", key: "apple_audio_dsp", zh: "Apple 音频 · CoreAudio / WebAudio DSP 管线", en: "Audio · 48kHz CoreAudio/DSP Render" },
    );
  }
  if (mode === "overall" || mode === "gpu") {
    plan.push(
      { cat: "gpu", key: "gpu_pso_compile", zh: "GPU 管线 · 16 组通用 / Metal 着色器编译延迟", en: "GPU/Metal · 16-Shader PSO Compile Latency" },
      { cat: "gpu", key: "gpu_shader_fp32", zh: "GPU 通用 · 1K 高载 FP32 复杂着色器算力", en: "GPU · 1K FP32 Fractal Shader ALU" },
      { cat: "gpu", key: "gpu_raymarch_3d", zh: "GPU 通用 · 3D 光线步进实时光照", en: "GPU · 3D SDF Raymarching Scene" },
      { cat: "gpu", key: "gpu_geometry_tris", zh: "GPU 通用 · 15 万三角形 3D 网格光栅化", en: "GPU · 150K Triangle 3D Mesh" },
      { cat: "gpu", key: "gpu_texture_fill", zh: "GPU 通用 · 1K 多层纹理填充率", en: "GPU · 1K Texture Overdraw Fillrate" },
      { cat: "gpu", key: "apple_vsync_compositor", zh: "系统合成 · VSync / CoreAnimation 帧稳压测", en: "Compositor · VSync Frame Pacing & Jitter" },
    );
    if (hasWebGPU) {
      plan.push({ cat: "gpu", key: "gpu_webgpu_compute", zh: "WebGPU 通用计算 · WGSL / Metal / D3D12 / Vulkan", en: "WebGPU Compute · WGSL / Metal / D3D12 / Vulkan" });
    }
  }
  if (mode === "extreme") {
    plan.push(
      { cat: "extreme_cpu", key: "extreme_cpu_fp64", zh: `CPU 极限 · 128×128 FP64 满载矩阵 (${workers}T)`, en: `CPU Extreme · 128×128 FP64 FPU Burn (${workers}T)` },
      { cat: "extreme_cpu", key: "extreme_cpu_wasm_crypto", zh: `CPU 极限 · 全核 WASM + AES/SHA 极限并发 (${workers}T)`, en: `CPU Extreme · All-Core WASM + Crypto (${workers}T)` },
      { cat: "extreme_cpu", key: "extreme_cpu_torture", zh: `CPU 极限 · 5 波 10 秒满载烤机与稳态 (${workers}T)`, en: `CPU Extreme · 5-Wave 10s Thermal Torture (${workers}T)` },
      { cat: "extreme_gpu", key: "extreme_gpu_fp32_burn", zh: "显卡极限 · 2K 高负载 FP32 满载烤机 (256-Iter)", en: "GPU Extreme · 2K FP32 Shader Burn-In (256-Iter)" },
      { cat: "extreme_gpu", key: "extreme_gpu_raymarch", zh: "显卡极限 · 112 步 3D 光追软阴影 + AO 满载", en: "GPU Extreme · 112-Step 3D Raymarching + Soft Shadows" },
      { cat: "extreme_gpu", key: "extreme_gpu_vram_overdraw", zh: "显卡极限 · 48 层 1.5K 纹理填充与显存带宽", en: "GPU Extreme · 48-Layer Texture Overdraw & VRAM BW" },
    );
    if (hasWebGPU) {
      plan.push({ cat: "extreme_gpu", key: "extreme_gpu_webgpu_tflops", zh: "显卡极限 · WebGPU 16MB 矩阵极限算力", en: "GPU Extreme · WebGPU 16MB Compute TFLOPS" });
    }
  }

  const scores = {
    cpu_single: null,
    cpu_multi: null,
    memory: null,
    gpu: null,
    extreme: null,
    cpu_extreme: null,
    gpu_extreme: null,
    overall: null,
    subtests: {},
  };
  const bucket = { cpu_single: [], cpu_multi: [], memory: [], gpu: [], extreme_cpu: [], extreme_gpu: [] };
  const completedFeed = [];
  const diagnostics = { cacheStaircase: null, thermalStabilityPct: null, schedulerBalancePct: null, sustainedWaves: [], workers };

  let gl = null;
  let glCanvas = null;

  const ensureGL = async () => {
    if (gl && !gl.isContextLost()) return gl;
    await rafYield();
    glCanvas = (getGpuCanvas && getGpuCanvas()) || document.createElement("canvas");
    if (glCanvas.width < 64) glCanvas.width = 640;
    if (glCanvas.height < 64) glCanvas.height = 400;
    gl = createGL(glCanvas);
    return gl;
  };

  const report = (idx, step, pctOverride, extra = {}) => {
    const pct = pctOverride !== undefined ? pctOverride : Math.min(99, Math.max(2, Math.round((idx / plan.length) * 100)));
    onProgress?.({
      stage: step.cat,
      stepIndex: idx + 1,
      stepTotal: plan.length,
      stepKey: step.key,
      stepZh: extra.stepZh || step.zh,
      stepEn: extra.stepEn || step.en,
      isGpuLive: (step.cat === "gpu" || step.cat === "extreme_gpu") && !["gpu_webgpu_compute", "extreme_gpu_webgpu_tflops"].includes(step.key),
      pct,
      scores: { ...scores },
      feed: [...completedFeed],
      diagnostics: { ...diagnostics, sustainedWaves: [...diagnostics.sustainedWaves] },
    });
  };

  try {
    for (let i = 0; i < plan.length; i++) {
      const step = plan[i];
      report(i, step);

      let metric = null;

      // ---- CPU SINGLE (3.0–3.2s each to test prime-core pinning & boost sustain) ----
      if (step.key === "cpu_int_sieve") {
        const r = await runWorker("int_sieve", 3000, signal);
        metric = { score: clampScore(r.mops * 1.4, 500000), value: Number(r.mops.toFixed(1)), unit: "MOPS" };
      } else if (step.key === "cpu_fp64_gemm") {
        const r = await runWorker("fp64_gemm", 3200, signal);
        metric = { score: clampScore(r.gflops * 1680, 500000), value: Number(r.gflops.toFixed(2)), unit: "GFLOPS" };
      } else if (step.key === "cpu_fp32_nbody") {
        const r = await runWorker("fp32_nbody", 3000, signal);
        metric = { score: clampScore(r.gflops * 580, 500000), value: Number(r.gflops.toFixed(2)), unit: "GFLOPS" };
      } else if (step.key === "cpu_wasm_native") {
        const r = await runWorker("wasm_native", 3000, signal);
        metric = { score: clampScore(r.mops * 0.46, 500000), value: Number(r.mops.toFixed(0)), unit: r.usedWasm ? "MOPS (WASM)" : "MOPS" };
      } else if (step.key === "cpu_crypto_aes_sha") {
        const r = await runWorker("crypto", 3200, signal);
        metric = { score: clampScore(r.mbps * 1.8, 500000), value: Number(r.mbps.toFixed(0)), unit: "MB/s" };
      } else if (step.key === "cpu_compress_json") {
        const r = await runWorker("compress_json", 3000, signal);
        metric = { score: clampScore(r.mbps * 4.9, 500000), value: Number(r.mbps.toFixed(1)), unit: "MB/s" };
      } else if (step.key === "cpu_raytrace_1t") {
        const r = await runWorker("raytrace", 3200, signal);
        metric = { score: clampScore(r.mrays * 105, 500000), value: Number(r.mrays.toFixed(2)), unit: "MRays/s" };
      }

      // ---- CPU MULTI & SCHEDULER (3.6s each + 5-wave 12.5s sustained stress) ----
      else if (step.key === "cpu_multi_int_crypto") {
        const rs = await runParallelWorkers("wasm_native", workers, 3600, signal);
        const total = rs.reduce((s, r) => s + r.mops, 0);
        metric = { score: clampScore(total * 0.24), value: Number((total / 1000).toFixed(2)), unit: `GOPS (${workers}T)` };
      } else if (step.key === "cpu_multi_fp64") {
        const rs = await runParallelWorkers("fp64_gemm", workers, 3600, signal);
        const total = rs.reduce((s, r) => s + r.gflops, 0);
        metric = { score: clampScore(total * 620), value: Number(total.toFixed(2)), unit: `GFLOPS (${workers}T)` };
      } else if (step.key === "cpu_multi_raytrace") {
        const rs = await runParallelWorkers("raytrace", workers, 3600, signal);
        const total = rs.reduce((s, r) => s + r.mrays, 0);
        metric = { score: clampScore(total * 68), value: Number(total.toFixed(1)), unit: `MRays/s (${workers}T)` };
      } else if (step.key === "cpu_multi_compress") {
        const rs = await runParallelWorkers("compress_json", workers, 3600, signal);
        const total = rs.reduce((s, r) => s + r.mbps, 0);
        metric = { score: clampScore(total * 6.5), value: Number(total.toFixed(0)), unit: `MB/s (${workers}T)` };
      } else if (step.key === "cpu_multi_sustained") {
        // 5 consecutive 2.5s waves (12.5s continuous load) to expose XNU scheduler balance, DVFS ramp & thermal throttling
        const WAVES = 5;
        const waveTotals = [];
        const balanceRatios = [];
        for (let w = 0; w < WAVES; w++) {
          const fracPct = Math.min(99, Math.round(((i + w / WAVES) / plan.length) * 100));
          report(i, step, fracPct, {
            stepZh: `ArmCpu 调度与稳态 · 第 ${w + 1}/${WAVES} 波全核持续压测 (${workers}T)`,
            stepEn: `Scheduler & Thermal · Wave ${w + 1}/${WAVES} Sustained (${workers}T)`,
          });
          const wr = await runParallelWorkers("fp32_nbody", workers, 2500, signal);
          const vals = wr.map((r) => r.gflops).sort((a, b) => a - b);
          const total = vals.reduce((s, v) => s + v, 0);
          waveTotals.push(Number(total.toFixed(2)));
          const median = vals[Math.floor(vals.length / 2)] || 0.001;
          const top = vals[vals.length - 1] || 0.001;
          balanceRatios.push(Math.min(1, median / top));
          diagnostics.sustainedWaves = [...waveTotals];
        }
        const avg = waveTotals.reduce((s, v) => s + v, 0) / waveTotals.length;
        const peakEarly = Math.max(waveTotals[0], waveTotals[1] || waveTotals[0], 0.001);
        const tailLate = Math.min(waveTotals[waveTotals.length - 1], waveTotals[waveTotals.length - 2] || waveTotals[waveTotals.length - 1]);
        const stability = Math.min(100, Math.round((tailLate / peakEarly) * 100));
        const balancePct = Math.min(100, Math.round((balanceRatios.reduce((s, v) => s + v, 0) / balanceRatios.length) * 100));
        diagnostics.thermalStabilityPct = stability;
        diagnostics.schedulerBalancePct = balancePct;
        metric = { score: clampScore(avg * 450), value: stability, unit: `% (${avg.toFixed(1)} GF)` };
      }

      // ---- MEMORY, CACHE & I/O (3.0–3.6s each) ----
      else if (step.key === "mem_seq_read") {
        const r = await runWorker("mem_read", 3000, signal);
        metric = { score: clampScore(r.gbs * 185, 500000), value: Number(r.gbs.toFixed(1)), unit: "GB/s" };
      } else if (step.key === "mem_seq_write") {
        const r = await runWorker("mem_write", 3000, signal);
        metric = { score: clampScore(r.gbs * 165, 500000), value: Number(r.gbs.toFixed(1)), unit: "GB/s" };
      } else if (step.key === "mem_stream_triad") {
        const r = await runWorker("mem_triad", 3200, signal);
        metric = { score: clampScore(r.gbs * 210, 500000), value: Number(r.gbs.toFixed(1)), unit: "GB/s" };
      } else if (step.key === "mem_cache_staircase") {
        const r = await runWorker("cache_staircase", 3600, signal);
        diagnostics.cacheStaircase = r;
        const dramScore = clampScore(420000 / Math.max(r.dram_32m, 5), 500000);
        metric = { score: dramScore, value: r.dram_32m, unit: "ns (32M DRAM)" };
      } else if (step.key === "mem_multi_bw") {
        const mw = Math.min(16, Math.max(2, workers));
        const rs = await runParallelWorkers("mem_triad", mw, 3400, signal);
        const total = rs.reduce((s, r) => s + r.gbs, 0);
        metric = { score: clampScore(total * 85, 500000), value: Number(total.toFixed(1)), unit: `GB/s (${mw}T)` };
      } else if (step.key === "apple_storage_io") {
        metric = await benchStorageIO(signal);
      } else if (step.key === "apple_audio_dsp") {
        metric = await benchAudioDsp(signal);
      }

      // ---- GPU & COMPOSITOR (3.4–4.0s adaptive high-load each + iOS Safari context-loss recovery) ----
      else if (step.cat === "gpu") {
        if (step.key === "gpu_webgpu_compute") {
          metric = await gpuBenchWebGPUCompute(3600, signal, false);
        } else if (step.key === "apple_vsync_compositor") {
          const previewWrap = getGpuCanvas ? getGpuCanvas()?.parentElement : null;
          const vs = await benchVsyncCompositor(signal, previewWrap);
          diagnostics.vsync = { avgFps: vs.avgFps, low1Fps: vs.low1Fps, jitterMs: vs.jitterMs };
          metric = { score: vs.score, value: vs.value, unit: vs.unit };
        } else {
          const activeGl = await ensureGL();
          if (activeGl) {
            if (step.key === "gpu_pso_compile") metric = await gpuBenchPsoCompile(activeGl, signal);
            else if (step.key === "gpu_shader_fp32") metric = await gpuBenchFractalAlu(activeGl, 3600, signal);
            else if (step.key === "gpu_raymarch_3d") metric = await gpuBenchRaymarch3D(activeGl, 4000, signal);
            else if (step.key === "gpu_geometry_tris") metric = await gpuBenchGeometryTris(activeGl, 3600, signal);
            else if (step.key === "gpu_texture_fill") metric = await gpuBenchTextureFill(activeGl, 3400, signal);
          }
        }
      }

      // ---- EXTREME MODE (100% CPU Extreme + 95-100% GPU Extreme Burn-In) ----
      else if (step.cat === "extreme_cpu") {
        if (step.key === "extreme_cpu_fp64") {
          const rs = await runParallelWorkers("extreme_fp64", workers, 7000, signal);
          const total = rs.reduce((s, r) => s + r.gflops, 0);
          metric = { score: clampScore(total * 640), value: Number(total.toFixed(2)), unit: `GFLOPS (${workers}T)` };
        } else if (step.key === "extreme_cpu_wasm_crypto") {
          const rs = await runParallelWorkers("extreme_wasm_crypto", workers, 7000, signal);
          const total = rs.reduce((s, r) => s + r.gops, 0);
          metric = { score: clampScore(total * 650), value: Number(total.toFixed(2)), unit: `GOPS (${workers}T)` };
        } else if (step.key === "extreme_cpu_torture") {
          const WAVES = 5;
          const waveTotals = [];
          const balanceRatios = [];
          for (let w = 0; w < WAVES; w++) {
            const fracPct = Math.min(99, Math.round(((i + w / WAVES) / plan.length) * 100));
            report(i, step, fracPct, {
              stepZh: `CPU 极限烤机 · 第 ${w + 1}/${WAVES} 波全核满载 (${workers}T)`,
              stepEn: `CPU Extreme Torture · Wave ${w + 1}/${WAVES} (${workers}T)`,
            });
            const wr = await runParallelWorkers("extreme_fp64", workers, 2000, signal);
            const vals = wr.map((r) => r.gflops).sort((a, b) => a - b);
            const total = vals.reduce((s, v) => s + v, 0);
            waveTotals.push(Number(total.toFixed(2)));
            const med = vals[Math.floor(vals.length / 2)] || 0.001;
            const top = vals[vals.length - 1] || 0.001;
            balanceRatios.push(Math.min(1, med / top));
            diagnostics.sustainedWaves = [...waveTotals];
          }
          const avg = waveTotals.reduce((s, v) => s + v, 0) / waveTotals.length;
          const peakEarly = Math.max(waveTotals[0], waveTotals[1] || waveTotals[0], 0.001);
          const tailLate = Math.min(waveTotals[waveTotals.length - 1], waveTotals[waveTotals.length - 2] || waveTotals[waveTotals.length - 1]);
          const stability = Math.min(100, Math.round((tailLate / peakEarly) * 100));
          const balancePct = Math.min(100, Math.round((balanceRatios.reduce((s, v) => s + v, 0) / balanceRatios.length) * 100));
          diagnostics.thermalStabilityPct = stability;
          diagnostics.schedulerBalancePct = balancePct;
          metric = { score: clampScore(avg * 680), value: stability, unit: `% (${avg.toFixed(1)} GF)` };
        }
      } else if (step.cat === "extreme_gpu") {
        if (step.key === "extreme_gpu_webgpu_tflops") {
          metric = await gpuBenchWebGPUCompute(6000, signal, true);
        } else {
          const activeGl = await ensureGL();
          if (activeGl) {
            if (step.key === "extreme_gpu_fp32_burn") metric = await gpuBenchExtremeFp32Burn(activeGl, 7500, signal);
            else if (step.key === "extreme_gpu_raymarch") metric = await gpuBenchExtremeRaymarch(activeGl, 7500, signal);
            else if (step.key === "extreme_gpu_vram_overdraw") metric = await gpuBenchExtremeVramOverdraw(activeGl, 6000, signal);
          }
        }
      }

      if (metric) {
        scores.subtests[step.key] = metric;
        // Keep storage/audio/vsync in subtests; only fold core hardware metrics into category score
        if (!["apple_storage_io", "apple_audio_dsp", "apple_vsync_compositor"].includes(step.key)) {
          bucket[step.cat].push(metric.score);
          if (step.cat === "extreme_cpu") {
            scores.cpu_extreme = geoMean(bucket.extreme_cpu);
          } else if (step.cat === "extreme_gpu") {
            scores.gpu_extreme = geoMean(bucket.extreme_gpu);
          } else {
            scores[step.cat] = geoMean(bucket[step.cat]);
          }
          if (scores.cpu_extreme && scores.gpu_extreme) {
            scores.extreme = geoMean([scores.cpu_extreme, scores.gpu_extreme]);
          } else if (scores.cpu_extreme || scores.gpu_extreme) {
            scores.extreme = scores.cpu_extreme || scores.gpu_extreme;
          }
        }
        completedFeed.unshift({
          key: step.key,
          cat: step.cat,
          zh: step.zh,
          en: step.en,
          ...metric,
        });
      }

      onStepDone?.(step);
      report(i + 1, step, Math.round(((i + 1) / plan.length) * 100));
    }
  } finally {
    if (gl) {
      const lose = gl.getExtension("WEBGL_lose_context");
      if (lose) lose.loseContext();
    }
  }

  let proofHash = "";
  if (challenge?.nonce) {
    const baseHash = await computeSequentialProof(challenge.nonce, challenge.challenge_iters || 3000, signal);
    proofHash = Number(challenge.proof_version || 1) >= 2
      ? await computeBoundProof(baseHash, mode, scores.subtests || {})
      : baseHash;
  }

  const adaptation = computeLocalAdaptation({
    scores,
    diagnostics,
    capabilities,
    gpuName,
    gpuBackend,
    cpuCores: workers,
  });
  scores.overall = computeLocalOverall(scores, adaptation);
  return { scores, diagnostics, adaptation, proofHash };
}
