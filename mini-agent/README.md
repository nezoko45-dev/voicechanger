# Chatterbox Echo Agent

Standalone Windows desktop MVP: offline Vosk speech recognition -> exact transcript echo -> Chatterbox speech generation -> automatic playback -> fresh Vosk recognizer for the next sentence.

## Requirements
- Windows 10/11
- Python 3.11 (the first build uses a private virtual environment)
- Microphone and speakers/headphones
- Internet for first-time package/model downloads

## Install and run
1. Run `install.bat`.
2. Run `start.bat`.
3. Wait for both models to load.
4. Optionally select a WAV reference clip you own or have permission to use.
5. Press Start listening.

The agent processes one completed sentence at a time, pauses recognition during generation/playback, then creates a fresh Vosk recognizer and resumes listening.

## GPU behavior
The app selects CUDA only when PyTorch reports a CUDA-capable NVIDIA GPU; otherwise it uses CPU. Intel UHD 730 is not CUDA, so this machine will use CPU with this initial build. No Intel GPU acceleration is claimed.

## Build an executable folder
Run `build-exe.bat`. PyInstaller produces `dist/ChatterboxEchoAgent/`. This is an onedir app, not a tiny single-file EXE: PyTorch/Chatterbox dependencies are large, and model weights download separately on first use.

## Notes
- This is an exact echo agent, not a conversational LLM.
- Vosk speech recognition runs locally after its model is downloaded.
- Chatterbox uses the local Chatterbox model; reference WAV is optional.
- Keep the microphone and speaker devices configured in Windows before starting.
- Use only voice samples you own or have permission to use.
