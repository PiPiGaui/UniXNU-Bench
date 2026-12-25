/*
 * unixnu_probe.c — Cross-OS (macOS / iPadOS / iOS) real SoC hardware probe for UniXNU.
 *
 * SPDX-License-Identifier: BSD-2-Clause-Patent
 *
 * Works across all three UniXNU target operating systems:
 *   Layer 1 (sandbox-safe on iOS/iPadOS .ipa & macOS):
 *     - dlopen(IOKit.framework) -> IODeviceTree:/ compatible & model
 *     - sysctlbyname -> hw.pagesize, hw.physicalcpu, hw.memsize, kern.version, hw.optional.arm.*
 *     - CoreFoundation -> /System/Library/CoreServices/SystemVersion.plist
 *   Layer 2 (macOS / CLI / unsandboxed environments, gracefully skipped if denied):
 *     - IODeviceTree:/cpus/cpu* compatible strings
 *     - IODeviceTree:/arm-io/* peripheral compatible strings
 *
 * Build:
 *   macOS:      clang -O2 -arch arm64 unixnu_probe.c -framework CoreFoundation -o unixnu-probe-macos
 *   iOS/iPadOS: xcrun -sdk iphoneos clang -O2 -arch arm64 -miphoneos-version-min=16.0 \
 *                 unixnu_probe.c -framework CoreFoundation -o unixnu-probe-ios
 */

#include <CoreFoundation/CoreFoundation.h>
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/sysctl.h>
#include <sys/types.h>

typedef uint32_t io_object_t;
typedef io_object_t io_registry_entry_t;
typedef io_object_t io_iterator_t;
typedef int32_t kern_return_t;

typedef io_registry_entry_t (*fn_IORegistryEntryFromPath)(mach_port_t, const char *);
typedef CFTypeRef (*fn_IORegistryEntryCreateCFProperty)(io_registry_entry_t, CFStringRef, CFAllocatorRef, uint32_t);
typedef kern_return_t (*fn_IORegistryEntryGetChildIterator)(io_registry_entry_t, const char *, io_iterator_t *);
typedef io_object_t (*fn_IOIteratorNext)(io_iterator_t);
typedef kern_return_t (*fn_IOObjectRelease)(io_object_t);

static fn_IORegistryEntryFromPath p_IORegistryEntryFromPath = NULL;
static fn_IORegistryEntryCreateCFProperty p_IORegistryEntryCreateCFProperty = NULL;
static fn_IORegistryEntryGetChildIterator p_IORegistryEntryGetChildIterator = NULL;
static fn_IOIteratorNext p_IOIteratorNext = NULL;
static fn_IOObjectRelease p_IOObjectRelease = NULL;

static int load_iokit(void) {
    void *h = dlopen("/System/Library/Frameworks/IOKit.framework/IOKit", RTLD_LAZY);
    if (!h) return 0;
    p_IORegistryEntryFromPath = (fn_IORegistryEntryFromPath)dlsym(h, "IORegistryEntryFromPath");
    p_IORegistryEntryCreateCFProperty = (fn_IORegistryEntryCreateCFProperty)dlsym(h, "IORegistryEntryCreateCFProperty");
    p_IORegistryEntryGetChildIterator = (fn_IORegistryEntryGetChildIterator)dlsym(h, "IORegistryEntryGetChildIterator");
    p_IOIteratorNext = (fn_IOIteratorNext)dlsym(h, "IOIteratorNext");
    p_IOObjectRelease = (fn_IOObjectRelease)dlsym(h, "IOObjectRelease");
    return p_IORegistryEntryFromPath && p_IORegistryEntryCreateCFProperty && p_IOObjectRelease;
}

