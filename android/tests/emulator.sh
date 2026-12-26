#!/usr/bin/env bash
set -euo pipefail
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
export TEST_PASSWORD="x$(openssl rand -hex 8)"
echo "::add-mask::$TEST_PASSWORD"
api=${API_LEVEL:-34}
image="system-images;android-${api};google_apis;x86_64"
sdkmanager --install 'platform-tools' 'emulator' "$image" > "$RUNNER_TEMP/sdk.log"
export ANDROID_AVD_HOME="$RUNNER_TEMP/avd"
mkdir -p "$ANDROID_AVD_HOME"
avd="$ANDROID_AVD_HOME/gallery.avd"
echo no | avdmanager create avd -f -n gallery -k "$image" -d pixel_5 -p "$avd"
test -s "$avd/config.ini"
if [[ ! -f "$ANDROID_AVD_HOME/gallery.ini" ]]; then
    printf 'avd.ini.encoding=UTF-8\npath=%s\ntarget=android-%s\n' "$avd" "$api" > "$ANDROID_AVD_HOME/gallery.ini"
fi
emulator -list-avds | grep -Fx gallery
emulator -avd gallery -no-window -no-boot-anim -no-snapshot -no-audio -gpu swiftshader -camera-back none > "$RUNNER_TEMP/emu.log" 2>&1 &
emulator_pid=$!
node android/tests/server.mjs &
server_pid=$!
trap 'kill "$server_pid" "$emulator_pid" 2>/dev/null || true' EXIT
adb start-server
for i in {1..110}; do
    if ! kill -0 "$emulator_pid" || adb shell getprop sys.boot_completed 2>/dev/null | grep -q 1; then break; fi
    sleep 2
done
if ! adb shell getprop sys.boot_completed | grep -q 1; then
    tail -50 "$RUNNER_TEMP/emu.log"
    exit 1
fi
adb shell wm size 720x1520
adb shell wm density 285
adb shell input keyevent 82
adb shell settings put secure show_ime_with_hard_keyboard 0
for scale in window_animation_scale transition_animation_scale animator_duration_scale; do
    adb shell settings put global "$scale" 0
done
adb reverse tcp:4183 tcp:4183
if [[ $api == 29 ]]; then
    prior="$RUNNER_TEMP/preview-010.apk"
    curl -fsSL --retry 3 https://github.com/qqxx6661/one-pic/releases/download/android-v0.1.0/OnePic-Android-0.1.0.apk -o "$prior"
    echo "1bea556918eb60da89333aff936a3334a5b00a7be2012e22aedc9d65030e59cc  $prior" | sha256sum -c -
    adb install --no-streaming "$prior"
    adb shell svc wifi disable
    adb shell svc data disable
fi
adb install -r --no-streaming "$1"
adb shell dumpsys webviewupdate | head -10
python3 -u android/tests/smoke.py || { adb logcat -d -s AndroidRuntime:E chromium:E | tail -45; exit 1; }
