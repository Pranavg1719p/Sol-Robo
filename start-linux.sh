#!/usr/bin/env bash
set -e
echo "============================================================================"
echo "  SOL AI COMPANION & ROBOT BACKEND — LINUX LAUNCHER"
echo "============================================================================"
if [ ! -d "node_modules" ]; then
  npm install
fi
npx tsx server.ts
