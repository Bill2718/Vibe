@echo off
setlocal DisableDelayedExpansion
set "FOUND="
for /f "delims=" %%N in ('where.exe $PATH:node.exe 2^>nul') do (
  set "FOUND=1"
  echo Checking Node.js from PATH ...
  "%%N" "%~dp0graph-node-check.cjs"
  if errorlevel 1 echo START_OR_EXECUTION_FAILED
)
if not defined FOUND echo NO_NODE_IN_PATH
pause
