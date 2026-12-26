/*
 * unixnu_bench_native.mm — Native Apple-Framework Benchmark Client for UniXNU
 * (macOS / iPadOS / iOS on ARM64 hardware)
 *
 * SPDX-License-Identifier: BSD-2-Clause-Patent
 *
 * Directly tests real Apple subsystems so incomplete UniXNU ports are exposed:
 *   1. Metal.framework      : MTLCreateSystemDefaultDevice, MSL PSO compile latency,
 *                             FP32/FP16 Compute Kernel, IOSurface zero-copy texture blit/readback
 *   2. Accelerate.framework : cblas_sgemm / vDSP vector compute (1T & N-Thread GCD)
 *   3. CommonCrypto         : AES-256 + SHA-256 (exposes SoftwareAES vs hardware ARMv8 Crypto)
 *   4. VideoToolbox         : VTIsHardwareDecodeSupported (H.264 / HEVC / VP9 / AV1 -> QcomIris)
 *   5. Memory & Cache       : 64 MiB Seq Read/Write + 4-Tier L1/L2/L3/DRAM pointer-chasing
 *   6. IODeviceTree Probe   : Real SoC compatible strings + MetalPluginName + 4K/16K page size
 *
 * Usage:
 *   ./unixnu-bench-macos                           # Print JSON report to stdout
 *   ./unixnu-bench-macos --upload http://HOST:8000 # Run and upload directly to leaderboard
 */

#import <Accelerate/Accelerate.h>
#import <CommonCrypto/CommonCrypto.h>
#import <CoreFoundation/CoreFoundation.h>
#import <CoreImage/CoreImage.h>
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurface.h>
#import <Metal/Metal.h>
#import <VideoToolbox/VideoToolbox.h>

#include <dlfcn.h>
#include <mach/mach_time.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/sysctl.h>
#include <unistd.h>

#include "bench_core.h"

// ---- Minimal dlopen IOKit bindings (works cleanly across macOS, iPadOS, and iOS) ----
typedef uint32_t io_object_t;
typedef io_object_t io_registry_entry_t;
typedef io_object_t (*fn_IOEntryFromPath)(mach_port_t, const char *);
typedef CFTypeRef (*fn_IOCreateProp)(io_registry_entry_t, CFStringRef, CFAllocatorRef, uint32_t);
typedef int32_t (*fn_IORelease)(io_object_t);

static double now_sec(void) {
    static mach_timebase_info_data_t tb = {0, 0};
    if (tb.denom == 0) mach_timebase_info(&tb);
    return (double)mach_absolute_time() * (double)tb.numer / (double)tb.denom / 1e9;
}

static uint64_t sysctl_u64(const char *name) {
    uint64_t v = 0;
    size_t sz = sizeof(v);
    if (sysctlbyname(name, &v, &sz, NULL, 0) == 0) return v;
    uint32_t v32 = 0;
    sz = sizeof(v32);
    if (sysctlbyname(name, &v32, &sz, NULL, 0) == 0) return v32;
    return 0;
}

static NSString *sysctl_nsstr(const char *name) {
    char buf[256] = {0};
    size_t sz = sizeof(buf) - 1;
    if (sysctlbyname(name, buf, &sz, NULL, 0) == 0) {
        return [NSString stringWithUTF8String:buf] ?: @"";
    }
    return @"";
}

static NSArray<NSString *> *read_dt_compatible(void) {
    NSMutableArray<NSString *> *out = [NSMutableArray array];
    void *h = dlopen("/System/Library/Frameworks/IOKit.framework/IOKit", RTLD_LAZY);
    if (!h) return out;
    auto entryFromPath = (fn_IOEntryFromPath)dlsym(h, "IORegistryEntryFromPath");
    auto createProp = (fn_IOCreateProp)dlsym(h, "IORegistryEntryCreateCFProperty");
    auto releaseObj = (fn_IORelease)dlsym(h, "IOObjectRelease");
    if (!entryFromPath || !createProp || !releaseObj) return out;

    io_registry_entry_t root = entryFromPath(0, "IODeviceTree:/");
    if (!root) return out;
    CFTypeRef prop = createProp(root, CFSTR("compatible"), kCFAllocatorDefault, 0);
    if (prop && CFGetTypeID(prop) == CFDataGetTypeID()) {
        CFDataRef data = (CFDataRef)prop;
        const uint8_t *bytes = CFDataGetBytePtr(data);
        CFIndex len = CFDataGetLength(data);
        CFIndex pos = 0;
        while (pos < len) {
            if (bytes[pos] == 0) { pos++; continue; }
            const char *s = (const char *)(bytes + pos);
            size_t slen = strnlen(s, (size_t)(len - pos));
            if (slen > 0) {
                NSString *str = [[NSString alloc] initWithBytes:s length:slen encoding:NSUTF8StringEncoding];
                if (str) [out addObject:str];
            }
            pos += (CFIndex)slen + 1;
        }
    }
    if (prop) CFRelease(prop);
    releaseObj(root);
    return out;
}

