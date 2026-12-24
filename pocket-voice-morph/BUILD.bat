@echo off
setlocal
cd /d "%~dp0"
echo ==========================================
echo       BUILD POCKET VOICE MORPH
echo ==========================================
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 or newer is required: https://nodejs.org/
  pause
  exit /b 1
)
where npm >nul 2>nul
if errorlevel 1 goto failed
call npm install
if errorlevel 1 goto failed
call npm run dist
if errorlevel 1 goto failed
echo.
echo BUILD COMPLETE!
echo Installer is in: %CD%\release
echo Run SETUP-VOICE-ENGINE.bat once to install Pocket TTS and offline dictation.
pause
exit /b 0
:failed
echo.
echo Build failed. Check the messages above.
pause
exit /b 1