static void print_json_escaped(const char *s) {
    putchar('"');
    for (const unsigned char *p = (const unsigned char *)s; p && *p; ++p) {
        if (*p == '"') fputs("\\\"", stdout);
        else if (*p == '\\') fputs("\\\\", stdout);
        else if (*p == '\n') fputs("\\n", stdout);
        else if (*p == '\r') fputs("\\r", stdout);
        else if (*p == '\t') fputs("\\t", stdout);
        else if (*p < 0x20) printf("\\u%04x", *p);
        else putchar(*p);
    }
    putchar('"');
}

static int print_nul_strings_from_cf(CFTypeRef prop, int *printed_count) {
    if (!prop) return 0;
    if (CFGetTypeID(prop) == CFDataGetTypeID()) {
        CFDataRef data = (CFDataRef)prop;
        const uint8_t *bytes = CFDataGetBytePtr(data);
        CFIndex len = CFDataGetLength(data);
        CFIndex pos = 0;
        while (pos < len) {
            if (bytes[pos] == 0) {
                pos++;
                continue;
            }
            const char *str = (const char *)(bytes + pos);
            size_t slen = strnlen(str, (size_t)(len - pos));
            if (slen > 0) {
                char *buf = (char *)malloc(slen + 1);
                if (buf) {
                    memcpy(buf, str, slen);
                    buf[slen] = '\0';
                    if ((*printed_count)++ > 0) fputs(", ", stdout);
                    print_json_escaped(buf);
                    free(buf);
                }
            }
            pos += (CFIndex)slen + 1;
        }
        return 1;
    } else if (CFGetTypeID(prop) == CFStringGetTypeID()) {
        char buf[256] = {0};
        if (CFStringGetCString((CFStringRef)prop, buf, sizeof(buf), kCFStringEncodingUTF8) && buf[0]) {
            if ((*printed_count)++ > 0) fputs(", ", stdout);
            print_json_escaped(buf);
            return 1;
        }
    }
    return 0;
}

static void read_dt_single_string(const char *path, CFStringRef key, char *out, size_t out_sz) {
    out[0] = '\0';
    if (!p_IORegistryEntryFromPath) return;
    io_registry_entry_t entry = p_IORegistryEntryFromPath(0, path);
    if (!entry) return;
    CFTypeRef prop = p_IORegistryEntryCreateCFProperty(entry, key, kCFAllocatorDefault, 0);
    if (prop) {
        if (CFGetTypeID(prop) == CFDataGetTypeID()) {
            CFDataRef d = (CFDataRef)prop;
            CFIndex len = CFDataGetLength(d);
            size_t n = (size_t)len < out_sz - 1 ? (size_t)len : out_sz - 1;
            memcpy(out, CFDataGetBytePtr(d), n);
            out[n] = '\0';
        } else if (CFGetTypeID(prop) == CFStringGetTypeID()) {
            CFStringGetCString((CFStringRef)prop, out, (CFIndex)out_sz, kCFStringEncodingUTF8);
        }
        CFRelease(prop);
    }
    p_IOObjectRelease(entry);
}

static void dump_child_compatibles(const char *parent_path, int max_items) {
    int count = 0;
    putchar('[');
    if (p_IORegistryEntryFromPath && p_IORegistryEntryGetChildIterator && p_IOIteratorNext) {
        io_registry_entry_t parent = p_IORegistryEntryFromPath(0, parent_path);
        if (parent) {
            io_iterator_t it = 0;
            if (p_IORegistryEntryGetChildIterator(parent, "IODeviceTree", &it) == 0 && it) {
                io_object_t child;
                while ((child = p_IOIteratorNext(it)) != 0 && count < max_items) {
                    CFTypeRef prop = p_IORegistryEntryCreateCFProperty(child, CFSTR("compatible"), kCFAllocatorDefault, 0);
                    if (prop) {
                        print_nul_strings_from_cf(prop, &count);
                        CFRelease(prop);
                    }
                    p_IOObjectRelease(child);
                }
                p_IOObjectRelease(it);
            }
            p_IOObjectRelease(parent);
        }
    }
    putchar(']');
}