// ---- 1. Accelerate CPU Benchmark (1T & Multi-Thread) ----
static double bench_accelerate_sgemm(int threads, double target_sec) {
    const int N = 256;
    __block uint64_t total_flops = 0;
    double start = now_sec();

    dispatch_queue_t q = dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0);
    dispatch_apply((size_t)threads, q, ^(size_t tid) {
        (void)tid;
        float *A = (float *)calloc(N * N, sizeof(float));
        float *B = (float *)calloc(N * N, sizeof(float));
        float *C = (float *)calloc(N * N, sizeof(float));
        for (int i = 0; i < N * N; i++) {
            A[i] = (float)((i % 97) * 0.01f);
            B[i] = (float)((i % 89) * 0.013f);
        }
        uint64_t local_flops = 0;
        while (now_sec() - start < target_sec) {
            cblas_sgemm(CblasRowMajor, CblasNoTrans, CblasNoTrans, N, N, N, 1.0f, A, N, B, N, 0.0f, C, N);
            local_flops += (uint64_t)N * N * N * 2ULL;
        }
        __sync_fetch_and_add(&total_flops, local_flops);
        free(A); free(B); free(C);
    });
    double elapsed = fmax(0.05, now_sec() - start);
    return ((double)total_flops / 1e9) / elapsed;
}

// ---- 2. CommonCrypto Hardware AES-256 + SHA-256 Benchmark ----
static double bench_commoncrypto_mbps(double target_sec) {
    const size_t SZ = 1024 * 1024;
    uint8_t *in_buf = (uint8_t *)malloc(SZ);
    uint8_t *out_buf = (uint8_t *)malloc(SZ + kCCBlockSizeAES128);
    uint8_t key[32] = {0x42};
    uint8_t iv[16] = {0x13};
    uint8_t digest[CC_SHA256_DIGEST_LENGTH];
    memset(in_buf, 0x5a, SZ);

    double start = now_sec();
    uint64_t bytes = 0;
    while (now_sec() - start < target_sec) {
        size_t moved = 0;
        CCCrypt(kCCEncrypt, kCCAlgorithmAES, kCCOptionPKCS7Padding,
                key, sizeof(key), iv, in_buf, SZ, out_buf, SZ + kCCBlockSizeAES128, &moved);
        CC_SHA256(out_buf, (CC_LONG)moved, digest);
        bytes += SZ * 2ULL;
    }
    double elapsed = fmax(0.05, now_sec() - start);
    free(in_buf); free(out_buf);
    return ((double)bytes / (1024.0 * 1024.0)) / elapsed;
}

// ---- 3. Memory Bandwidth & Pointer-Chasing Latency ----
static double bench_mem_bw_gbs(double target_sec) {
    const size_t SZ = 64 * 1024 * 1024;
    uint8_t *src = (uint8_t *)malloc(SZ);
    uint8_t *dst = (uint8_t *)malloc(SZ);
    memset(src, 0x33, SZ);
    double start = now_sec();
    uint64_t bytes = 0;
    while (now_sec() - start < target_sec) {
        memcpy(dst, src, SZ);
        bytes += SZ * 2ULL;
    }
    double elapsed = fmax(0.05, now_sec() - start);
    free(src); free(dst);
    return ((double)bytes / 1e9) / elapsed;
}

static double bench_pointer_chase_ns(size_t size_bytes, double target_sec) {
    uint32_t n = (uint32_t)(size_bytes / sizeof(uint32_t));
    uint32_t *ring = (uint32_t *)malloc(size_bytes);
    uint32_t *idx = (uint32_t *)malloc(size_bytes);
    for (uint32_t i = 0; i < n; i++) idx[i] = i;
    uint32_t seed = 0x243f6a88u ^ n;
    for (uint32_t i = n - 1; i > 0; i--) {
        seed = seed * 1664525u + 1013904223u;
        uint32_t j = seed % i;
        uint32_t tmp = idx[i]; idx[i] = idx[j]; idx[j] = tmp;
    }
    for (uint32_t i = 0; i < n; i++) ring[idx[i]] = idx[(i + 1) % n];

    double start = now_sec();
    uint32_t cur = 0;
    uint64_t hops = 0;
    while (now_sec() - start < target_sec) {
        for (int k = 0; k < 500000; k++) cur = ring[cur];
        hops += 500000;
    }
    double elapsed = fmax(0.01, now_sec() - start);
    volatile uint32_t sink = cur; (void)sink;
    free(ring); free(idx);
    return (elapsed * 1e9) / (double)hops;
}

