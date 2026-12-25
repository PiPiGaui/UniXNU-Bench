# UniXNU Cross-OS Hardware Probe (`probe/`)

`unixnu_probe.c` is a standalone, zero-third-party-dependency C probe that runs across **macOS**, **iPadOS**, and **iOS** on UniXNU.

## How It Recovers the Real SoC on All 3 OSes

1. **Layer 1 (Sandbox-safe across macOS, iPadOS `.ipa`, and iOS `.ipa`)**:
   - Dynamically opens `/System/Library/Frameworks/IOKit.framework/IOKit` via `dlopen` (no private SDK stubs required).
   - Reads `IODeviceTree:/` `compatible` (where UniXNU prepends the spoofed Apple board at index `0` and preserves the real device-tree board & SoC strings at indices `1..N`, e.g., `["K114cAP", "lenovo,baldur", "qcom,sm8850"]`).
   - Reads hardware ARM64 ISA flags via `sysctlbyname("hw.optional.arm.*")`, real page size (`4096` vs `16384`), core count, RAM, and `SystemVersion.plist`.
2. **Layer 2 (macOS / CLI / Unsandboxed SSH & USB Terminal)**:
   - Enumerates `IODeviceTree:/cpus/*` (`compatible` per core, e.g., `qcom,oryon`, `arm,cortex-x3`) and `IODeviceTree:/arm-io/*` peripheral prefixes (`qcom,sm8550-ufshc`, `qcom,adreno-*`).
   - Gracefully returns empty arrays if blocked inside a strict iOS/iPadOS App sandbox.
3. **Server-Side Refinement**:
   - Pipe output directly into `POST /api/v1/identify-soc` to match against the synced `UniXNU/devices.toml` catalog (resolving sub-variants like `lenovo,baldur` → `SM8850P`).
