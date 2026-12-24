@echo off
setlocal EnableExtensions
cd /d "%~dp0" || goto :failed

echo ==========================================
echo   POCKET VOICE MORPH - ENGINE SETUP
echo ==========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js 22 or newer is required.
  echo Install the Windows x64 LTS version from https://nodejs.org/
  goto :failed
)
where npm >nul 2>nul
if errorlevel 1 (
  echo ERROR: npm was not found. Reinstall Node.js with npm included.
  goto :failed
)
where curl.exe >nul 2>nul
if errorlevel 1 (
  echo ERROR: curl.exe is missing. Install Windows updates or use Windows 10/11.
  goto :failed
)
where tar.exe >nul 2>nul
if errorlevel 1 (
  echo ERROR: tar.exe is missing. Windows tar is required to unpack the model.
  goto :failed
)

for /f %%V in ('node -p "process.versions.node.split('.')[0]"') do set "NODE_MAJOR=%%V"
if not defined NODE_MAJOR (
  echo ERROR: Could not read the Node.js version.
  goto :failed
)
if %NODE_MAJOR% LSS 22 (
  echo ERROR: Node.js 22 or newer is required. Found:
  node --version
  goto :failed
)
for /f %%A in ('node -p "process.arch"') do set "NODE_ARCH=%%A"
if /i not "%NODE_ARCH%"=="x64" (
  echo ERROR: This installer currently supports Windows x64 only.
  echo Detected Node architecture: %NODE_ARCH%
  goto :failed
)

set "ROOT=%LOCALAPPDATA%\PocketVoiceMorph"
set "MODEL=%ROOT%\sherpa-onnx-pocket-tts-int8-2026-01-26"
set "ARCHIVE=%TEMP%\sherpa-onnx-pocket-tts-int8-2026-01-26.tar.bz2"
set "MODEL_URL=https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/sherpa-onnx-pocket-tts-int8-2026-01-26.tar.bz2"

if not exist "%ROOT%" mkdir "%ROOT%"
if errorlevel 1 (
  echo ERROR: Could not create model folder: %ROOT%
  goto :failed
)

if not exist "%MODEL%\lm_flow.int8.onnx" (
  echo Downloading Pocket TTS model. This is a large download...
  curl.exe -fL --retry 3 --retry-delay 2 --connect-timeout 30 "%MODEL_URL%" -o "%ARCHIVE%"
  if errorlevel 1 (
    echo ERROR: Model download failed. Check your internet connection and try again.
    goto :failed
  )
  if not exist "%ARCHIVE%" (
    echo ERROR: The model archive was not created.
    goto :failed
  )

  echo Extracting Pocket TTS model...
  tar.exe -xjf "%ARCHIVE%" -C "%ROOT%"
  if errorlevel 1 (
    echo ERROR: Could not extract the model archive.
    del "%ARCHIVE%" >nul 2>nul
    goto :failed
  )
  del "%ARCHIVE%" >nul 2>nul
)

for %%F in (lm_flow.int8.onnx lm_main.int8.onnx encoder.onnx decoder.int8.onnx text_conditioner.onnx vocab.json token_scores.json) do (
  if not exist "%MODEL%\%%F" (
    echo ERROR: Model file is missing: %%F
    echo Delete "%MODEL%" and run setup again.
    goto :failed
  )
)

echo Pocket TTS model files verified.
echo.
echo Installing app dependencies from package.json...
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo ERROR: npm install failed. Review the npm error above.
  goto :failed
)

if not exist "node_modules\sherpa-onnx-node" (
  echo ERROR: sherpa-onnx-node did not install.
  goto :failed
)

echo.
echo SETUP COMPLETE - Pocket TTS is ready.
echo No Python or local C++ compiler is required.
if /i not "%~1"=="-nopause" pause
exit /b 0

:failed
echo.
echo SETUP FAILED. Fix the error shown above, then run this file again.
if /i not "%~1"=="-nopause" pause
exit /b 1