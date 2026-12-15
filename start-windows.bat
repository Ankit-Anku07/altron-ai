@echo off
rem Zoro: start it on Windows. Double-click this file.
setlocal
set PYTHONUTF8=1
cd /d "%~dp0backend"
if not exist "..\.venv\Scripts\python.exe" (
  echo First double-click setup-windows.bat once.
  pause
  exit /b 1
)
"..\.venv\Scripts\python.exe" run.py
pause
