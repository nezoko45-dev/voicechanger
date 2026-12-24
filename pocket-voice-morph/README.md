# Pocket Voice Morph

A Windows Electron app with a browser-based interface and the native Pocket TTS engine. It does not use Python.

**Microphone → browser speech recognition → Pocket TTS voice cloning → selected audio output → clear transcript → repeat.**

## Build

Requirements:
- Windows 10/11 x64
- Node.js 22 or newer (with npm)
- Internet access for first setup and model download

1. Open this folder.
2. Double-click BUILD.bat.
3. The setup script checks Node/npm, downloads and validates the Pocket TTS model, then installs the native addon and Electron dependencies.
4. The Windows installer is created in release\Pocket-Voice-Morph-Setup-1.1.0.exe.

The build uses the prebuilt sherpa-onnx native addon and disables Electron Builder's native dependency rebuild. No Python, pip, Vosk, FastAPI, Visual Studio C++ build tools, or local C++ compilation is required.

If setup fails, the batch file reports which prerequisite, model file, download, or npm step failed. You can also run SETUP-VOICE-ENGINE.bat by itself to retry dependency setup.

## Use

1. Launch Pocket Voice Morph.
2. Load a clean WAV recording of the voice you have permission to clone.
3. Select your playback output, including a Voicemeeter device if desired.
4. Click Start listening and speak. Dictation finalizes after a short pause, Pocket TTS generates the sentence, and the app plays it.
5. The transcript clears after playback, and dictation resumes.
6. You can also type text and click Speak typed text.

Use headphones to prevent generated audio from feeding back into the microphone.

## Important notes

- Pocket TTS voice cloning uses your WAV reference audio. It imitates the supplied voice; it does not automatically turn a male reference into a feminine voice. Use a feminine reference recording if that is the desired result.
- Speech recognition uses Chromium's Web Speech Recognition API. Depending on the Windows/Chromium build, recognition may require an internet connection and the system's default microphone.
- Pocket TTS synthesis itself runs locally on the CPU after the model has been downloaded.
- The first setup downloads the model archive and may take several minutes.
- This is sentence-at-a-time speech synthesis, not zero-latency live voice conversion.

## Engine

Pocket TTS voice cloning is provided by sherpa-onnx's Pocket model through sherpa-onnx-node. The reference WAV is passed as referenceAudio and referenceSampleRate to the Pocket generation configuration.