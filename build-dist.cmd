@echo off
setlocal
pushd "%~dp0" || exit /b 1
chcp 65001 >nul
where node >nul 2>&1 || (echo Please install Node.js 24 LTS. & pause & exit /b 1)
node scripts\package-windows.mjs
set "rc=%errorlevel%"
if /i "%~1"=="--ci" exit /b %rc%
if "%rc%"=="0" start "" explorer.exe "%CD%\output\releases"
popd
pause
exit /b %rc%
