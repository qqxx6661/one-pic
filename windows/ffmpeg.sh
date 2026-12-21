#!/bin/bash
# Reproduce the unmodified LGPL build. No network or pathname protocols in the decoder.
set -eu
out="$(pwd)/.win-codec"
version=7.1.5
tmp=$(mktemp -d)
mkdir -p "$out"
cd "$tmp"
curl -fLsS --retry 3 "https://ffmpeg.org/releases/ffmpeg-$version.tar.xz" -o source.tar.xz
echo "de668509caf9e35e3cd162473441fdb29538c6d96ed080292b3cf9e6fc5d558f  source.tar.xz" | shasum -a 256 -c -
tar xf source.tar.xz
curl -fsSL --retry 3 https://codeload.github.com/madler/zlib/tar.gz/refs/tags/v1.3.1 -o zlib.tar.gz
echo "17e88863f3600672ab49182f217281b6fc4d3c762bde361935e436a95214d05c  zlib.tar.gz" | sha256sum -c -
tar xf zlib.tar.gz
prefix=x86_64-w64-mingw32-
(cd zlib-1.3.1 && make -s -j4 -f win32/Makefile.gcc PREFIX=$prefix libz.a)
cp zlib-1.3.1/LICENSE "$out/zlib-LICENSE.txt"
cd "ffmpeg-$version"
./configure --arch=x86_64 --target-os=mingw32 --enable-cross-compile --cross-prefix=$prefix \
  --extra-cflags="-I$tmp/zlib-1.3.1" --extra-ldflags="-L$tmp/zlib-1.3.1 -static" \
  --disable-everything --disable-autodetect --disable-network --disable-programs --enable-ffmpeg \
  --disable-doc --disable-debug --disable-x86asm --disable-avdevice --disable-postproc --disable-symver \
  --enable-protocol=fd,pipe --enable-mediafoundation \
  --enable-demuxer=mov,matroska,image_jpeg_pipe,image_webp_pipe,image_png_pipe,gif,image_bmp_pipe,image_tiff_pipe \
  --enable-parser=h264,hevc,av1,vp9,vp8,mpeg4video,aac,opus,mjpeg,png,webp,gif \
  --enable-decoder=h264,hevc,mpeg4,prores,vp9,vp8,av1,mjpeg,png,webp,gif,tiff,bmp,aac,mp3,opus,vorbis,pcm_s16le \
  --enable-encoder=mjpeg,rawvideo,h264_mf,aac,wrapped_avframe --enable-muxer=mp4,image2pipe,rawvideo,null \
  --enable-zlib --enable-filter=scale,setsar,fps,format,scdet,metadata,aresample,transpose,hflip,vflip,rotate,trim,atrim,null,anull >config-summary.txt
make -s -j4 ffmpeg.exe >build.log
cp ffmpeg.exe COPYING.LGPLv2.1 "$out/"
