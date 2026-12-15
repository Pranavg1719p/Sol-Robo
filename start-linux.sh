#!/usr/bin/env bash
set -e
echo "============================================================================"
echo "  SOL AI COMPANION & ROBOT BACKEND — LINUX LAUNCHER"
echo "============================================================================"

if [ ! -d "node_modules" ]; then
  npm install
fi

mkdir -p .bin
export PATH="$PWD/.bin:$HOME/.local/bin:$PATH"

if ! command -v cloudflared >/dev/null 2>&1; then
  ARCH="$(uname -m)"
  if [ "$ARCH" = "aarch64" ] || [ "$ARCH" = "arm64" ]; then
    CF_URL="https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64"
  else
    CF_URL="https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64"
  fi
  echo "[SOL] Downloading cloudflared for Any-Network HTTPS link..."
  if curl -fsSL "$CF_URL" -o .bin/cloudflared; then
    chmod +x .bin/cloudflared
    echo "[SOL] cloudflared ready!"
  else
    echo "[INFO] Could not auto-download cloudflared; starting with LAN HTTPS (:3443)."
  fi
fi

export SOL_PUBLIC_TUNNEL=true
npx tsx server.ts