static uint64_t sysctl_u64(const char *name) {
    uint64_t v = 0;
    size_t sz = sizeof(v);
    if (sysctlbyname(name, &v, &sz, NULL, 0) == 0) return v;
    uint32_t v32 = 0;
    sz = sizeof(v32);
    if (sysctlbyname(name, &v32, &sz, NULL, 0) == 0) return (uint64_t)v32;
    return 0;
}

static void sysctl_str(const char *name, char *out, size_t out_sz) {
    out[0] = '\0';
    size_t sz = out_sz - 1;
    if (sysctlbyname(name, out, &sz, NULL, 0) == 0) {
        out[sz < out_sz ? sz : out_sz - 1] = '\0';
    }
}

static void read_system_version(char *family, size_t fsz, char *ver, size_t vsz, char *build, size_t bsz) {
    snprintf(family, fsz, "%s",
#if defined(TARGET_OS_OSX) && TARGET_OS_OSX
             "macOS"
#else
             "iOS"
#endif
    );
    ver[0] = '\0';
    build[0] = '\0';

    FILE *fp = fopen("/System/Library/CoreServices/SystemVersion.plist", "rb");
    if (!fp) return;
    fseek(fp, 0, SEEK_END);
    long sz = ftell(fp);
    fseek(fp, 0, SEEK_SET);
    if (sz <= 0 || sz > 65536) {
        fclose(fp);
        return;
    }
    uint8_t *buf = (uint8_t *)malloc((size_t)sz);
    if (!buf) {
        fclose(fp);
        return;
    }
    size_t n = fread(buf, 1, (size_t)sz, fp);
    fclose(fp);

    CFDataRef data = CFDataCreate(kCFAllocatorDefault, buf, (CFIndex)n);
    free(buf);
    if (!data) return;

    CFPropertyListRef plist = CFPropertyListCreateWithData(kCFAllocatorDefault, data, kCFPropertyListImmutable, NULL, NULL);
    CFRelease(data);
    if (!plist) return;

    if (CFGetTypeID(plist) == CFDictionaryGetTypeID()) {
        CFDictionaryRef dict = (CFDictionaryRef)plist;
        CFStringRef pname = (CFStringRef)CFDictionaryGetValue(dict, CFSTR("ProductName"));
        CFStringRef pver = (CFStringRef)CFDictionaryGetValue(dict, CFSTR("ProductVersion"));
        CFStringRef pbuild = (CFStringRef)CFDictionaryGetValue(dict, CFSTR("ProductBuildVersion"));
        char tmp[64] = {0};
        if (pname && CFGetTypeID(pname) == CFStringGetTypeID() &&
            CFStringGetCString(pname, tmp, sizeof(tmp), kCFStringEncodingUTF8)) {
            if (strstr(tmp, "macOS") || strstr(tmp, "Mac OS")) snprintf(family, fsz, "macOS");
            else if (strstr(tmp, "iPad")) snprintf(family, fsz, "iPadOS");
            else if (strstr(tmp, "iPhone")) {
                /* On some iPadOS builds ProductName still says "iPhone OS"; refine via hw.model */
                char hw_model[64] = {0};
                sysctl_str("hw.model", hw_model, sizeof(hw_model));
                snprintf(family, fsz, "%s", strncmp(hw_model, "iPad", 4) == 0 ? "iPadOS" : "iOS");
            }
        }
        if (pver && CFGetTypeID(pver) == CFStringGetTypeID())
            CFStringGetCString(pver, ver, (CFIndex)vsz, kCFStringEncodingUTF8);
        if (pbuild && CFGetTypeID(pbuild) == CFStringGetTypeID())
            CFStringGetCString(pbuild, build, (CFIndex)bsz, kCFStringEncodingUTF8);
    }
    CFRelease(plist);
}

