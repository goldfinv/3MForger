@echo off
cd /d "%~dp0"
py start_local.py
if errorlevel 1 python start_local.py
pause
