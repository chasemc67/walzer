#!/usr/bin/env bash
# The engine for browsers: Cargo's `wasm` profile (Cargo.toml) is the release build without
# symbol names and with whole-program LTO. Size settings were measured and rejected:
# opt-level "s"/"z" render 30–45% slower for 10–15% less download, and wasm-opt -Oz makes
# the file smaller but its gzip larger.
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/cargo.sh build --profile wasm -p walzer --lib --target wasm32-unknown-unknown -j 2
mkdir -p public/engine
cp target/wasm32-unknown-unknown/wasm/walzer.wasm public/engine/music-engine.wasm
