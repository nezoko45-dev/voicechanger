# Pocket Echo Web

Static GitHub Pages voice agent using Pocket TTS (browser ONNX/Web Worker runtime) for voice cloning and Vosk-Browser for continuous offline speech recognition.

## First run
1. Open the GitHub Pages URL in Chrome over HTTPS.
2. Click **Load engines**. The quantized Pocket TTS model and small English Vosk model download on first use.
3. Upload or record a clean 3–10 second reference clip.
4. Click **Start listening**. Each finalized Vosk phrase is synthesized in the cloned voice; the microphone is stopped during playback and restarted afterward.

The first Pocket TTS load is approximately 146 MB of model assets when voice cloning is enabled; Vosk downloads its small English model separately (about 40 MB). Browser cache may retain model assets between visits. GitHub Pages is static hosting only; inference runs locally in the browser.

Only clone voices you own or have permission to use.