#!/bin/sh
# Publish only dist-demo, with isolated history.
set -eu
npm run build:demo
if [ -n "${ONEPIC_RELEASE_SHA:-}" ]; then
  test "$(git rev-parse HEAD)" = "$ONEPIC_RELEASE_SHA"
  test -z "$(git status --porcelain)"
  current=$(git ls-remote --exit-code origin refs/heads/feat/gallery-prototype)
  test "${current%%[[:space:]]*}" = "$ONEPIC_RELEASE_SHA"
fi
repo=$(git rev-parse --absolute-git-dir)
ref=refs/heads/gh-pages
remote=$(git ls-remote --refs origin "$ref")
parent=${remote%%[[:space:]]*}
if [ -n "$parent" ]; then
  git fetch --no-tags origin "$ref"
  git cat-file -e "$parent:.nojekyll"
fi

temp=$(mktemp -d)
trap 'rm -f "$temp/index"; rmdir "$temp"' EXIT
export GIT_INDEX_FILE="$temp/index"
export GIT_DIR="$repo"
cd dist-demo
export GIT_WORK_TREE="$PWD"
git read-tree --empty
git add --force -- .nojekyll index.html icon.svg assets/index-*.css assets/index-*.js thumbs/*.webp demo/*.webp demo/*.mp4
if [ -n "$parent" ]; then
  # Preserve any custom domain configured through GitHub Pages.
  git ls-tree "$parent" -- CNAME | git update-index --index-info
  set -- -p "$parent"
else
  set --
fi
tree=$(git write-tree)
if [ -n "$parent" ] && [ "$tree" = "$(git rev-parse "$parent^{tree}")" ]; then
  echo 'Demo already up to date.'
  exit 0
fi
commit=$(git commit-tree "$tree" "$@" -m 'Publish One Pic static demo')
git push origin "$commit:$ref"
