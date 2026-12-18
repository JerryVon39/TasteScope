@echo off
cd /d "%~dp0\.."
call scripts\test.bat -m e2e %*
