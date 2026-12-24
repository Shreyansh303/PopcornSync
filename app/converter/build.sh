#!/bin/bash
# Builds the page's converter: FFmpeg as WebAssembly, in two sizes.
#
#   build.sh sound <folder>   decodes a movie's sound and makes AAC: what almost every movie needs. LGPL.
#   build.sh film <folder>    also decodes old kinds of films (AVI, MPEG, WMV ...) and makes H.264. GPL, because of x264.
#
# Runs in the emscripten/emsdk image named in .github/workflows/converter.yml. The way from C to the page is
# ffmpeg.wasm's (https://github.com/ffmpegwasm/ffmpeg.wasm, version 12.15, as in @ffmpeg/core 0.12.10): its
# fftools and its bind.js, without the parts this page never calls. Every source is one exact commit.
set -euo pipefail

VARIANT=$1
OUT=$(mkdir -p "$2" && cd "$2" && pwd)
WORK=${WORK:-/tmp/converter}
DEPS=$WORK/deps
FFMPEG="https://github.com/FFmpeg/FFmpeg 19feb712f5c1821d8a3fa1ad63c5bd2e3b9672eb" # n5.1.10
WRAP="https://github.com/ffmpegwasm/ffmpeg.wasm 71aa99d37c02a7b4c435275ca9ef50e612f6efa1" # v12.15
X264="https://github.com/ffmpegwasm/x264 33cac6b77d5b9259c552156013a817ab23119612" # what @ffmpeg/core 0.12.10 has
ZLIB="https://github.com/madler/zlib 51b7f2abdade71cd9bb0e7a373ef2610ec6f9daf" # v1.3.1

export CFLAGS="-I$DEPS/include -O3 -msimd128"
export CXXFLAGS=$CFLAGS
export LDFLAGS="-L$DEPS/lib $CFLAGS"
export PKG_CONFIG_PATH=$DEPS/lib/pkgconfig
export EM_PKG_CONFIG_PATH=$PKG_CONFIG_PATH

# The source of one commit, and a copy of it for the release: whoever gets the binary can get the source beside it.
get() {
  local name=$1 url=$2 commit=$3
  mkdir -p "$WORK/$name"
  cd "$WORK/$name"
  git init -q
  git fetch -q --depth 1 "$url" "$commit"
  git checkout -q FETCH_HEAD
  git archive --prefix="$name/" HEAD | gzip -9n > "$OUT/source-$name.tar.gz"
}

COMMON=(
  --target-os=none --arch=x86_32 --enable-cross-compile --disable-asm --disable-stripping
  --disable-programs --disable-doc --disable-debug --disable-runtime-cpudetect --disable-autodetect
  --disable-pthreads --disable-w32threads --disable-os2threads --disable-network
  --disable-everything --disable-postproc --enable-protocol=file
  --nm=emnm --ar=emar --ranlib=emranlib --cc=emcc --cxx=em++ --objcc=emcc --dep-cc=emcc
  --extra-cflags="$CFLAGS" --extra-cxxflags="$CXXFLAGS"
)
# What pipeline.ts asks for (audioEncodeArgs), and what ffmpeg puts in by itself around that.
SOUND=(
  --enable-demuxer=matroska --enable-muxer=adts --enable-encoder=aac
  --enable-filter=aresample,atrim,asetpts,apad,aformat,anull
  --enable-decoder=aac,ac3,eac3,dca,truehd,mlp,flac,opus,vorbis,alac,mp1,mp1float,mp2,mp2float,mp3,mp3float
  --enable-decoder='pcm_*,adpcm_ms,adpcm_ima_wav,wmav1,wmav2,wmapro,wmalossless'
  --enable-parser=aac,ac3,dca,flac,mlp,mpegaudio,opus,vorbis
)

get ffmpeg $FFMPEG
get ffmpeg.wasm $WRAP
mkdir -p "$DEPS/include" "$DEPS/lib"
LIBS=(-lavdevice -lavfilter -lavformat -lavcodec -lswresample -lavutil)
if [ "$VARIANT" = sound ]; then
  PARTS=("${SOUND[@]}" --disable-swscale)
else
  get zlib $ZLIB
  emcc $CFLAGS -c adler32.c compress.c crc32.c deflate.c infback.c inffast.c inflate.c inftrees.c trees.c uncompr.c zutil.c
  emar rcs "$DEPS/lib/libz.a" ./*.o
  cp zlib.h zconf.h "$DEPS/include/"

  get x264 $X264
  emconfigure ./configure --prefix="$DEPS" --host=x86-gnu --enable-static --disable-cli --disable-asm --disable-thread --extra-cflags="$CFLAGS"
  emmake make -j"$(nproc)" install-lib-static

  # Every decoder FFmpeg has of its own: who knows what is in an old file. What it makes is only H.264 and plain sound (convert.ts).
  PARTS=(
    --enable-gpl --enable-libx264 --enable-zlib
    --enable-demuxers --enable-decoders --enable-parsers --enable-bsfs
    --enable-muxer=mov --enable-encoder=libx264,pcm_s16le
    --enable-filter=yadif,settb,trim,setpts,scale,setsar,format,null,transpose,rotate,hflip,vflip
    --enable-filter=aresample,atrim,asetpts,aformat,anull
  )
  LIBS+=(-lswscale -lx264 -lz)
fi

cd "$WORK/ffmpeg"
emconfigure ./configure "${COMMON[@]}" "${PARTS[@]}" || { tail -30 ffbuild/config.log; exit 1; }
emmake make -j"$(nproc)"

# The stack: every run leaves a little on it, and with Emscripten's 64 KB @ffmpeg/core breaks after 150 to 250 runs.
# ffprobe is left out: the page never asks for it, and it needs more of the libraries.
cp -r "$WORK/ffmpeg.wasm/src" wrap
TOOLS=(cmdutils ffmpeg ffmpeg_filter ffmpeg_hw ffmpeg_mux ffmpeg_opt opt_common)
SOURCES=("${TOOLS[@]/#/wrap/fftools/}")
SOURCES=("${SOURCES[@]/%/.c}")
emcc -I. -Iwrap/fftools \
  -Llibavcodec -Llibavdevice -Llibavfilter -Llibavformat -Llibavutil -Llibswresample -Llibswscale \
  -Wno-deprecated-declarations $LDFLAGS \
  -sENVIRONMENT=worker -sWASM_BIGINT -sMODULARIZE -sEXPORT_ES6 -sEXPORT_NAME=createFFmpegCore \
  -sINITIAL_MEMORY=32MB -sALLOW_MEMORY_GROWTH -sSTACK_SIZE=5MB \
  -sEXPORTED_FUNCTIONS=_ffmpeg,_abort,_malloc -sEXPORTED_RUNTIME_METHODS="$(node wrap/bind/ffmpeg/export-runtime.js)" \
  -lworkerfs.js --pre-js wrap/bind/ffmpeg/bind.js \
  "${SOURCES[@]}" "${LIBS[@]}" -o "$OUT/$VARIANT.js"
ls -l "$OUT"
