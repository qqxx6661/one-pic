#!/bin/bash
# Optional offline model pack. The running app never downloads weights or sends media.
set -eu
cd "$(dirname "$0")/.."
root=dist-mac/OnePic-SigLIP
url=https://huggingface.co/pulsejet/siglip-base-patch16-256-multilingual-onnx/resolve/443f7a60fb4cd33e220fcf9e6a9a1fdc948e8d82
mkdir -p "$root"
while read -r sha name; do
  local_path="$root/${name##*/}"
  if ! echo "$sha  $local_path" | shasum -a 256 -c - >/dev/null 2>&1;then
    curl -fsSL --retry 3 --max-time 240 "$url/$name" -o "$local_path"
  fi
  echo "$sha  $local_path" | shasum -a 256 -c -
done <<'HASHES'
9dd7c669514965a47cd1013c8069f2cb144b3e45786c0cf5ec363f283780bc7c onnx/vision_model_quantized.onnx
dbcd59207739cc2a222a881b766d32f37a7297e981f5f9594d36d52b741b0164 onnx/text_model_quantized.onnx
ef78f86560d809067d12bac6c09f19a462cb3af3f54d2b8acbba26e1433125d6 spiece.model
HASHES
cp plugins/inference/LICENSE "$root/"
sed '/^PaddleOCR/,$d' plugins/inference/NOTICE > "$root/NOTICE"
