@echo off
cd /d "%~dp0\.."
py -3.14 -m ruff check .
if errorlevel 1 exit /b 1
py -3.14 -m ruff format --check .
