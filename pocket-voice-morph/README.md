# Pocket Voice Morph

A Windows Electron desktop app for this loop:

**Microphone → offline dictation → Pocket TTS voice clone → selected audio output → clear transcript → keep listening.**

## Build

Requirements:
- Windows 10/11 x64
- Node.js 20 or newer
- Python 3.10, 3.11, or 3.12 on PATH
- Internet connection for first-time dependency/model downloads

1. Open this folder.
2. Double-click `BUILD.bat`.
3. Wait for the Pocket TTS packages, Vosk English model, Electron dependencies, and Windows installer to finish.
4. Find the installer in `release\Pocket-Voice-Morph-Setup-1.0.0.exe`.

The batch creates a Python environment at `%LOCALAPPDATA%\PocketVoiceMorph\python`, installs Pocket TTS and Vosk, downloads the small offline English Vosk model, then builds the Electron installer.

## Use

1. Launch Pocket Voice Morph.
2. Choose a clean WAV recording of the voice you have permission to clone, then click **Load voice WAV**.
3. Choose your microphone in **Dictation input**.
4. Choose speakers, headphones, or a Voicemeeter playback device in **Speech output**.
5. Click **Start listening** and speak naturally.
6. Vosk detects the end of each utterance. Pocket TTS generates that sentence in the reference voice, then the app plays it. The transcript clears when playback finishes and listening continues.

Use headphones to prevent the generated voice from feeding back into the microphone. For VRChat, select a Voicemeeter virtual input/output route that matches your setup.

## Notes

- Dictation is local/offline through Vosk after the model has downloaded.
- Pocket TTS runs locally on CPU and clones from the WAV sample; no voice API key is needed.
- The first model load and first generation can take a while. Performance depends on CPU speed.
- The generated voice is not a live, zero-latency voice changer: each sentence is recognized, synthesized, and then played.
- The Windows installer itself does not bundle Python, PyTorch, or the TTS model. Run `BUILD.bat` on the target PC so it prepares the local voice engine before building/launching the app.
