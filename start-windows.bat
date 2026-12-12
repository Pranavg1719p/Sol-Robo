@echo off
setlocal enabledelayedexpansion
title SOL Robot Backend Server (Windows)
color 0F

cd /d "%~dp0"

echo ============================================================================
echo   SOL AI COMPANION & ROBOT BACKEND — WINDOWS LAUNCHER
echo ============================================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js is not installed. Download Node.js LTS from https://nodejs.org/
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo [1/4] Installing Node.js dependencies...
    call npm install
    if errorlevel 1 (
        echo [ERROR] npm install failed.
        pause
        exit /b 1
    )
)

if not exist ".env" (
    echo [2/4] Creating starter .env file...
    > ".env" (
        echo GEMINI_API_KEY=
        echo PORT=3000
    )
    echo [WARN] Created .env. Please add your GEMINI_API_KEY inside .env for AI Voice & Vision!
)

echo [3/4] Allowing SOL ports (3000, 3443, mDNS 5353) in Windows Firewall...
netsh advfirewall firewall add rule name="SOL Robot Backend HTTP" dir=in action=allow protocol=TCP localport=3000 >nul 2>&1
netsh advfirewall firewall add rule name="SOL Robot Backend HTTPS" dir=in action=allow protocol=TCP localport=3443 >nul 2>&1
netsh advfirewall firewall add rule name="SOL Robot mDNS Discovery" dir=in action=allow protocol=UDP localport=5353 >nul 2>&1

for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /R /C:"IPv4 Address"') do (
    set "RAW_IP=%%a"
    set "LAN_IP=!RAW_IP: =!"
    goto :got_ip
)
:got_ip
if not defined LAN_IP set "LAN_IP=127.0.0.1"

echo.
echo [4/4] Starting SOL Backend + mDNS (sol-robot.local)...
echo   - Local Backend : http://localhost:3000
echo   - Wi-Fi LAN     : http://%LAN_IP%:3000  (or http://sol-robot.local:3000)
echo   - Vercel UI Tip : If using https://your-app.vercel.app, run Cloudflare Tunnel:
echo       cloudflared tunnel --url http://localhost:3000
echo.

where cloudflared >nul 2>&1
if not errorlevel 1 (
    echo [INFO] cloudflared detected! Opening HTTPS tunnel window for Vercel UI...
    start "SOL HTTPS Tunnel (Paste trycloudflare URL into Vercel SOL UI)" cmd /k "cloudflared tunnel --url http://127.0.0.1:3000"
)

call npx tsx server.ts
pause
