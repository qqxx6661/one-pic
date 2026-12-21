#!/bin/bash
# Start a separate sandboxed build on the macOS runner, with a simulated picker.
set -eu
cd "$(dirname "$0")/.."
app="$(mktemp -d)/Smoke.app"
res="$app/Contents/Resources"
mkdir -p "$app/Contents/MacOS" "$res/Fixture/旅途"
cp macos/Info.plist "$app/Contents/"
plutil -replace CFBundleIdentifier -string "local.onepic.smoke.$(uuidgen)" "$app/Contents/Info.plist"
cp public/demo/0.webp "$res/Fixture/旅途/pic.webp"
cp public/demo/2.mp4 "$res/Fixture/clip.mp4"
cp dist-mac/OnePic.html "$res/"
export MACOSX_DEPLOYMENT_TARGET=14.0
xcrun swiftc -swift-version 5 -parse-as-library -D MAC_SMOKE macos/{Host,Images,Library,Folders,Smoke}.swift -o "$app/Contents/MacOS/OnePic"
codesign --force --sign - --timestamp=none --entitlements macos/OnePic.entitlements "$app"
python3 - "$app/Contents/MacOS/OnePic" <<'PY'
import subprocess, sys
for phase in ('seed', 'restore'):
    subprocess.run([sys.argv[1], phase], timeout=90, check=True)
PY
cmp public/demo/0.webp "$res/Fixture/旅途/pic.webp"
cmp public/demo/2.mp4 "$res/Fixture/clip.mp4"
