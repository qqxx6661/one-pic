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
ent="$(dirname "$app")/Test.entitlements"
cp macos/OnePic.entitlements "$ent"
/usr/libexec/PlistBuddy -c "Add :com.apple.security.network.client bool true" "$ent"
codesign --force --sign - --timestamp=none --entitlements "$ent" "$app"
diagnose() {
  /usr/bin/log show --last 50s --style compact --predicate 'process == "OnePic" OR (process == "kernel" AND eventMessage CONTAINS "OnePic") OR (process == "sandboxd" AND eventMessage CONTAINS "OnePic")' | grep -iE "fail|error|deny|terminate|crash|invalid" | cut -c1-320 | tail -35 || true
}
trap diagnose ERR
python3 - "$app/Contents/MacOS/OnePic" <<'PY'
import subprocess, sys
subprocess.run([sys.argv[1]], timeout=90, check=True)
PY
