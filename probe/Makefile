CC ?= clang

.PHONY: macos ios clean

macos:
	$(CC) -O2 -Wall -Wextra -arch arm64 unixnu_probe.c -framework CoreFoundation -o unixnu-probe-macos

ios:
	xcrun -sdk iphoneos clang -O2 -Wall -Wextra -arch arm64 -miphoneos-version-min=16.0 \
		unixnu_probe.c -framework CoreFoundation -o unixnu-probe-ios

clean:
	rm -f unixnu-probe-macos unixnu-probe-ios