int main(void) {
    int has_iokit = load_iokit();

    char os_family[32], os_ver[32], os_build[32];
    read_system_version(os_family, sizeof(os_family), os_ver, sizeof(os_ver), os_build, sizeof(os_build));

    char kernel_ver[256], hw_model[64], dt_model[128];
    sysctl_str("kern.version", kernel_ver, sizeof(kernel_ver));
    sysctl_str("hw.model", hw_model, sizeof(hw_model));
    read_dt_single_string("IODeviceTree:/", CFSTR("model"), dt_model, sizeof(dt_model));

    uint64_t page_size = sysctl_u64("hw.pagesize");
    uint64_t cpu_cores = sysctl_u64("hw.physicalcpu");
    uint64_t ram_mb = sysctl_u64("hw.memsize") / (1024ULL * 1024ULL);

    printf("{\n");
    printf("  \"os_family\": "); print_json_escaped(os_family); printf(",\n");
    printf("  \"os_version\": "); print_json_escaped(os_ver); printf(",\n");
    printf("  \"os_build\": "); print_json_escaped(os_build); printf(",\n");
    printf("  \"spoofed_model\": "); print_json_escaped(hw_model); printf(",\n");
    printf("  \"kernel_version\": "); print_json_escaped(kernel_ver); printf(",\n");
    printf("  \"page_size_bytes\": %llu,\n", (unsigned long long)(page_size ? page_size : 4096));
    printf("  \"cpu_cores\": %llu,\n", (unsigned long long)(cpu_cores ? cpu_cores : 1));
    printf("  \"ram_mb\": %llu,\n", (unsigned long long)(ram_mb ? ram_mb : 1024));
    printf("  \"dt_model\": "); print_json_escaped(dt_model); printf(",\n");

    printf("  \"dt_compatible\": [");
    if (has_iokit) {
        io_registry_entry_t root = p_IORegistryEntryFromPath(0, "IODeviceTree:/");
        if (root) {
            CFTypeRef prop = p_IORegistryEntryCreateCFProperty(root, CFSTR("compatible"), kCFAllocatorDefault, 0);
            int count = 0;
            print_nul_strings_from_cf(prop, &count);
            if (prop) CFRelease(prop);
            p_IOObjectRelease(root);
        }
    }
    printf("],\n");

    printf("  \"cpu_compatibles\": ");
    dump_child_compatibles("IODeviceTree:/cpus", 32);
    printf(",\n");

    printf("  \"arm_io_compatibles\": ");
    dump_child_compatibles("IODeviceTree:/arm-io", 32);
    printf(",\n");

    const struct { const char *sysctl_key; const char *flag; } isa_table[] = {
        { "hw.optional.neon", "neon" },
        { "hw.optional.arm.FEAT_DotProd", "dotprod" },
        { "hw.optional.arm.FEAT_I8MM", "i8mm" },
        { "hw.optional.arm.FEAT_BF16", "bf16" },
        { "hw.optional.arm.FEAT_FP16", "fp16" },
        { "hw.optional.arm.FEAT_AES", "aes" },
        { "hw.optional.arm.FEAT_SHA3", "sha3" },
        { "hw.optional.armv8_2_sha3", "sha3" },
        { "hw.optional.arm.FEAT_RCPC", "rcpc" },
        { "hw.optional.arm.FEAT_SME", "sme" },
    };
    printf("  \"isa_features\": [");
    int isa_cnt = 0;
    int seen_sha3 = 0;
    for (size_t i = 0; i < sizeof(isa_table) / sizeof(isa_table[0]); ++i) {
        if (strcmp(isa_table[i].flag, "sha3") == 0 && seen_sha3) continue;
        if (sysctl_u64(isa_table[i].sysctl_key) != 0) {
            if (strcmp(isa_table[i].flag, "sha3") == 0) seen_sha3 = 1;
            if (isa_cnt++ > 0) fputs(", ", stdout);
            print_json_escaped(isa_table[i].flag);
        }
    }
    printf("]\n}\n");
    return 0;
}
