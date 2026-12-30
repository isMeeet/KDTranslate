#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 KD Jayakody
# Build web/ensi.wasm. Needs `blood`, and a `wasm-ld`: set BLOOD_WASM_LD, or
# have LLVM's lld or a Rust toolchain installed.
set -eu
cd "$(dirname "$0")/engine"
PATH="$HOME/.blood/bin:$PATH"
if [ -z "${BLOOD_WASM_LD:-}" ]; then
  BLOOD_WASM_LD=$(command -v wasm-ld || true)
  [ -n "$BLOOD_WASM_LD" ] || BLOOD_WASM_LD=$(ls "$HOME"/.rustup/toolchains/*/lib/rustlib/*/bin/gcc-ld/wasm-ld 2>/dev/null | head -n 1)
fi
export BLOOD_WASM_LD
blood build ensi --target wasm32-unknown-unknown --emit cdylib --opt s --lto full -o ../web/ensi.wasm
ls -l ../web/ensi.wasm
