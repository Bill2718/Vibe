@echo off
call "%~dp0build.cmd" dist %*
exit /b %errorlevel%
