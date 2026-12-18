@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "PY=py -3.14"
py -3.14 -V >nul 2>&1 || set "PY=py -3"
%PY% -c "import sys; assert sys.version_info >= (3,11)" >nul 2>&1
if errorlevel 1 (
    echo 请安装 Python 3.11 或更高版本及 py 启动器。
    pause
    exit /b 1
)
%PY% -c "import flask, requests, certifi, dotenv, socks" >nul 2>&1
if errorlevel 1 (
    %PY% -m pip install -r requirements.txt
    if errorlevel 1 (
        pause
        exit /b 1
    )
)
if /I "%~1"=="--check" goto check
%PY% -m datiaocha --open
if errorlevel 1 pause
exit /b
:check
%PY% -m datiaocha --check
exit /b %errorlevel%
