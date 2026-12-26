#!/usr/bin/env python3
"""Linux compile & parity check for UniXNU-Bench.

Verifies without Apple SDKs:
1. Python syntax and JSON schema validity.
2. Shared native client C/C++ core (client/bench_core.h) compiled with ASan/UBSan
   and cross-checked byte-for-byte against backend/anticheat.py.
3. Frontend JavaScript syntax (node --check) when node is installed.
"""
from __future__ import annotations

import json
import py_compile
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend.anticheat import (  # noqa: E402
    canonical_payload_string,
    compute_bound_proof_hash,
    compute_challenge_hash,
    recompute_subtest_score,
)


HARNESS_CPP = r"""
#include <cstdio>
#include <cstdlib>
#include "bench_core.h"

int main(int argc, char **argv) {
    if (argc != 3) return 2;
    const char *nonce = argv[1];
    int iters = std::atoi(argv[2]);
    char hex[65];
    uxb_compute_challenge_hash_hex(nonce, iters, hex);
    std::printf("hash=%s\n", hex);
    char bound_hex[65];
    uxb_bind_proof_hash_hex(hex, "mode=overall\ncpu_fp32_accelerate_1t=1005:GFLOPS\ngpu_metal_fp32=1850250:GFLOPS (4\xc3\x97" "CUDA)", bound_hex);
    std::printf("bound_hash=%s\n", bound_hex);
    std::printf("milli_1005=%lld\n", uxb_milli_round(1.005));
    std::printf("cpu_fp32_accelerate_1t=%d\n", uxb_score_cpu_single(123.4));
    std::printf("cpu_crypto_aes_sha=%d\n", uxb_score_cpu_crypto(1500.0));
    std::printf("cpu_multi_accelerate=%d\n", uxb_score_cpu_multi(640.5));
    std::printf("mem_seq_read=%d\n", uxb_score_mem_seq(42.5));
    std::printf("mem_cache_staircase=%d\n", uxb_score_dram_latency(68.2));
    std::printf("gpu_metal_fp32=%d\n", uxb_score_gpu_fp32(1850.0));
    std::printf("gpu_pso_compile=%d\n", uxb_score_gpu_pso(19.0));
    std::printf("gpu_iosurface_blit=%d\n", uxb_score_gpu_blit(24.5));
    std::printf("gpu_composite=%d\n", uxb_score_gpu_composite(uxb_score_gpu_fp32(1850.0), uxb_score_gpu_blit(24.5), 1));
    return 0;
}
"""


def check_python_and_schema() -> None:
    json.loads((ROOT / "spec/submission.schema.json").read_text(encoding="utf-8"))
    for py_file in sorted((ROOT / "backend").glob("*.py")) + sorted((ROOT / "scripts").glob("*.py")):
        py_compile.compile(str(py_file), doraise=True)
    print("PASS: Python syntax & spec/submission.schema.json")


def check_bench_core_cpp() -> None:
    compiler = shutil.which("g++") or shutil.which("clang++")
    if not compiler:
        raise SystemExit("FAIL: need g++ or clang++ for Linux native-core check")
    nonce = "deadbeef0123456789abcdef01234567"
    iters = 3000
    expected_hash = compute_challenge_hash(nonce, iters)

    with tempfile.TemporaryDirectory() as td:
        src = Path(td) / "verify_core.cpp"
        exe = Path(td) / "verify_core"
        src.write_text(HARNESS_CPP, encoding="utf-8")
        subprocess.run(
            [
                compiler,
                "-std=c++17",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-fsanitize=address,undefined",
                f"-I{ROOT / 'client'}",
                str(src),
                "-lcrypto",
                "-lm",
                "-o",
                str(exe),
            ],
            check=True,
        )
        out = subprocess.check_output([str(exe), nonce, str(iters)], text=True)

    got: dict[str, str] = {}
    for line in out.strip().splitlines():
        k, v = line.split("=", 1)
        got[k] = v

    if got.get("hash") != expected_hash:
        raise SystemExit(f"FAIL: SHA-256 chain mismatch: C++={got.get('hash')} Python={expected_hash}")

    sample_subtests = {
        "gpu_metal_fp32": {"value": 1850.25, "unit": "GFLOPS (4×CUDA)"},
        "cpu_fp32_accelerate_1t": {"value": 1.005, "unit": "GFLOPS"},
    }
    expected_bound = compute_bound_proof_hash(expected_hash, "overall", sample_subtests)
    if got.get("bound_hash") != expected_bound:
        raise SystemExit(
            f"FAIL: bound proof mismatch: C++={got.get('bound_hash')} Python={expected_bound} "
            f"canonical={canonical_payload_string('overall', sample_subtests)!r}"
        )
    if int(got.get("milli_1005", -1)) != 1005:
        raise SystemExit(f"FAIL: milli_round(1.005) mismatch: C++={got.get('milli_1005')} expected=1005")

    expected_scores = {
        "cpu_fp32_accelerate_1t": recompute_subtest_score("cpu_fp32_accelerate_1t", 123.4, 0),
        "cpu_crypto_aes_sha": recompute_subtest_score("cpu_crypto_aes_sha", 1500.0, 0),
        "cpu_multi_accelerate": recompute_subtest_score("cpu_multi_accelerate", 640.5, 0),
        "mem_seq_read": recompute_subtest_score("mem_seq_read", 42.5, 0),
        "mem_cache_staircase": recompute_subtest_score("mem_cache_staircase", 68.2, 0),
        "gpu_metal_fp32": recompute_subtest_score("gpu_metal_fp32", 1850.0, 0),
        "gpu_pso_compile": recompute_subtest_score("gpu_pso_compile", 19.0, 0),
        "gpu_iosurface_blit": recompute_subtest_score("gpu_iosurface_blit", 24.5, 0),
    }
    for key, exp in expected_scores.items():
        act = int(got[key])
        if act != exp:
            raise SystemExit(f"FAIL: score mismatch for {key}: C++={act} Python={exp}")

    print("PASS: client/bench_core.h compiled (ASan/UBSan) and matched Python hash + bound proof + 8/8 scores")


def check_frontend_js() -> None:
    node = shutil.which("node")
    if not node:
        print("SKIP: node not found; skipped frontend JS syntax check")
        return
    js_files = sorted((ROOT / "frontend/js").glob("*.js"))
    for js in js_files:
        if js.name == "theme-init.js":
            subprocess.run([node, "--check", str(js)], check=True)
        else:
            subprocess.run(
                [node, "--input-type=module", "--check"],
                input=js.read_bytes(),
                check=True,
            )
    print(f"PASS: frontend JS syntax ({len(js_files)} files)")


def main() -> int:
    check_python_and_schema()
    check_bench_core_cpp()
    check_frontend_js()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
