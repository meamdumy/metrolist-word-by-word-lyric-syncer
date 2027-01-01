#!/bin/sh
# Builds QuickJS (MIT, bellard.org/quickjs), the small JavaScript engine yt-dlp uses when YouTube asks for one.
# Usage: quickjs.sh arm64-v8a [x86_64]      needs ANDROID_NDK_HOME (or ANDROID_NDK_LATEST_HOME) and gcc
set -eu
V=2026-06-04
here=$(cd "$(dirname "$0")" && pwd)
NDK=${ANDROID_NDK_LATEST_HOME:-$ANDROID_NDK_HOME}
CC="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/clang"
tmp=$(mktemp -d)
curl -fsSL "https://bellard.org/quickjs/quickjs-$V.tar.xz" -o "$tmp/q.tar.xz"
echo "$(cat "$here/quickjs.sha256")  $tmp/q.tar.xz" | sha256sum -c -
tar -xJf "$tmp/q.tar.xz" -C "$tmp"
cd "$tmp/quickjs-$V"
make -s qjsc >/dev/null
./qjsc -s -c -o repl.c -m repl.js 2>/dev/null || ./qjsc -c -o repl.c -m repl.js
for abi in "$@"; do
  case $abi in arm64-v8a) t=aarch64 ;; x86_64) t=x86_64 ;; *) echo "unknown $abi"; exit 1 ;; esac
  out="$here/app/src/main/jniLibs/$abi"; mkdir -p "$out"
  "$CC" --target=$t-linux-android26 -O2 -fwrapv -D_GNU_SOURCE -DCONFIG_VERSION="\"$V\"" -fPIE -pie -s -Wl,-z,max-page-size=16384 \
    -o "$out/libqjs.so" qjs.c repl.c quickjs-libc.c quickjs.c dtoa.c libregexp.c libunicode.c cutils.c -lm -ldl
  ls -l "$out/libqjs.so"
done
