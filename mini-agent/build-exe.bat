@echo off
cd /d "%~dp0"
call .venv\Scripts\activate.bat
pyinstaller --noconfirm --clean --onedir --windowed --name ChatterboxEchoAgent agent.py
echo.
echo Build output: dist\ChatterboxEchoAgent\
echo Note: model weights and Vosk model download on first launch; the PyTorch runtime makes this a large folder build.
pause
