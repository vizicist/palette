@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0doit.ps1" %*
exit /b %ERRORLEVEL%
