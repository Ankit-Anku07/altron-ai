@echo off
rem Zoro: one-time setup on Windows. Double-click this file (no PowerShell policy change needed).
setlocal
cd /d "%~dp0"
set "PY="
for %%v in (3.12 3.11 3.10 3.9) do (
  if not defined PY (
    py -%%v --version >nul 2>&1 && set "PY=py -%%v"
  )
)
if not defined PY (
  python --version >nul 2>&1 && set "PY=python"
)
if not defined PY (
  echo Python was not found. Install Python 3.12 from https://www.python.org/downloads/
  echo and tick "Add python.exe to PATH", then run this file again.
  pause
  exit /b 1
)
echo Using %PY%
if not exist ".venv\Scripts\python.exe" (
  %PY% -m venv .venv || goto :fail
)
".venv\Scripts\python.exe" -m pip install --upgrade pip
".venv\Scripts\python.exe" -m pip install -r requirements.txt || goto :fail
cd backend
"..\.venv\Scripts\python.exe" -m altron.kokoro || goto :fail
echo.
echo Setup done. Now double-click start-windows.bat to start Zoro.
pause
exit /b 0
:fail
echo.
echo Setup stopped because of the error above. Send that error text to get help.
pause
exit /b 1
