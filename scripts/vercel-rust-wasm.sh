#!/bin/sh
set -eu

# Script autonome de provisionnement Rust/Cargo/wasm-pack, compilation WASM
# (`npm run build:wasm`) et vérification ABI stricte (`npm run verify:wasm -- --strict`)
# pour les déploiements Vercel.
#
# Modes :
#   --toolchain-only : installe uniquement rustup/cargo, wasm32-unknown-unknown et wasm-pack
#   --wasm-only      : vérifie la toolchain, compile le binaire .wasm et vérifie l'ABI en mode --strict
#   --build-all      : toolchain + build:wasm + verify:wasm --strict + build applicatif Vite/Node (défaut)

MODE="${1:---build-all}"

load_rust_env() {
  if [ -d /rust/bin ]; then
    export RUSTUP_HOME="${RUSTUP_HOME:-/rust}"
    if [ -w /rust ]; then
      export CARGO_HOME="${CARGO_HOME:-/rust}"
    fi
  fi

  if [ -f /rust/env ]; then
    # shellcheck source=/dev/null
    . /rust/env
  elif [ -f /root/.cargo/env ]; then
    # shellcheck source=/dev/null
    . /root/.cargo/env
  elif [ -f "$HOME/.cargo/env" ]; then
    # shellcheck source=/dev/null
    . "$HOME/.cargo/env"
  fi

  export PATH="/rust/bin:${CARGO_HOME:-/root/.cargo}/bin:/root/.cargo/bin:$HOME/.cargo/bin:/usr/local/bin:$PATH"
}

ensure_rust_toolchain() {
  load_rust_env

  if ! command -v cargo >/dev/null 2>&1 || ! command -v rustc >/dev/null 2>&1; then
    echo "[VERCEL WASM] Installation de Rust/Cargo via rustup..."
    RUSTUP_INIT_SKIP_PATH_CHECK=yes curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
    load_rust_env
  fi

  if ! command -v cargo >/dev/null 2>&1; then
    echo "[VERCEL WASM] ERREUR: cargo introuvable après installation (PATH=$PATH)" >&2
    exit 1
  fi

  if command -v rustup >/dev/null 2>&1; then
    rustup target add wasm32-unknown-unknown || true
  fi

  if ! command -v wasm-pack >/dev/null 2>&1; then
    echo "[VERCEL WASM] Installation de wasm-pack..."
    curl https://rustwasm.github.io/wasm-pack/installer/init.sh -sSf | sh
    load_rust_env
  fi

  if ! command -v wasm-pack >/dev/null 2>&1; then
    echo "[VERCEL WASM] ERREUR: wasm-pack introuvable après installation (PATH=$PATH)" >&2
    exit 1
  fi

  echo "[VERCEL WASM] Toolchain prête : $(rustc --version) | $(cargo --version) | $(wasm-pack --version)"
}

build_and_verify_wasm() {
  ensure_rust_toolchain

  echo "[VERCEL WASM] Compilation du binaire Rust/WASM (npm run build:wasm)..."
  npm run build:wasm

  echo "[VERCEL WASM] Vérification ABI stricte (npm run verify:wasm -- --strict)..."
  npm run verify:wasm -- --strict

  if [ ! -s public/loto_engine_bg.wasm ]; then
    echo "[VERCEL WASM] ERREUR: public/loto_engine_bg.wasm absent ou vide après build:wasm" >&2
    exit 1
  fi

  if [ ! -s crates/loto-engine/pkg/loto_engine_bg.wasm ]; then
    echo "[VERCEL WASM] ERREUR: crates/loto-engine/pkg/loto_engine_bg.wasm absent ou vide après build:wasm" >&2
    exit 1
  fi

  echo "[VERCEL WASM] Binaire WASM compilé et validé avec succès."
}

case "$MODE" in
  --toolchain-only)
    ensure_rust_toolchain
    ;;
  --wasm-only)
    build_and_verify_wasm
    ;;
  --build-all)
    build_and_verify_wasm
    echo "[VERCEL WASM] Build complet de l'application (npm run build)..."
    npm run build
    ;;
  *)
    echo "[VERCEL WASM] Argument inconnu : $MODE (attendu: --toolchain-only | --wasm-only | --build-all)" >&2
    exit 1
    ;;
esac
