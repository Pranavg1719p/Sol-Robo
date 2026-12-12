@echo off
setlocal enabledelayedexpansion
title SOL ESP32 & ESP32-CAM 1-Click Firmware Flasher
color 0F

echo ============================================================================
echo   SOL ROBOT — WINDOWS 1-CLICK ESP32 COMPILER (.bin) & FLASHER
echo ============================================================================
echo.

set "WORK_DIR=%~dp0"
set "CLI_DIR=%LOCALAPPDATA%\sol-arduino-cli"
set "CLI_EXE=%CLI_DIR%\arduino-cli.exe"

if not exist "%CLI_DIR%" mkdir "%CLI_DIR%"

if not exist "%CLI_EXE%" (
    echo [1/4] Downloading official Arduino CLI for Windows...
    powershell -Command "Invoke-WebRequest -Uri 'https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_Windows_64bit.zip' -OutFile '%CLI_DIR%\cli.zip'"
    powershell -Command "Expand-Archive -Path '%CLI_DIR%\cli.zip' -DestinationPath '%CLI_DIR%' -Force"
    del "%CLI_DIR%\cli.zip"
)

echo [2/4] Preparing ESP32 board core (zero extra libraries required!)...
netsh advfirewall firewall add rule name="SOL Robot Port 3000" dir=in action=allow protocol=TCP localport=3000 >nul 2>&1
"%CLI_EXE%" config init --overwrite >nul 2>&1
"%CLI_EXE%" config set board_manager.additional_urls https://espressif.github.io/arduino-esp32/package_esp32_index.json
"%CLI_EXE%" core update-index
"%CLI_EXE%" core install esp32:esp32

echo.
echo [3/4] Scanning connected USB COM ports...
"%CLI_EXE%" board list
echo.
set /p COM_PORT="Enter COM Port (example: COM3 or COM5): "

echo.
echo Which board are you flashing right now?
echo   [1] ESP32-CAM (with ESP32-CAM-MB USB board) - sol_esp32_cam.ino
echo   [2] ESP32 DevKit Motor Controller (L298N)   - sol_robot_esp32.ino
echo.
set /p BOARD_CHOICE="Enter 1 or 2: "

if "%BOARD_CHOICE%"=="1" (
    set "SKETCH_DIR=%WORK_DIR%sol_esp32_cam"
    set "SKETCH_FILE=%WORK_DIR%sol_esp32_cam.ino"
    set "FQBN=esp32:esp32:esp32cam:PartitionScheme=huge_app"
    set "BIN_OUT=%WORK_DIR%flash_bin_cam"
    echo.
    echo TIP: If upload sticks at "Connecting...", hold IO0 on ESP32-CAM-MB, tap RST, then release IO0!
) else (
    set "SKETCH_DIR=%WORK_DIR%sol_robot_esp32"
    set "SKETCH_FILE=%WORK_DIR%sol_robot_esp32.ino"
    set "FQBN=esp32:esp32:esp32"
    set "BIN_OUT=%WORK_DIR%flash_bin_motor"
)

if exist "%WORK_DIR%hardware\sol_esp32_cam\sol_esp32_cam.ino" if "%BOARD_CHOICE%"=="1" if not exist "%SKETCH_FILE%" (
    set "SKETCH_DIR=%WORK_DIR%hardware\sol_esp32_cam"
)
if exist "%WORK_DIR%hardware\sol_robot_esp32\sol_robot_esp32.ino" if "%BOARD_CHOICE%"=="2" if not exist "%SKETCH_FILE%" (
    set "SKETCH_DIR=%WORK_DIR%hardware\sol_robot_esp32"
)

if not exist "%SKETCH_DIR%" mkdir "%SKETCH_DIR%"
if exist "%SKETCH_FILE%" copy /Y "%SKETCH_FILE%" "%SKETCH_DIR%\" >nul
if not exist "%BIN_OUT%" mkdir "%BIN_OUT%"

echo.
echo [4/4] Compiling firmware binary (.bin) and flashing %COM_PORT%...
"%CLI_EXE%" compile --fqbn %FQBN% --output-dir "%BIN_OUT%" "%SKETCH_DIR%"
if errorlevel 1 (
    echo.
    echo ERROR: Compilation failed! Check errors above.
    pause
    exit /b 1
)

echo.
echo Compiled .bin saved inside: %BIN_OUT%
echo Uploading to %COM_PORT%...
"%CLI_EXE%" upload -p %COM_PORT% --fqbn %FQBN% --input-dir "%BIN_OUT%"
if errorlevel 1 (
    echo.
    echo ERROR: Upload failed! Make sure Serial Monitor is closed and check COM port.
    echo If using ESP32-CAM-MB: hold IO0 button, tap RST, and run again!
    pause
    exit /b 1
)

echo.
echo ============================================================================
echo   SUCCESS! Firmware flashed to %COM_PORT%!
echo   Unplug & plug back USB (or press RST) and check SOL Server Console.
echo ============================================================================
pause
