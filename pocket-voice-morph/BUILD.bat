@echo off
setlocal EnableExtensions
cd /d "%~dp0" || goto :failed

echo ==========================================
echo       BUILD POCKET VOICE MORPH
echo ==========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Install Node.js 22 or newer from https://nodejs.org/
  goto :failed
)
where npm >nul 2>nul
if errorlevel 1 (
  echo ERROR: npm was not found. Reinstall Node.js with npm included.
  goto :failed
)

echo Running Pocket TTS setup...
call "%~dp0SETUP-VOICE-ENGINE.bat" -nopause
if errorlevel 1 goto :failed

echo.
echo Building the Windows installer...
call npm run dist
if errorlevel 1 (
  echo ERROR: Electron Builder failed. Review the error above.
  goto :failed
)

if not exist "release\Pocket-Voice-Morph-Setup-1.1.0.exe" (
  echo ERROR: Build finished but the expected installer was not found.
  echo Check the release folder for the generated output.
  goto :failed
)

echo.
echo ==========================================
echo BUILD COMPLETE!
echo Installer: %CD%\release\Pocket-Voice-Morph-Setup-1.1.0.exe
echo Python is not required.
echo ==========================================
pause
exit /b 0

:failed
echo.
echo BUILD FAILED. The error above should identify the failed step.
pause
exit /b 1