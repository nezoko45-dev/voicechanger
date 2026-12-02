# PocketWebTools Speech Bridge

This version uses your **regular Google Chrome profile**. It does not launch the isolated debug browser or require port 9222.

## One-time Chrome extension setup
1. Download the repository ZIP and extract it.
2. Open `chrome://extensions` in your regular Chrome.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the `cai-voice-chrome-extension` folder.
5. Keep the extension enabled. It supports PocketWebTools and the existing Character.AI voice panel.

## Run the voice bridge
1. Start `CAI-Bridge.exe`.
2. Click **Start listening** on the localhost bridge page when it opens in regular Chrome.
3. Allow microphone permission for `http://127.0.0.1:8788`.
4. Open PocketWebTools Voice Cloning in the same Chrome profile and make sure its voice permission checkbox is selected.
5. Speak. Chrome recognition sends the phrase to the extension, which fills PocketWebTools, clicks **Generate speech**, plays the generated audio, and clears the text field.
6. When playback ends, the EXE releases the listening pause automatically.

The helper listens only on `127.0.0.1:8788`. Chrome speech recognition requires internet access and microphone permission. The PocketWebTools extension communicates with the helper through its service worker; no Chrome remote-debugging port is used.