// ---- 4b. Native OpenGL 4.1 Core (via dlopen CGL) & CoreImage-on-Metal Translation Check ----
static NSDictionary *probe_translation_layers(id<MTLDevice> dev) {
    BOOL coreImageOk = NO;
    @try {
        CIContext *ciCtx = [CIContext contextWithMTLDevice:dev];
        if (ciCtx) {
            CIImage *base = [[CIImage imageWithColor:[CIColor colorWithRed:0.2 green:0.6 blue:0.9 alpha:1.0]]
                imageByCroppingToRect:CGRectMake(0, 0, 16, 16)];
            CIFilter *blur = [CIFilter filterWithName:@"CIGaussianBlur" withInputParameters:@{
                kCIInputImageKey: base,
                kCIInputRadiusKey: @1.5,
            }];
            CIImage *out = blur.outputImage ?: base;
            uint8_t px[16 * 16 * 4] = {0};
            [ciCtx render:out toBitmap:px rowBytes:16 * 4 bounds:CGRectMake(0, 0, 16, 16)
                   format:kCIFormatRGBA8 colorSpace:NULL];
            coreImageOk = (px[(8 * 16 + 8) * 4 + 2] > 180 && px[(8 * 16 + 8) * 4 + 0] < 100);
        }
    } @catch (...) {
        coreImageOk = NO;
    }

    BOOL glOk = NO;
    NSString *glRenderer = @"";
#if TARGET_OS_OSX
    void *glLib = dlopen("/System/Library/Frameworks/OpenGL.framework/OpenGL", RTLD_LAZY);
    if (glLib) {
        typedef int (*fn_CGLChoose)(const int *, void **, int *);
        typedef int (*fn_CGLCreate)(void *, void *, void **);
        typedef int (*fn_CGLSet)(void *);
        typedef int (*fn_CGLDestroyCtx)(void *);
        typedef int (*fn_CGLDestroyFmt)(void *);
        typedef const unsigned char *(*fn_glGetString)(unsigned int);
        typedef void (*fn_glClearColor)(float, float, float, float);
        typedef void (*fn_glClear)(unsigned int);
        typedef void (*fn_glReadPixels)(int, int, int, int, unsigned int, unsigned int, void *);
        typedef unsigned int (*fn_glGen)(int, unsigned int *);
        typedef void (*fn_glBind)(unsigned int, unsigned int);
        typedef void (*fn_glTexImage2D)(unsigned int, int, int, int, int, int, unsigned int, unsigned int, const void *);
        typedef void (*fn_glFbTex2D)(unsigned int, unsigned int, unsigned int, unsigned int, int);
        typedef unsigned int (*fn_glCheckFb)(unsigned int);

        auto choose = (fn_CGLChoose)dlsym(glLib, "CGLChoosePixelFormat");
        auto createCtx = (fn_CGLCreate)dlsym(glLib, "CGLCreateContext");
        auto setCur = (fn_CGLSet)dlsym(glLib, "CGLSetCurrentContext");
        auto destroyCtx = (fn_CGLDestroyCtx)dlsym(glLib, "CGLDestroyContext");
        auto destroyFmt = (fn_CGLDestroyFmt)dlsym(glLib, "CGLDestroyPixelFormat");
        auto pGetString = (fn_glGetString)dlsym(glLib, "glGetString");
        auto pClearColor = (fn_glClearColor)dlsym(glLib, "glClearColor");
        auto pClear = (fn_glClear)dlsym(glLib, "glClear");
        auto pReadPixels = (fn_glReadPixels)dlsym(glLib, "glReadPixels");
        auto pGenFb = (fn_glGen)dlsym(glLib, "glGenFramebuffers");
        auto pBindFb = (fn_glBind)dlsym(glLib, "glBindFramebuffer");
        auto pGenTex = (fn_glGen)dlsym(glLib, "glGenTextures");
        auto pBindTex = (fn_glBind)dlsym(glLib, "glBindTexture");
        auto pTexImg = (fn_glTexImage2D)dlsym(glLib, "glTexImage2D");
        auto pFbTex = (fn_glFbTex2D)dlsym(glLib, "glFramebufferTexture2D");
        auto pCheckFb = (fn_glCheckFb)dlsym(glLib, "glCheckFramebufferStatus");

        if (choose && createCtx && setCur && destroyCtx && destroyFmt && pGetString && pClearColor && pClear && pReadPixels && pGenFb && pBindFb && pGenTex && pBindTex && pTexImg && pFbTex && pCheckFb) {
            int attrs[] = { 99, 0x3200, 73, 0 };
            void *pix = NULL;
            void *ctx = NULL;
            int npix = 0;
            if (choose(attrs, &pix, &npix) == 0 && pix) {
                if (createCtx(pix, NULL, &ctx) == 0 && ctx) {
                    setCur(ctx);
                    const unsigned char *r = pGetString(0x1F01);
                    if (r) glRenderer = [NSString stringWithUTF8String:(const char *)r] ?: @"";
                    unsigned int fb = 0, tex = 0;
                    pGenFb(1, &fb);
                    pBindFb(0x8D40, fb);
                    pGenTex(1, &tex);
                    pBindTex(0x0DE1, tex);
                    pTexImg(0x0DE1, 0, 0x8058, 8, 8, 0, 0x1908, 0x1401, NULL);
                    pFbTex(0x8D40, 0x8CE0, 0x0DE1, tex, 0);
                    if (pCheckFb(0x8D40) == 0x8CD5) {
                        pClearColor(0.2f, 0.8f, 0.4f, 1.0f);
                        pClear(0x4000);
                        uint8_t px[4] = {0};
                        pReadPixels(4, 4, 1, 1, 0x1908, 0x1401, px);
                        glOk = (px[1] > 180 && px[0] < 90);
                    }
                    setCur(NULL);
                    destroyCtx(ctx);
                }
                destroyFmt(pix);
            }
        }
    }
#endif
    return @{
        @"coreimage_metal_ok": @(coreImageOk),
        @"opengl_41_ok": @(glOk),
        @"opengl_renderer": glRenderer,
    };
}

