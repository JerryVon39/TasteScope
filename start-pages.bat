@echo off
chcp 65001 >nul
cd /d "%~dp0"
py -3 tools\build_pages.py --preview --open --port 0
if errorlevel 1 pause
