#!/bin/bash
# Reproduce the unmodified LGPL build. No network or pathname protocols in the decoder.
set -eu
out="$(pwd)/.mac-codec"
version=7.1.5
tmp=$(mktemp -d)
mkdir -p "$out"
cd "$tmp"
curl -fLsS --retry 3 "https://ffmpeg.org/releases/ffmpeg-$version.tar.xz" -o source.tar.xz
echo "de668509caf9e35e3cd162473441fdb29538c6d96ed080292b3cf9e6fc5d558f  source.tar.xz" | shasum -a 256 -c -
tar xf source.tar.xz
cd "ffmpeg-$version"
export MACOSX_DEPLOYMENT_TARGET=14.0
./configure --disable-everything --disable-autodetect --disable-network --disable-programs --enable-ffmpeg \
  --disable-doc --disable-debug --disable-x86asm --disable-avdevice --disable-postproc --disable-symver \
  --enable-protocol=fd,pipe --enable-videotoolbox --enable-audiotoolbox \
  --enable-demuxer=mov,matroska,image_jpeg_pipe,image_webp_pipe,image_png_pipe,gif,image_bmp_pipe,image_tiff_pipe \
  --enable-parser=h264,hevc,av1,vp9,vp8,mpeg4video,aac,opus,mjpeg,png,webp,gif \
  --enable-decoder=h264,hevc,mpeg4,prores,vp9,vp8,av1,mjpeg,png,webp,gif,tiff,bmp,aac,mp3,opus,vorbis,pcm_s16le \
  --enable-encoder=mjpeg,rawvideo,h264_videotoolbox,aac,wrapped_avframe --enable-muxer=mp4,image2pipe,rawvideo,null \
  --enable-zlib --enable-filter=scale,setsar,fps,format,scdet,metadata,aresample,transpose,hflip,vflip,rotate,trim,atrim,null,anull >config-summary.txt
make -s -j"$(sysctl -n hw.ncpu)" ffmpeg >build.log
./ffmpeg -v error -protocols | grep -w fd
./ffmpeg -v error -demuxers | grep -w webp_pipe
./ffmpeg -v error -filters | grep -w scdet
cp ffmpeg COPYING.LGPLv2.1 "$out/"
