@echo off
title SOL AI Companion & Robot Backend
echo ============================================================================
echo   SOL AI COMPANION ^& ROBOT BACKEND — WINDOWS LAUNCHER
echo ============================================================================
if not exist node_modules call npm install
call npx tsx server.ts
pause
