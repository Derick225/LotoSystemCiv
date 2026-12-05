#!/bin/sh
set -eu

# Provisionne la chaîne Rust/WASM puis installe les dépendances Node sur Vercel
sh scripts/vercel-rust-wasm.sh --toolchain-only

if [ -f package-lock.json ]; then
  npm ci || npm install
else
  npm install
fi