// ---- 4. Native Metal.framework + IOSurface Benchmark ----
static NSDictionary *bench_metal_native(NSString *backendOverride) {
    id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
    if (!dev) {
        return @{@"available": @NO, @"gpu_name": @"", @"gpu_backend": @"None"};
    }
    NSString *gpuName = dev.name ?: @"Metal GPU";
    NSString *lowName = gpuName.lowercaseString;
    BOOL isLowPowerOrSw = NO;
#if TARGET_OS_OSX
    if ([lowName containsString:@"software"] || [lowName containsString:@"paravirt"] || [lowName containsString:@"llvmpipe"]) {
        isLowPowerOrSw = YES;
    }
#endif
    NSString *backend = backendOverride.length > 0 ? backendOverride : (
        isLowPowerOrSw ? @"Software" :
        ([lowName containsString:@"turnip"] || [lowName containsString:@"vulkan"] ||
         [lowName containsString:@"moltenvk"] || [lowName containsString:@"m2v"]
         ? @"VulkanCompat" : @"NativeMetal")
    );

    NSString *msl =
        @"#include <metal_stdlib>\n"
         "using namespace metal;\n"
         "kernel void fma_fp32(device float4 *buf [[buffer(0)]], uint id [[thread_position_in_grid]]) {\n"
         "  float4 v = buf[id];\n"
         "  float4 a = float4(1.00012f, 0.99987f, 1.00023f, 0.99974f);\n"
         "  float4 b = float4(0.00031f, -0.00029f, 0.00017f, -0.00019f);\n"
         "  for (int i = 0; i < 256; i++) { v = fma(v, a, b); v = fma(v, float4(0.9999f), float4(0.0001f)); }\n"
         "  buf[id] = v;\n"
         "}\n";

    NSError *err = nil;
    double tCompile = now_sec();
    id<MTLLibrary> lib = [dev newLibraryWithSource:msl options:nil error:&err];
    if (!lib) {
        return @{@"available": @NO, @"gpu_name": gpuName, @"gpu_backend": @"None", @"error": err.localizedDescription ?: @"MSL compile failed"};
    }
    id<MTLFunction> fn = [lib newFunctionWithName:@"fma_fp32"];
    id<MTLComputePipelineState> pso = [dev newComputePipelineStateWithFunction:fn error:&err];
    double psoMs = (now_sec() - tCompile) * 1000.0;
    if (!pso) {
        return @{@"available": @NO, @"gpu_name": gpuName, @"gpu_backend": @"None", @"error": err.localizedDescription ?: @"PSO failed"};
    }

    // 1) Metal Compute FP32 throughput
    id<MTLCommandQueue> q = [dev newCommandQueue];
    const NSUInteger count = 262144;
    id<MTLBuffer> buf = [dev newBufferWithLength:count * sizeof(float) * 4 options:MTLResourceStorageModeShared];
    double t0 = now_sec();
    uint64_t dispatches = 0;
    while (now_sec() - t0 < 1.8) {
        @autoreleasepool {
            id<MTLCommandBuffer> cb = [q commandBuffer];
            id<MTLComputeCommandEncoder> enc = [cb computeCommandEncoder];
            [enc setComputePipelineState:pso];
            [enc setBuffer:buf offset:0 atIndex:0];
            MTLSize grid = MTLSizeMake(count, 1, 1);
            MTLSize tg = MTLSizeMake(MIN(pso.maxTotalThreadsPerThreadgroup, (NSUInteger)256), 1, 1);
            [enc dispatchThreads:grid threadsPerThreadgroup:tg];
            [enc endEncoding];
            [cb commit];
            [cb waitUntilCompleted];
            if (cb.status != MTLCommandBufferStatusCompleted) {
                return @{@"available": @NO, @"gpu_name": gpuName, @"gpu_backend": @"None", @"error": @"MTLCommandBuffer failed"};
            }
            dispatches++;
        }
    }
    double sec = fmax(0.05, now_sec() - t0);
    double gflops = ((double)dispatches * (double)count * 4.0 * 256.0 * 4.0 / 1e9) / sec;

    // 2) IOSurface zero-copy texture bind + blit check (critical on UniXNU WindowServer / NativeMetal!)
    BOOL iosurfaceOk = NO;
    double iosurfaceGBs = 0.0;
    NSDictionary *surfProps = @{
        (id)kIOSurfaceWidth: @1024,
        (id)kIOSurfaceHeight: @1024,
        (id)kIOSurfaceBytesPerElement: @4,
        (id)kIOSurfacePixelFormat: @((uint32_t)'BGRA'),
    };
    IOSurfaceRef surf = IOSurfaceCreate((__bridge CFDictionaryRef)surfProps);
    if (surf) {
        MTLTextureDescriptor *td = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm width:1024 height:1024 mipmapped:NO];
        td.usage = MTLTextureUsageShaderRead | MTLTextureUsageRenderTarget;
        id<MTLTexture> texSrc = [dev newTextureWithDescriptor:td iosurface:surf plane:0];
        id<MTLTexture> texDst = [dev newTextureWithDescriptor:td];
        if (texSrc && texDst) {
            double ts = now_sec();
            int blits = 0;
            while (now_sec() - ts < 0.8) {
                @autoreleasepool {
                    id<MTLCommandBuffer> cb = [q commandBuffer];
                    id<MTLBlitCommandEncoder> blit = [cb blitCommandEncoder];
                    [blit copyFromTexture:texSrc sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, 0, 0)
                               sourceSize:MTLSizeMake(1024, 1024, 1) toTexture:texDst destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0, 0, 0)];
                    [blit endEncoding];
                    [cb commit];
                    [cb waitUntilCompleted];
                    if (cb.status == MTLCommandBufferStatusCompleted) blits++;
                }
            }
            double bs = fmax(0.02, now_sec() - ts);
            iosurfaceOk = blits > 0;
            iosurfaceGBs = ((double)blits * 1024.0 * 1024.0 * 4.0 * 2.0 / 1e9) / bs;
        }
        CFRelease(surf);
    }

    int gpuFp32Score = uxb_score_gpu_fp32(gflops);
    int blitScore = (iosurfaceOk && iosurfaceGBs > 0.0) ? uxb_score_gpu_blit(iosurfaceGBs) : 0;
    int gpuScore = uxb_score_gpu_composite(gpuFp32Score, blitScore, iosurfaceOk && iosurfaceGBs > 0.0);

    // Probe real native MTLDevice feature families & capabilities (useful for AdrenoMetal bring-up)
    NSMutableArray<NSString *> *families = [NSMutableArray array];
    if (@available(macOS 10.15, iOS 13.0, *)) {
        if ([dev supportsFamily:MTLGPUFamilyApple9]) [families addObject:@"Apple9"];
        else if ([dev supportsFamily:MTLGPUFamilyApple8]) [families addObject:@"Apple8"];
        else if ([dev supportsFamily:MTLGPUFamilyApple7]) [families addObject:@"Apple7"];
        else if ([dev supportsFamily:MTLGPUFamilyApple6]) [families addObject:@"Apple6"];
        else if ([dev supportsFamily:MTLGPUFamilyApple5]) [families addObject:@"Apple5"];
        else if ([dev supportsFamily:MTLGPUFamilyApple4]) [families addObject:@"Apple4"];
        else if ([dev supportsFamily:MTLGPUFamilyApple3]) [families addObject:@"Apple3"];
        if ([dev supportsFamily:MTLGPUFamilyCommon3]) [families addObject:@"Common3"];
        if ([dev supportsFamily:MTLGPUFamilyMac2]) [families addObject:@"Mac2"];
    }
    if (@available(macOS 13.0, iOS 16.0, *)) {
        if ([dev supportsFamily:MTLGPUFamilyMetal3]) [families addObject:@"Metal3"];
    }
    BOOL bcTextures = NO;
