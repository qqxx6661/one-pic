#!/usr/bin/env bash
# Bare Android SDK + JDK. No remote analytics, embedded secrets or dependencies.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
tools=${ANDROID_BUILD_TOOLS:-${ANDROID_HOME:?set ANDROID_HOME}/build-tools/35.0.0}
platform=${ANDROID_PLATFORM:-${ANDROID_HOME:?set ANDROID_HOME}/platforms/android-35/android.jar}
keys=${ONEPIC_SIGNING_DIR:?set ONEPIC_SIGNING_DIR to a private directory outside this checkout}
[[ "$keys" = /* && "$(realpath -m "$keys")/" != "$(pwd)/"* ]] || { echo 'Choose a private signing folder outside this repository'; exit 1; }
mkdir -p dist-android
tmp=$(mktemp -d "$PWD/dist-android/work.XXXXXXXX")
trap 'python3 -c "import shutil,sys;shutil.rmtree(sys.argv[1])" "$tmp"' EXIT
out="$PWD/dist-android/OnePic-Android-$(sed -n 's/.*android:versionName="\([^"]*\)".*/\1/p' android/AndroidManifest.xml).apk"
if [[ ${1:-} == --create-key ]]; then
    mkdir -p "$keys"
    [[ ! -e "$keys/onepic.p12" && ! -e "$keys/password" ]] || { echo 'Signing material already exists'; exit 1; }
    openssl rand -hex 32 > "$keys/password"
    keytool -genkeypair -alias onepic -keyalg RSA -keysize 3072 -validity 10000 -storetype PKCS12 \
        -dname "CN=One Pic Android" -keystore "$keys/onepic.p12" -storepass:file "$keys/password"
fi
test -s "$keys/onepic.p12" && test -s "$keys/password" || { echo 'Missing signing files. Use --create-key only for a new application.'; exit 1; }
compiler=(java -m jdk.compiler/com.sun.tools.javac.Main)
"${compiler[@]}" -d "$tmp/check" android/src/Endpoint.java android/tests/EndpointTest.java
java -ea -cp "$tmp/check" io.github.qqxx6661.onepic.EndpointTest
if [[ ${ONEPIC_REUSE_DEMO:-} != 1 ]]; then npm run build:demo -- --android; fi
mkdir -p "$tmp"/{classes,dex,assets,res/drawable-nodpi}
cp -R android/res/. "$tmp/res"
cp -R android/assets/. "$tmp/assets"
cp -R dist-android/showcase "$tmp/assets/showcase"
grep '  0.webp$' scripts/demo.sha256 | (cd public/demo && sha256sum -c -)
cp public/demo/0.webp "$tmp/res/drawable-nodpi/cover.webp"
"$tools/aapt2" compile --dir "$tmp/res" -o "$tmp/resources.zip"
"$tools/aapt2" link -I "$platform" --manifest android/AndroidManifest.xml --java "$tmp/gen" \
    -A "$tmp/assets" -0 mp4 -o "$tmp/base.apk" "$tmp/resources.zip"
"${compiler[@]}" -encoding UTF-8 -source 8 -target 8 -Xlint:-options -bootclasspath "$platform" \
    -classpath "$tools/core-lambda-stubs.jar" -d "$tmp/classes" android/src/*.java "$tmp/gen"/io/github/qqxx6661/onepic/R.java
"$tools/d8" --release --min-api 26 --lib "$platform" --output "$tmp/dex" "$tmp/classes"/io/github/qqxx6661/onepic/*.class
python3 - "$tmp" <<'PY'
from pathlib import Path
from zipfile import ZipFile
import sys
p=Path(sys.argv[1])
with ZipFile(p/'base.apk','a') as z:
    z.write(p/'dex/classes.dex','classes.dex')
PY
"$tools/zipalign" -f 4 "$tmp/base.apk" "$tmp/aligned.apk"
"$tools/apksigner" sign --ks "$keys/onepic.p12" --ks-key-alias onepic --ks-pass "file:$keys/password" \
    --v4-signing-enabled false --out "$out" "$tmp/aligned.apk"
"$tools/apksigner" verify --verbose --print-certs "$out"
"$tools/zipalign" -c 4 "$out"
"$tools/aapt" dump badging "$out" | grep -E '^(package:|sdkVersion:|targetSdkVersion:|uses-permission:|launchable-activity:)'
(cd dist-android && sha256sum "$(basename "$out")" > SHA256SUMS.txt && cat SHA256SUMS.txt)
