#!/bin/bash
# Run after npm run build:mac on a Mac, using an official Node 24 distribution.
set -eu
cd "$(dirname "$0")/.."
export MACOSX_DEPLOYMENT_TARGET=14.0
arch=$(node -p process.arch)
tmp=$(mktemp -d)
app="$tmp/One Pic.app"
bin="$app/Contents/MacOS"
res="$app/Contents/Resources"
rt="$res/runtime"
mods="$rt/node_modules"
node=$(node -p process.execPath)
prefix=$(dirname "$(dirname "$node")")
mkdir -p "$bin" "$res/server" "$res/dist" "$mods" "$tmp/OnePic.iconset"
cp macos/Info.plist "$app/Contents/"
plutil -replace CFBundleShortVersionString -string 0.2 "$app/Contents/Info.plist"
plutil -replace CFBundleVersion -string 2 "$app/Contents/Info.plist"
cp dist-mac/NOTICES.txt "$res/"
cp -R dist-mac/site/{index.html,assets} "$res/dist/"
cp server/*.mjs server/vision-terms.json "$res/server/"
cp macos/runtime/{*.mjs,package.json} "$rt/"
cp "$node" "$bin/node"
cp .mac-codec/ffmpeg "$bin/ffmpeg"
cp .mac-codec/COPYING.LGPLv2.1 "$res/FFmpeg-LGPL.txt"
cp macos/ffmpeg.sh "$res/FFmpeg-build.txt"
cp "$prefix/LICENSE" "$res/Node-LICENSE.txt"
curl -fsSL --retry 3 https://raw.githubusercontent.com/microsoft/onnxruntime/v1.23.2/LICENSE -o "$res/ORT-LICENSE.txt"
curl -fsSL --retry 3 https://raw.githubusercontent.com/microsoft/onnxruntime/v1.23.2/ThirdPartyNotices.txt -o "$res/ORT-NOTICES.txt"
deps=macos/runtime/node_modules
for d in @sctg/sentencepiece-js app-root-path buffer base64-js ieee754 jpeg-js onnxruntime-common; do
  mkdir -p "$mods/$(dirname "$d")"
  cp -R "$deps/$d" "$mods/$d"
done
if [ "$arch" = x64 ]; then
  ort=onnxruntime-web
  mkdir -p "$mods/$ort/dist"
  cp "$deps/$ort/package.json" "$mods/$ort/"
  cp "$deps/$ort/dist"/{ort.node.min.mjs,ort-wasm-simd-threaded.mjs,ort-wasm-simd-threaded.wasm} "$mods/$ort/dist/"
else
  ort=onnxruntime-node
  lib=bin/napi-v6/darwin
  mkdir -p "$mods/$ort/$lib"
  cp -R "$deps/$ort/$lib/$arch" "$mods/$ort/$lib/"
  cp -R "$deps/$ort"/{dist,package.json} "$mods/$ort/"
  for obj in "$mods/$ort/$lib/$arch/"*; do codesign --force --sign - --timestamp=none "$obj"; done
fi
for n in 16 32 128 256 512; do
  sips -z "$n" "$n" macos/Icon.png --out "$tmp/OnePic.iconset/icon_${n}x${n}.png" >/dev/null
  sips -z "$((2*n))" "$((2*n))" macos/Icon.png --out "$tmp/OnePic.iconset/icon_${n}x${n}@2x.png" >/dev/null
done
iconutil -c icns "$tmp/OnePic.iconset" -o "$res/OnePic.icns"
xcrun clang -O2 -fobjc-arc -bundle -undefined dynamic_lookup -I"$prefix/include/node" macos/Native.m -framework Foundation -o "$rt/desktop.node"
xcrun swiftc -swift-version 5 -O macos/Tool.swift -o "$bin/OnePicTool"
codesign --force --sign - --timestamp=none "$rt/desktop.node"
for obj in node ffmpeg OnePicTool; do codesign --force --sign - --timestamp=none --entitlements macos/Child.entitlements "$bin/$obj"; done
host() {
  xcrun swiftc -swift-version 5 -parse-as-library macos/{Library,Legacy,Desktop}.swift "$@" -o "$bin/OnePic"
  codesign --force --sign - --timestamp=none --entitlements macos/Desktop.entitlements "$app"
  codesign --verify --strict --verbose=2 "$app"
}
host -O
ditto -c -k --keepParent "$app" "dist-mac/OnePic-Mac-$arch.zip"
if [ "${1:-}" = check ];then
  plutil -replace CFBundleIdentifier -string "local.onepic.check.$(uuidgen)" "$app/Contents/Info.plist"
  mkdir -p "$res/Fixture/假期"
  cp public/demo/0.webp "$res/Fixture/假期/pic.webp"
  cp tests/fixtures/phone.heic macos/test-label.jpg "$res/Fixture/"
  cp -R dist-mac/OnePic-SigLIP "$res/Models"
  cp public/demo/2.mp4 "$res/Fixture/clip.mp4"
  host -D MAC_SMOKE macos/DesktopCheck.swift
  python3 - "$bin/OnePic" <<'PY'
import subprocess,sys,time
for arg in ('seed','restore'):
    subprocess.run([sys.argv[1],arg],timeout=210,check=True)
    time.sleep(2)
PY
fi
