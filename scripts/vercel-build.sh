#!/bin/sh
set -eu

# Garantit la toolchain Rust/wasm-pack même en cas de cache Node, recompile .wasm,
# exécute la vérification ABI stricte (`npm run verify:wasm -- --strict`) et build l'app.
sh scripts/vercel-rust-wasm.sh --build-all