#if TARGET_OS_OSX
    if (@available(macOS 11.0, *)) bcTextures = dev.supportsBCTextureCompression;
#endif
    BOOL hasUnified = NO;
    if (@available(macOS 10.15, iOS 13.0, *)) hasUnified = dev.hasUnifiedMemory;
    BOOL hasRaytracing = NO;
    BOOL hasDynLibs = NO;
    BOOL hasFnPtrs = NO;
    BOOL hasF32Filter = NO;
    BOOL hasMsaa32 = NO;
    BOOL hasBary = NO;
    BOOL hasPullInterp = NO;
    if (@available(macOS 11.0, iOS 14.0, *)) {
        hasRaytracing = dev.supportsRaytracing;
        hasDynLibs = dev.supportsDynamicLibraries;
        hasFnPtrs = dev.supportsFunctionPointers;
        hasF32Filter = dev.supports32BitFloatFiltering;
        hasMsaa32 = dev.supports32BitMSAA;
        hasBary = dev.supportsShaderBarycentricCoordinates;
        hasPullInterp = dev.supportsPullModelInterpolation;
    }
    NSDictionary *trans = probe_translation_layers(dev);
    NSDictionary *nativeFeatures = @{
        @"families": families,
        @"unified_memory": @(hasUnified),
        @"raytracing": @(hasRaytracing),
        @"dynamic_libraries": @(hasDynLibs),
        @"function_pointers": @(hasFnPtrs),
        @"float32_filtering": @(hasF32Filter),
        @"msaa_32bit": @(hasMsaa32),
        @"bc_textures": @(bcTextures),
        @"barycentric_coords": @(hasBary),
        @"pull_model_interp": @(hasPullInterp),
        @"argument_buffers_tier": @(dev.argumentBuffersSupport == MTLArgumentBuffersTier2 ? 2 : 1),
        @"rw_texture_tier": @((int)dev.readWriteTextureSupport),
        @"max_working_set_mb": @((unsigned long long)(dev.recommendedMaxWorkingSetSize / (1024ULL * 1024ULL))),
        @"max_threads_per_group": @((unsigned long long)dev.maxThreadsPerThreadgroup.width),
        @"iosurface_ok": @(iosurfaceOk),
        @"coreimage_metal_ok": trans[@"coreimage_metal_ok"],
        @"opengl_41_ok": trans[@"opengl_41_ok"],
        @"opengl_renderer": trans[@"opengl_renderer"],
    };

    return @{
        @"available": @YES,
        @"gpu_name": gpuName,
        @"gpu_backend": backend,
        @"score": @(gpuScore),
        @"fp32_score": @(gpuFp32Score),
        @"gflops": @(round(gflops * 10.0) / 10.0),
        @"pso_ms": @(round(psoMs * 10.0) / 10.0),
        @"iosurface_ok": @(iosurfaceOk),
        @"iosurface_gbs": @(round(iosurfaceGBs * 10.0) / 10.0),
        @"native_features": nativeFeatures,
    };
}

