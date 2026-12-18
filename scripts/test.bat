@echo off
chcp 65001 >nul
cd /d "%~dp0\.."
set "PY=py -3.14"
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"
if not exist ".local\tests" mkdir ".local\tests"
set "TEMP=%CD%\.local\tests"
set "TMP=%TEMP%"
%PY% -m pytest -W error %*
if errorlevel 1 exit /b 1
node --test tests/stats.test.mjs tests/pages.test.mjs tests/worker.test.mjs
