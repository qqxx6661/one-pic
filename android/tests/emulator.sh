#!/usr/bin/env bash
set -euo pipefail
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
export TEST_PASSWORD="x$(openssl rand -hex 8)"
echo "::add-mask::$TEST_PASSWORD"
image='system-images;android-34;google_apis;x86_64'
sdkmanager --install 'platform-tools' 'emulator' "$image" > "$RUNNER_TEMP/sdk.log"
echo no | avdmanager create avd -n gallery -k "$image" -d pixel_5
emulator -avd gallery -no-window -no-boot-anim -no-snapshot -no-audio -gpu swiftshader_indirect -camera-back none > "$RUNNER_TEMP/emu.log" 2>&1 &
emulator_pid=$!
node android/tests/server.mjs &
server_pid=$!
trap 'kill "$server_pid" "$emulator_pid" 2>/dev/null || true' EXIT
if ! timeout 220 bash -c 'adb wait-for-device; until adb shell getprop sys.boot_completed | grep -q 1; do sleep 2; done'; then
    tail -50 "$RUNNER_TEMP/emu.log"
    exit 1
fi
adb shell input keyevent 82
adb shell settings put secure show_ime_with_hard_keyboard 0
for scale in window_animation_scale transition_animation_scale animator_duration_scale; do
    adb shell settings put global "$scale" 0
done
adb reverse tcp:4183 tcp:4183
adb install --no-streaming "$1"
adb shell dumpsys webviewupdate | head -10
python3 -u android/tests/smoke.py || { adb logcat -d -s AndroidRuntime:E chromium:E | tail -45; exit 1; }
