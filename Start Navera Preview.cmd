@echo off
cd /d "%~dp0" || exit /b 1
set "NODE_OPTIONS="
node preview.mjs %*
if errorlevel 1 pause
