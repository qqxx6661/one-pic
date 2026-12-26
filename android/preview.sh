#!/usr/bin/env bash
# CI tests the exact signed APK. Keep it only on the delivery ref, outside source history.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ -z "$(git status --porcelain)" ]] || { echo "Commit the checked source first"; exit 1; }
version=$(sed -n 's/.*android:versionName="\([0-9.]*\)".*/\1/p' android/AndroidManifest.xml)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
apk="dist-android/OnePic-Android-$version.apk"
(cd dist-android && sha256sum -c SHA256SUMS.txt)
test -s "$apk"
title="test: verify signed Android preview in an emulator"
if [[ ${1:-} == --publish ]]; then
    title="release: android-v$version"
    [[ -z "$(git ls-remote origin "refs/tags/android-v$version")" ]] || { echo "Tag already exists"; exit 1; }
    git push origin HEAD:refs/heads/feat/android-preview
fi
ref=refs/heads/ci/android-apk
parents=(-p HEAD)
if [[ -n "$(git ls-remote origin "$ref")" ]]; then
    git fetch origin "$ref"
    parents+=(-p "$(git rev-parse FETCH_HEAD)")
fi
work=$(mktemp -d)
trap 'python3 -c "import shutil,sys;shutil.rmtree(sys.argv[1])" "$work"' EXIT
export GIT_INDEX_FILE="$work/index"
git read-tree HEAD
git update-index --add --cacheinfo 100644,"$(git hash-object -w "$apk")",OnePic-Android.apk
commit=$(git commit-tree "$(git write-tree)" "${parents[@]}" -m "$title")
git push origin "$commit:$ref"
echo "Android workflow commit $commit"
