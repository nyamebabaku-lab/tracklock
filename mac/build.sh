#!/bin/bash
# Builds TrackLock.app (universal: Apple silicon + Intel) and TrackLock-mac.zip. Runs on macOS (GitHub Actions macos runner).
# Needs VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY; VERSION (default 1.0.0).
set -euo pipefail
cd "$(dirname "$0")"
VERSION="${VERSION:-1.0.0}"
rm -rf build && mkdir -p build
cat > build/BuildInfo.swift <<SWIFT
enum BuildInfo {
    static let url = "${VITE_SUPABASE_URL}"
    static let anon = "${VITE_SUPABASE_ANON_KEY}"
    static let version = "${VERSION}"
}
SWIFT
for arch in arm64 x86_64; do
  swiftc -O -target ${arch}-apple-macos11 -o build/TrackLock-${arch} Sources/*.swift build/BuildInfo.swift
done
APP=build/TrackLock.app
mkdir -p $APP/Contents/MacOS $APP/Contents/Resources
lipo -create build/TrackLock-arm64 build/TrackLock-x86_64 -output $APP/Contents/MacOS/TrackLock
sed "s/__VERSION__/${VERSION}/g" Info.plist > $APP/Contents/Info.plist
if [ -f ../public/icon-512.png ]; then
  mkdir -p build/icon.iconset
  for s in 16 32 128 256 512; do sips -z $s $s ../public/icon-512.png --out build/icon.iconset/icon_${s}x${s}.png >/dev/null; done
  iconutil -c icns build/icon.iconset -o $APP/Contents/Resources/TrackLock.icns || true
fi
codesign --force --deep -s - $APP   # ad-hoc signature (needed on Apple silicon)
(cd build && ditto -c -k --keepParent TrackLock.app TrackLock-mac.zip)
echo "1.0 build OK: $(du -sh $APP | cut -f1)"
