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
echo Installing Pocket TTS and offline microphone dictation...
call "%~dp0SETUP-VOICE-ENGINE.bat"
if errorlevel 1 goto failed
echo.
echo Building the Electron Windows installer...
call npm install
if errorlevel 1 goto failed
call npm run dist
if errorlevel 1 goto failed
echo.
echo BUILD COMPLETE!
echo Installer is in: %CD%\release
echo Pocket TTS and offline dictation were installed by this build.
pause
exit /b 0
:failed
echo.
echo Build failed. Check the messages above.
pause
exit /b 1
