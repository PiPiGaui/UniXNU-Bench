/*
 * bench_core.h — Portable scoring formulas and SHA-256 proof chain shared by
 * the native Apple client and Linux compile/parity verification.
 *
 * SPDX-License-Identifier: BSD-2-Clause-Patent
 */
#ifndef UNIXNU_BENCH_CORE_H
#define UNIXNU_BENCH_CORE_H

#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#if defined(__APPLE__)
#include <CommonCrypto/CommonDigest.h>
#define UXB_SHA256_LEN CC_SHA256_DIGEST_LENGTH
static inline void uxb_sha256(const void *data, size_t len, uint8_t out[UXB_SHA256_LEN]) {
    CC_SHA256(data, (CC_LONG)len, out);
}
#else
#include <openssl/evp.h>
#define UXB_SHA256_LEN 32
static inline void uxb_sha256(const void *data, size_t len, uint8_t out[UXB_SHA256_LEN]) {
    unsigned int out_len = 0;
    EVP_Digest(data, len, out, &out_len, EVP_sha256(), NULL);
}
#endif

static inline int uxb_clamp_score(double val, int max_val) {
    /* Use llrint (round-half-to-even) to match Python's round(). */
    int rounded = (int)llrint(val);
    if (rounded < 80) return 80;
    if (rounded > max_val) return max_val;
    return rounded;
}

static inline int uxb_score_cpu_single(double gflops) {
    return uxb_clamp_score((gflops > 0.0 ? gflops : 0.0) * 19.0, 500000);
}

static inline int uxb_score_cpu_crypto(double mbs) {
    return uxb_clamp_score((mbs > 0.0 ? mbs : 0.0) * 1.8, 500000);
}

static inline int uxb_score_cpu_multi(double gflops) {
    return uxb_clamp_score((gflops > 0.0 ? gflops : 0.0) * 13.0, 2000000);
}

static inline int uxb_score_mem_seq(double gbs) {
    return uxb_clamp_score((gbs > 0.0 ? gbs : 0.0) * 185.0, 500000);
}

static inline int uxb_score_dram_latency(double ns) {
    double denom = ns > 5.0 ? ns : 5.0;
    return uxb_clamp_score(420000.0 / denom, 500000);
}

static inline int uxb_score_gpu_fp32(double gflops) {
    return uxb_clamp_score((gflops > 0.0 ? gflops : 0.0) * 5.2, 2000000);
}

static inline int uxb_score_gpu_pso(double ms) {
    double denom = ms > 1.0 ? ms : 1.0;
    return uxb_clamp_score(95000.0 / denom, 2000000);
}

static inline int uxb_score_gpu_blit(double gbs) {
    return uxb_clamp_score((gbs > 0.0 ? gbs : 0.0) * 160.0, 2000000);
}

static inline int uxb_score_gpu_composite(int fp32_score, int blit_score, int has_blit) {
    if (!has_blit || blit_score <= 0) return fp32_score;
    return (int)llrint(sqrt((double)fp32_score * (double)blit_score));
}

static inline long long uxb_milli_round(double val) {
    if (!isfinite(val) || val < 0.0) return 0;
    return (long long)floor(val * 1000.0 + 0.5);
}

static inline void uxb_sha256_hex(const void *data, size_t len, char out_hex[65]) {
    static const char hex_digits[] = "0123456789abcdef";
    uint8_t digest[UXB_SHA256_LEN];
    uxb_sha256(data, len, digest);
    for (size_t i = 0; i < UXB_SHA256_LEN; i++) {
        out_hex[i * 2] = hex_digits[(digest[i] >> 4) & 0x0f];
        out_hex[i * 2 + 1] = hex_digits[digest[i] & 0x0f];
    }
    out_hex[64] = '\0';
}

static inline void uxb_bind_proof_hash_hex(const char *base_hash_hex, const char *canonical_payload, char out_hex[65]) {
    char payload_hex[65];
    const char *payload = canonical_payload ? canonical_payload : "";
    uxb_sha256_hex(payload, strlen(payload), payload_hex);

    char material[160];
    size_t blen = base_hash_hex ? strlen(base_hash_hex) : 0;
    if (blen > 64) blen = 64;
    for (size_t i = 0; i < blen; i++) {
        char c = base_hash_hex[i];
        if (c >= 'A' && c <= 'F') c = (char)(c - 'A' + 'a');
        material[i] = c;
    }
    material[blen] = ':';
    memcpy(material + blen + 1, payload_hex, 64);
    material[blen + 65] = '\0';
    uxb_sha256_hex(material, blen + 65, out_hex);
}

static inline void uxb_compute_challenge_hash_hex(const char *nonce, int iters, char out_hex[65]) {
    static const char hex_digits[] = "0123456789abcdef";
    uint8_t digest[UXB_SHA256_LEN];
    size_t nlen = nonce ? strlen(nonce) : 0;
    uxb_sha256(nonce ? nonce : "", nlen, digest);

    uint8_t buf[UXB_SHA256_LEN + 32];
    for (int i = 1; i <= iters; i++) {
        memcpy(buf, digest, UXB_SHA256_LEN);
        int slen = snprintf((char *)(buf + UXB_SHA256_LEN), 32, ":%d", i);
        uxb_sha256(buf, UXB_SHA256_LEN + (size_t)slen, digest);
    }
    for (size_t i = 0; i < UXB_SHA256_LEN; i++) {
        out_hex[i * 2] = hex_digits[(digest[i] >> 4) & 0x0f];
        out_hex[i * 2 + 1] = hex_digits[digest[i] & 0x0f];
    }
    out_hex[64] = '\0';
}

#endif /* UNIXNU_BENCH_CORE_H */
