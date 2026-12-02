# VoiceChanger PocketWeb Dictation

Chrome extension for hands-free dictation into [PocketWebTools Voice Cloning](https://pocketweb.tools/voice-cloning).

## Install
1. Extract this branch's ZIP.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`, `content.js`, `vosk-bridge.js`, `popup.html`, and `popup.js`.
4. Open PocketWebTools Voice Cloning, click the extension icon, then **Start listening**. Allow microphone access.

## Speech recognition
- Uses Vosk browser/WASM with the small US English model (~40 MB), not Chrome SpeechRecognition.
- The WASM library is loaded from jsDelivr and the model is downloaded from the Vosk Browser model host on first use. Subsequent use can benefit from browser/model caching.
- Microphone audio is processed locally by Vosk in the browser; it is not sent to Chrome's cloud speech-recognition service.
- Vosk's endpoint detector emits a final result after a pause. The extension fills the text box, stops the recognition audio session for generation/playback, then creates a fresh Vosk recognizer when listening resumes.
- Partial Vosk text is shown in the PocketWebTools text field while speaking.

## Generation and playback
- The extension fills the text field and clicks Generate Speech.
- It prefers a newly added or source-changed audio element. If the site uses a custom player, it selects the FIRST eligible Play control in the result stack because PocketWebTools places the newest result first. Reference-audio controls are excluded.
- It plays the selected newest result, waits for playback to finish, and resumes Vosk listening.

Click **Stop** to end the loop. Use only voices you own or have permission to clone.
