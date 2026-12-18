@echo off
cd /d "%~dp0"
title HEALER Social Studio - Local Preview (Port 3080)
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":3080" ^| findstr "LISTENING"') do (
  tasklist /FI "PID eq %%p" /NH 2>nul | findstr /I "node.exe" >nul && taskkill /PID %%p /F >nul 2>&1
)
start "" http://127.0.0.1:3080
node server.js
pause
