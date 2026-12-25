FRAMEWORKS = -framework Foundation -framework CoreFoundation -framework Metal -framework Accelerate -framework VideoToolbox -framework IOSurface

.PHONY: macos ios clean

macos:
	clang++ -O2 -fobjc-arc -arch arm64 unixnu_bench_native.mm $(FRAMEWORKS) -o unixnu-bench-macos

ios:
	xcrun -sdk iphoneos clang++ -O2 -fobjc-arc -arch arm64 -miphoneos-version-min=16.0 \
		unixnu_bench_native.mm $(FRAMEWORKS) -o unixnu-bench-ios

clean:
	rm -f unixnu-bench-macos unixnu-bench-ios
