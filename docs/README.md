# Chatterbox Echo Agent — GitHub Pages

Static browser app: Vosk WebAssembly speech recognition + Chatterbox ONNX/WebGPU speech generation. No server-side inference and no Python runtime.

## Publish
In GitHub: Settings → Pages → Build and deployment → Deploy from a branch → select `feature/webgpu-chatterbox-vosk-agent` and folder `/docs`. Save. The site URL will be:
`https://nezoko45-dev.github.io/voicechanger/`

## Use
1. Open the site in current Chrome or Edge over HTTPS.
2. Click **Load voice engine** and allow model downloads to finish.
3. Choose a WAV reference voice clip you own or have permission to use.
4. Click **Start listening** and grant microphone access.
5. Speak one sentence and pause. It is recognized by Vosk, spoken by Chatterbox, then recognition resumes.

## Important
- Chatterbox ONNX model: `onnx-community/chatterbox-ONNX`; WebGPU is required by this build.
- Vosk uses `vosk-browser` WebAssembly and the small US-English `vosk-model-small-en-us-0.15` archive (about 39.3 MB compressed / 40 MB advertised). The archive is cached by the browser after its first download.
- The initial Chatterbox model download is large and requires free storage and memory. Browser caching may retain model files.
- Microphone access requires HTTPS or localhost.
- A compatible WebGPU adapter is required. Some Intel integrated graphics/drivers may expose WebGPU but still fail model initialization or run slowly.
- The reference WAV is required because the browser model flow conditions speech on a speaker embedding.
- This is a sentence echo tool, not a conversational AI.
- This first Pages build is an integration prototype; test on the target browser/GPU before treating it as production-ready.
