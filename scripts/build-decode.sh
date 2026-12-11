#!/usr/bin/env bash
# The audio decoder of the Node scripts (native/decode): `npm run render -- --fetch-samples`
# decodes MP3 and Ogg Vorbis with it. The browser decodes those itself and never loads it.
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/cargo.sh build --profile wasm -p walzer-decode --lib --target wasm32-unknown-unknown -j 2
cp target/wasm32-unknown-unknown/wasm/walzer_decode.wasm scripts/decode.wasm
