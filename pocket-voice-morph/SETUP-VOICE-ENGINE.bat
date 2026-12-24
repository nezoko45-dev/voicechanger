@echo off
setlocal
cd /d "%~dp0"
echo ==========================================
echo   Pocket Voice Morph - Voice Engine Setup
echo ==========================================
where python >nul 2>nul
if errorlevel 1 (
  echo Python 3.10-3.14 is required. Install it from https://www.python.org/downloads/
  pause
  exit /b 1
)
if not exist "%LOCALAPPDATA%\PocketVoiceMorph\python" (
  python -m venv "%LOCALAPPDATA%\PocketVoiceMorph\python"
  if errorlevel 1 goto failed
)
set "PY=%LOCALAPPDATA%\PocketVoiceMorph\python\Scripts\python.exe"
"%PY%" -m pip install --upgrade pip
if errorlevel 1 goto failed
"%PY%" -m pip install -r requirements.txt
if errorlevel 1 goto failed
if not exist "%LOCALAPPDATA%\PocketVoiceMorph\vosk-model-small-en-us-0.15" (
  echo Downloading offline English speech recognition model...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest 'https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip' -OutFile '%TEMP%\vosk-model.zip'; Expand-Archive -Force '%TEMP%\vosk-model.zip' '%LOCALAPPDATA%\PocketVoiceMorph'; Remove-Item '%TEMP%\vosk-model.zip'"
  if errorlevel 1 goto failed
)
echo.
echo Voice engine installed. You can now launch Pocket Voice Morph.
pause
exit /b 0
:failed
echo.
echo Setup failed. Check the error above and try again.
pause
exit /b 1