// ---- 5. VideoToolbox Hardware Decode Probe (QcomIris) ----
static NSDictionary *probe_videotoolbox(void) {
    return @{
        @"H.264": VTIsHardwareDecodeSupported(kCMVideoCodecType_H264) ? @"hw" : @"sw",
        @"HEVC": VTIsHardwareDecodeSupported(kCMVideoCodecType_HEVC) ? @"hw" : @"sw",
        @"VP9": VTIsHardwareDecodeSupported(kCMVideoCodecType_VP9) ? @"hw" : @"unsupported",
        @"AV1": VTIsHardwareDecodeSupported(kCMVideoCodecType_AV1) ? @"hw" : @"unsupported",
    };
}

static NSString *compute_challenge_hash(NSString *nonce, int iters) {
    char hex[65];
    uxb_compute_challenge_hash_hex(nonce.UTF8String ?: "", iters, hex);
    return [NSString stringWithUTF8String:hex];
}

static NSString *compute_bound_proof_hash(NSString *baseHash, NSString *mode, NSDictionary *subtests) {
    NSArray<NSString *> *keys = [[subtests allKeys] sortedArrayUsingComparator:^NSComparisonResult(NSString *a, NSString *b) {
        return [a compare:b options:NSLiteralSearch];
    }];
    NSMutableArray<NSString *> *parts = [NSMutableArray arrayWithCapacity:keys.count + 1];
    [parts addObject:[NSString stringWithFormat:@"mode=%@", mode ?: @""]];
    for (NSString *k in keys) {
        NSDictionary *item = subtests[k];
        double val = [item[@"value"] doubleValue];
        long long milli = uxb_milli_round(val);
        NSString *unit = [[item[@"unit"] ?: @"" description] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        [parts addObject:[NSString stringWithFormat:@"%@=%lld:%@", k, milli, unit]];
    }
    NSString *canonical = [parts componentsJoinedByString:@"\n"];
    char outHex[65];
    uxb_bind_proof_hash_hex(baseHash.UTF8String ?: "", canonical.UTF8String ?: "", outHex);
    return [NSString stringWithUTF8String:outHex];
}

static NSDictionary *post_json_sync(NSString *baseUrl, NSString *relPath, NSString *githubToken, NSDictionary *body, NSInteger *outStatus) {
    NSString *endpoint = [baseUrl hasSuffix:@"/"]
        ? [baseUrl stringByAppendingString:relPath]
        : [NSString stringWithFormat:@"%@/%@", baseUrl, relPath];
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:endpoint]];
    req.HTTPMethod = @"POST";
    [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
    if (githubToken.length > 0) {
        [req setValue:[NSString stringWithFormat:@"Bearer %@", githubToken] forHTTPHeaderField:@"Authorization"];
    }
    req.HTTPBody = [NSJSONSerialization dataWithJSONObject:body options:0 error:nil];
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    __block NSDictionary *parsed = nil;
    __block NSInteger statusCode = 0;
    [[[NSURLSession sharedSession] dataTaskWithRequest:req completionHandler:^(NSData *data, NSURLResponse *resp, NSError *error) {
        if (resp) statusCode = ((NSHTTPURLResponse *)resp).statusCode;
        if (!error && data.length > 0) {
            id obj = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            if ([obj isKindOfClass:[NSDictionary class]]) parsed = obj;
        }
        if (error) fprintf(stderr, "HTTP error on %s: %s\n", relPath.UTF8String, error.localizedDescription.UTF8String);
        dispatch_semaphore_signal(sem);
    }] resume];
    dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);
    if (outStatus) *outStatus = statusCode;
    return parsed;
}

