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

call "%~dp0SETUP-VOICE-ENGINE.bat"
if errorlevel 1 goto failed

echo.
echo Building the Electron Windows installer...
call npm run dist
if errorlevel 1 goto failed
echo.
echo BUILD COMPLETE!
echo Installer is in: %CD%\release
echo This build uses native Pocket TTS. Python is not required.
pause
exit /b 0

:failed
echo.
echo Build failed. Check the messages above.
pause
exit /b 1