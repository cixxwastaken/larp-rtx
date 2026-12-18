@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0bin\update.ps1" %*
pause
