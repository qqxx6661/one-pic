#!/bin/bash
# Run in the prepared dist-mac directory on macOS. No developer credentials needed.
set -eu
cd "$(dirname "$0")"
if [ "$(uname -s)" != Darwin ]; then echo '请在 Mac 上构建。' >&2; exit 1; fi
if [ ! -f OnePic.html ]; then echo '请先在项目根目录运行 npm run build:mac，再运行 bash dist-mac/build.sh。' >&2; exit 1; fi
umask 077
dir="$(mktemp -d "./build.XXXXXXXX")"
app="$dir/One Pic.app"
res="$app/Contents/Resources"
mkdir -p "$app/Contents/MacOS" "$res" "$dir/OnePic.iconset"
cp Info.plist "$app/Contents/"
cp OnePic.html NOTICES.txt "$res/"
for n in 16 32 128 256 512; do
  sips -z "$n" "$n" Icon.png --out "$dir/OnePic.iconset/icon_${n}x${n}.png" >/dev/null
  sips -z "$((2*n))" "$((2*n))" Icon.png --out "$dir/OnePic.iconset/icon_${n}x${n}@2x.png" >/dev/null
done
iconutil -c icns "$dir/OnePic.iconset" -o "$res/OnePic.icns"
for arch in arm64 x86_64; do
  xcrun --sdk macosx swiftc -swift-version 5 -target "$arch-apple-macos14.0" -parse-as-library -O \
    Host.swift Library.swift Folders.swift Images.swift -o "$dir/OnePic-$arch"
done
xcrun lipo -create "$dir/OnePic-arm64" "$dir/OnePic-x86_64" -output "$app/Contents/MacOS/OnePic"
# Local ad-hoc identity only. Apply sandbox entitlements to the finished universal binary.
codesign --force --sign - --timestamp=none --entitlements OnePic.entitlements "$app"
codesign --verify --strict --verbose=2 "$app"
if [ ! -e 'One Pic.app' ] && [ ! -L 'One Pic.app' ]; then
  mv "$app" 'One Pic.app'
  app='One Pic.app'
fi
echo "构建完成 · $app"
