@echo off
setlocal DisableDelayedExpansion
set "SCRIPT=install-desktop.mjs"
if /I "%~1"=="--check" (
  set "SCRIPT=check-desktop-package.mjs"
  for /f "delims=" %%N in ('where.exe $PATH:node.exe 2^>nul') do (
    "%%N" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)"
    if not errorlevel 1 (
      set "RUNTIME=%%N"
      goto run
    )
  )
  echo Node.js 24 or newer is required on PATH.
  pause
  exit /b 1
)
if /I "%~1"=="--set-server" set "SCRIPT=set-server.mjs"
for %%D in ("%VIBE_DSH_DIR%" "%LOCALAPPDATA%\Programs\DeepSeek Harness" "%LOCALAPPDATA%\Programs\deepseek-harness" "%ProgramFiles%\DeepSeek Harness" "%ProgramFiles%\deepseek-harness") do (
  if not "%%~D"=="" for %%N in ("%%~D\resources\runtime\primary-runtime\dependencies\node\node.exe" "%%~D\resources\runtime\primary-runtime\dependencies\node\bin\node.exe") do (
    if exist "%%~N" (
      set "RUNTIME=%%~N"
      goto run
    )
  )
)
echo Cannot find bundled Node.js. Set VIBE_DSH_DIR to the DeepSeek Harness installation folder.
pause
exit /b 1
:run
"%RUNTIME%" "%~dp0%SCRIPT%"
if errorlevel 1 (
  pause
  exit /b 1
)
exit /b 0
