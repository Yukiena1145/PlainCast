@echo off
setlocal
cd /d "%~dp0"
title PlainCast - do not close this window
set "NODE=%~dp0node.exe"
if not exist "%NODE%" set "NODE=node"
:loop
"%NODE%" launch.js
if errorlevel 3 (
  echo.
  echo PlainCast is ALREADY RUNNING in another window.
  pause
  goto :eof
)
echo.
echo [!] Stopped. Restarting in 3 seconds... (close this window to quit)
timeout /t 3 >nul
goto loop
