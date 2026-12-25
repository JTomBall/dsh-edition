@echo off
chcp 65001 >nul
setlocal
set "BRIDGE_DIR=%~dp0"
set "ELECTRON_BIN=%LOCALAPPDATA%\Programs\FishPet\runtime\electron.exe"

if exist "%ELECTRON_BIN%" (
  set "ELECTRON_RUN_AS_NODE=1"
  echo [dsh-qq-bridge] Using FishPet bundled Node runtime...
  "%ELECTRON_BIN%" "%BRIDGE_DIR%bridge.js"
) else (
  echo [dsh-qq-bridge] Using system node...
  node "%BRIDGE_DIR%bridge.js"
)
pause
