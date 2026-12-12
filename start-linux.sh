#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "============================================================================"
echo "  SOL AI COMPANION & ROBOT BACKEND — LINUX LAUNCHER"
echo "============================================================================"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js is not installed. Install Node.js 20+ (e.g. curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt-get install -y nodejs)"
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "[1/4] Installing Node.js dependencies..."
  npm install
fi

if [ ! -f ".env" ]; then
  echo "[2/4] Creating starter .env file..."
  printf "GEMINI_API_KEY=\nPORT=3000\n" > .env
  echo "[WARN] Created .env — add your GEMINI_API_KEY inside .env for AI Voice & Vision!"
fi

LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
if [ -z "${LAN_IP}" ]; then
  LAN_IP="127.0.0.1"
fi

echo "[3/4] Network Summary:"
echo "  - Local Backend : http://localhost:3000"
echo "  - Wi-Fi LAN     : http://${LAN_IP}:3000  (ESP32 auto-discovers sol-robot.local:3000)"

if command -v ufw >/dev/null 2>&1; then
  if sudo -n ufw status 2>/dev/null | grep -q "Status: active"; then
    echo "  - Tip (ufw)     : Ensure ports are open -> sudo ufw allow 3000/tcp && sudo ufw allow 3443/tcp && sudo ufw allow 5353/udp"
  fi
fi

TUNNEL_PID=""
TUNNEL_LOG="/tmp/sol-cloudflared.log"

cleanup() {
  if [ -n "${TUNNEL_PID}" ] && kill -0 "${TUNNEL_PID}" 2>/dev/null; then
    kill "${TUNNEL_PID}" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

if command -v cloudflared >/dev/null 2>&1; then
  echo "[4/4] Starting HTTPS Cloudflare Tunnel for your Vercel UI..."
  rm -f "${TUNNEL_LOG}"
  cloudflared tunnel --no-autoupdate --url http://127.0.0.1:3000 > "${TUNNEL_LOG}" 2>&1 &
  TUNNEL_PID=$!
  (
    for _ in $(seq 1 25); do
      sleep 1
      URL="$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "${TUNNEL_LOG}" 2>/dev/null | head -n 1 || true)"
      if [ -n "${URL}" ]; then
        echo ""
        echo "============================================================================"
        echo "  HTTPS BACKEND URL FOR VERCEL UI:"
        echo "  ${URL}"
        echo "  (Open your Vercel SOL app -> click 'Connect Laptop' -> paste this URL)"
        echo "============================================================================"
        echo ""
        break
      fi
    done
  ) &
else
  echo "[INFO] cloudflared not found. For Vercel HTTPS UI, install cloudflared or connect on LAN HTTPS (:3443)."
fi

exec npx tsx server.ts
