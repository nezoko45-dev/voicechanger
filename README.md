# VoiceChanger PocketWeb Dictation

A Chrome extension for hands-free dictation into [PocketWebTools Voice Cloning](https://pocketweb.tools/voice-cloning).

## Install

1. Download this branch's files (or clone the repository).
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`, `content.js`, `popup.html`, and `popup.js`.
4. Open PocketWebTools Voice Cloning.
5. Open the extension popup and click **Start listening**. Allow microphone access.

## What it does

- Uses Chrome's built-in Web Speech recognition for dictation.
- Buffers a sentence and submits it after about 2.5 seconds of silence.
- Inserts the sentence into the page's text-to-speech field and clicks **Generate speech**.
- Snapshots existing audio players before generation, then selects a newly created or source-changed audio element. This prevents an older reference/result player from being selected just because it appears later in the page.
- Plays that newest generated result, waits for playback to finish, then resumes recognition.
- Restarts SpeechRecognition automatically when Chrome ends a recognition session.
- **Stop** ends the loop.

## Notes

- The microphone stream is used for silence/activity monitoring; Chrome's Web Speech API supplies the transcript.
- Speech recognition may use Chrome's configured speech service.
- PocketWebTools runs its voice model locally in the browser. The first model load can take time.
- Use only your own voice or a voice you have explicit permission to clone.
