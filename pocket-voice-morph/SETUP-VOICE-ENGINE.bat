@echo off
setlocal
cd /d "%~dp0"
echo ==========================================
echo   Pocket Voice Morph - Pocket TTS Setup
echo ==========================================
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 or newer is required: https://nodejs.org/
  pause
  exit /b 1
)
where npm >nul 2>nul
if errorlevel 1 goto failed

set "ROOT=%LOCALAPPDATA%\PocketVoiceMorph"
set "MODEL=%ROOT%\sherpa-onnx-pocket-tts-int8-2026-01-26"
set "ARCHIVE=%TEMP%\pocket-tts-model.tar.bz2"
if not exist "%MODEL%\lm_flow.int8.onnx" (
  if not exist "%ROOT%" mkdir "%ROOT%"
  echo Downloading Pocket TTS voice-cloning model...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/sherpa-onnx-pocket-tts-int8-2026-01-26.tar.bz2' -OutFile '%ARCHIVE%'"
  if errorlevel 1 goto failed
  echo Extracting model files...
  tar -xjf "%ARCHIVE%" -C "%ROOT%"
  if errorlevel 1 goto failed
  del "%ARCHIVE%" >nul 2>nul
)
echo Installing Electron and the native Pocket TTS engine...
call npm install
if errorlevel 1 goto failed
echo.
echo Pocket TTS is ready. No Python installation is used.
pause
exit /b 0

:failed
echo.
echo Setup failed. Check the error above and try again.
pause
exit /b 1