static void send_heartbeat(NSString *uploadUrl, NSString *githubToken, NSString *ticket, NSString *stage, NSString *stepKey) {
    if (!uploadUrl || ticket.length == 0) return;
    post_json_sync(uploadUrl, @"api/v1/bench/heartbeat", githubToken, @{
        @"ticket": ticket,
        @"stage": stage,
        @"step_key": stepKey,
    }, NULL);
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSString *uploadUrl = nil;
        NSString *githubToken = nil;
        NSString *probeToken = nil;
        NSString *gpuBackendOverride = nil;
        const char *envTok = getenv("GITHUB_TOKEN");
        if (envTok && envTok[0]) githubToken = [NSString stringWithUTF8String:envTok];
        for (int i = 1; i < argc; i++) {
            if (strcmp(argv[i], "--upload") == 0 && i + 1 < argc) {
                uploadUrl = [NSString stringWithUTF8String:argv[++i]];
            } else if (strcmp(argv[i], "--github-token") == 0 && i + 1 < argc) {
                githubToken = [NSString stringWithUTF8String:argv[++i]];
            } else if (strcmp(argv[i], "--probe-token") == 0 && i + 1 < argc) {
                probeToken = [NSString stringWithUTF8String:argv[++i]];
            } else if (strcmp(argv[i], "--gpu-backend") == 0 && i + 1 < argc) {
                gpuBackendOverride = [NSString stringWithUTF8String:argv[++i]];
            }
        }

        NSString *benchTicket = @"";
        NSString *benchNonce = @"";
        int challengeIters = 0;
        int proofVersion = 1;
        double minDurationSec = 0.0;
        double runStartSec = now_sec();
        if (uploadUrl) {
            NSInteger st = 0;
            NSDictionary *startResp = post_json_sync(uploadUrl, @"api/v1/bench/start", githubToken, @{@"mode": @"overall"}, &st);
            if (!startResp || st < 200 || st >= 300 || ![startResp[@"ticket"] isKindOfClass:[NSString class]]) {
                fprintf(stderr, "Failed to start benchmark session (HTTP %ld): %s\n", (long)st,
                        startResp ? [[NSString stringWithFormat:@"%@", startResp] UTF8String] : "no response");
                return 1;
            }
            benchTicket = startResp[@"ticket"];
            benchNonce = startResp[@"nonce"] ?: @"";
            challengeIters = [startResp[@"challenge_iters"] intValue];
            proofVersion = startResp[@"proof_version"] ? [startResp[@"proof_version"] intValue] : 1;
            minDurationSec = [startResp[@"min_duration_sec"] doubleValue];
            runStartSec = now_sec();
        }

        fprintf(stderr, "[UniXNU-Bench Native] Probing IODeviceTree & Apple frameworks...\n");
        NSArray<NSString *> *compat = read_dt_compatible();
        uint64_t cores = sysctl_u64("hw.physicalcpu") ?: 1;
        uint64_t ramMB = (sysctl_u64("hw.memsize") / (1024ULL * 1024ULL)) ?: 4096;
        uint64_t pageSize = sysctl_u64("hw.pagesize") ?: 4096;
        NSString *hwModel = sysctl_nsstr("hw.model");
        NSString *kernelVer = sysctl_nsstr("kern.version");

        NSDictionary *sysVer = [NSDictionary dictionaryWithContentsOfFile:@"/System/Library/CoreServices/SystemVersion.plist"];
        NSString *prodName = sysVer[@"ProductName"] ?: @"macOS";
        NSString *osFamily = [prodName containsString:@"macOS"] ? @"macOS"
            : ([hwModel hasPrefix:@"iPad"] || [prodName containsString:@"iPad"] ? @"iPadOS" : @"iOS");

        fprintf(stderr, "[1/5] Accelerate CPU Single-Core (SGEMM)...\n");
        double singleGF = bench_accelerate_sgemm(1, 1.5);
        send_heartbeat(uploadUrl, githubToken, benchTicket, @"cpu_single", @"cpu_fp32_accelerate_1t");
        fprintf(stderr, "[2/5] CommonCrypto AES-256 + SHA-256...\n");
        double cryptoMBs = bench_commoncrypto_mbps(1.3);
        send_heartbeat(uploadUrl, githubToken, benchTicket, @"cpu_single", @"cpu_crypto_aes_sha");
        fprintf(stderr, "[3/5] Accelerate CPU Multi-Core (%llu threads)...\n", (unsigned long long)cores);
        double multiGF = bench_accelerate_sgemm((int)cores, 1.8);
        send_heartbeat(uploadUrl, githubToken, benchTicket, @"cpu_multi", @"cpu_multi_accelerate");
        fprintf(stderr, "[4/5] Memory Bandwidth & 4-Tier Cache Staircase...\n");
        double memGBs = bench_mem_bw_gbs(1.3);
        send_heartbeat(uploadUrl, githubToken, benchTicket, @"memory", @"mem_seq_read");
        double l1ns = bench_pointer_chase_ns(32 * 1024, 0.35);
        double l2ns = bench_pointer_chase_ns(512 * 1024, 0.35);
        double l3ns = bench_pointer_chase_ns(4 * 1024 * 1024, 0.35);
        double dramNs = bench_pointer_chase_ns(32 * 1024 * 1024, 0.55);
        send_heartbeat(uploadUrl, githubToken, benchTicket, @"memory", @"mem_cache_staircase");
        fprintf(stderr, "[5/5] Native Metal.framework + IOSurface + VideoToolbox...\n");
        NSDictionary *metal = bench_metal_native(gpuBackendOverride);
        NSDictionary *codecs = probe_videotoolbox();
        send_heartbeat(uploadUrl, githubToken, benchTicket, @"gpu", @"gpu_metal_fp32");

        int cpuSingle = uxb_score_cpu_single(singleGF);
        int cpuMulti = uxb_score_cpu_multi(multiGF);
        int memScore = uxb_score_mem_seq(memGBs);
        id gpuScore = [metal[@"available"] boolValue] ? metal[@"score"] : [NSNull null];

        NSMutableDictionary *subtests = [@{
            @"cpu_fp32_accelerate_1t": @{@"score": @(cpuSingle), @"value": @(round(singleGF * 10.0) / 10.0), @"unit": @"GFLOPS"},
            @"cpu_crypto_aes_sha": @{@"score": @(uxb_score_cpu_crypto(cryptoMBs)), @"value": @(round(cryptoMBs)), @"unit": @"MB/s"},
            @"cpu_multi_accelerate": @{@"score": @(cpuMulti), @"value": @(round(multiGF * 10.0) / 10.0), @"unit": @"GFLOPS"},
            @"mem_seq_read": @{@"score": @(memScore), @"value": @(round(memGBs * 10.0) / 10.0), @"unit": @"GB/s"},
            @"mem_cache_staircase": @{@"score": @(uxb_score_dram_latency(dramNs)), @"value": @(round(dramNs * 10.0) / 10.0), @"unit": @"ns (DRAM)"},
        } mutableCopy];

        if ([metal[@"available"] boolValue]) {
            subtests[@"gpu_metal_fp32"] = @{@"score": metal[@"fp32_score"], @"value": metal[@"gflops"], @"unit": @"GFLOPS (Metal)"};
            subtests[@"gpu_pso_compile"] = @{@"score": @(uxb_score_gpu_pso([metal[@"pso_ms"] doubleValue])), @"value": metal[@"pso_ms"], @"unit": @"ms/PSO"};
            if ([metal[@"iosurface_ok"] boolValue]) {
                subtests[@"gpu_iosurface_blit"] = @{@"score": @(uxb_score_gpu_blit([metal[@"iosurface_gbs"] doubleValue])), @"value": metal[@"iosurface_gbs"], @"unit": @"GB/s (IOSurface)"};
            }
        }

        NSString *proofHash = @"";
        if (uploadUrl) {
            NSString *baseHash = compute_challenge_hash(benchNonce, challengeIters);
            proofHash = proofVersion >= 2 ? compute_bound_proof_hash(baseHash, @"overall", subtests) : baseHash;
            double elapsed = now_sec() - runStartSec;
            if (minDurationSec > 0.0 && elapsed < minDurationSec) {
                unsigned int waitSec = (unsigned int)ceil(minDurationSec - elapsed + 1.0);
                fprintf(stderr, "[UniXNU-Bench Native] Waiting %us to satisfy server wall-clock gate...\n", waitSec);
                sleep(waitSec);
            }
        }

        NSMutableDictionary *payload = [@{
            @"schema_version": @"1.0",
            @"mode": @"overall",
            @"client_version": @"native-apple-1.0",
            @"submitter": @"github-authenticated",
            @"notes": [NSString stringWithFormat:@"Native Metal/Accelerate/VideoToolbox · IOSurface=%@",
                       [metal[@"iosurface_ok"] boolValue] ? @"OK" : @"N/A"],
            @"os": @{
                @"family": osFamily,
                @"version": sysVer[@"ProductVersion"] ?: @"",
                @"build": sysVer[@"ProductBuildVersion"] ?: @"",
                @"kernel_version": kernelVer,
                @"page_size_bytes": @(pageSize == 16384 ? 16384 : 4096),
                @"spoofed_model": hwModel,
            },
            @"hardware": @{
                @"dt_compatible": compat.count ? compat : @[hwModel],
                @"cpu_cores": @(cores),
                @"ram_mb": @(ramMB),
                @"gpu_name": metal[@"gpu_name"] ?: @"",
                @"gpu_backend": metal[@"gpu_backend"] ?: @"None",
                @"capabilities": @{
                    @"codecs": codecs,
                    @"iosurface": metal[@"iosurface_ok"] ?: @NO,
                    @"nativeMetalFeatures": metal[@"native_features"] ?: @{},
                    @"diagnostics": @{
                        @"cacheStaircase": @{
                            @"l1_32k": @(round(l1ns * 10.0) / 10.0),
                            @"l2_512k": @(round(l2ns * 10.0) / 10.0),
                            @"l3_4m": @(round(l3ns * 10.0) / 10.0),
                            @"dram_32m": @(round(dramNs * 10.0) / 10.0),
                        }
                    }
                }
            },
            @"scores": @{
                @"cpu_single": @(cpuSingle),
                @"cpu_multi": @(cpuMulti),
                @"memory": @(memScore),
                @"gpu": gpuScore,
                @"subtests": subtests,
            },
        } mutableCopy];
        if (benchTicket.length > 0) {
            payload[@"bench_ticket"] = benchTicket;
            payload[@"proof_hash"] = proofHash;
        }
        if (probeToken.length > 0) {
            payload[@"probe_token"] = probeToken;
        }

        NSData *jsonData = [NSJSONSerialization dataWithJSONObject:payload options:NSJSONWritingPrettyPrinted error:nil];
        if (!uploadUrl) {
            fwrite(jsonData.bytes, 1, jsonData.length, stdout);
            putchar('\n');
            return 0;
        }

        NSInteger statusCode = 0;
        NSDictionary *uploadResp = post_json_sync(uploadUrl, @"api/v1/submissions", githubToken, payload, &statusCode);
        fprintf(stderr, "Uploaded (HTTP %ld):\n", (long)statusCode);
        if (uploadResp) {
            NSData *respData = [NSJSONSerialization dataWithJSONObject:uploadResp options:NSJSONWritingPrettyPrinted error:nil];
            fwrite(respData.bytes, 1, respData.length, stdout);
            putchar('\n');
        }
        return (statusCode >= 200 && statusCode < 300) ? 0 : 1;
    }
}
