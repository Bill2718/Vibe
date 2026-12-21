@echo off
setlocal
pushd "%~dp0" || exit /b 10
chcp 65001 >nul
where node >nul 2>&1 || (echo Please install Node.js 24.12+ LTS x64. & set "rc=10" & goto finish)
node scripts\package-windows.mjs %*
set "rc=%errorlevel%"
:finish
popd
if /i "%~1"=="--ci" exit /b %rc%
if /i "%~2"=="--ci" exit /b %rc%
pause
exit /b %rc%
