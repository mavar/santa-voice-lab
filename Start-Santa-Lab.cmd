@echo off
cd /d "%~dp0"
set "SANTA_LAB_PY=%LOCALAPPDATA%\SantaVoiceLab\runtime\Scripts\python.exe"
if not exist "%SANTA_LAB_PY%" (
  where py.exe >nul 2>nul
  if errorlevel 1 (
    python -m venv "%LOCALAPPDATA%\SantaVoiceLab\runtime"
  ) else (
    py -3 -m venv "%LOCALAPPDATA%\SantaVoiceLab\runtime"
  )
)
if not exist "%SANTA_LAB_PY%" goto failed
"%SANTA_LAB_PY%" -c "import fastapi,uvicorn" 2>nul
if errorlevel 1 "%SANTA_LAB_PY%" -m pip install --disable-pip-version-check -r requirements.txt
if errorlevel 1 goto failed
"%SANTA_LAB_PY%" app.py %*
if errorlevel 1 goto failed
exit /b
:failed
echo Santa Voice Lab could not start.
pause
exit /b 1
