# VoiceChanger PocketWeb Dictation

This Chrome extension uses `getUserMedia()` to monitor microphone activity and Chrome's built-in SpeechRecognition API to transcribe speech. It submits each sentence to PocketWebTools Voice Cloning, generates the audio, clears the text field as soon as the generated result player appears, plays the audio, and resumes listening.

## Install

1. Download the repository ZIP from GitHub and extract it.
2. Open `chrome://extensions` in Chrome and enable Developer mode.
3. Click **Load unpacked** and select the `extension/pocketweb-dictation` folder.
4. Open [PocketWebTools Voice Cloning](https://pocketweb.tools/voice-cloning).
5. Click the extension icon, choose **Start listening**, and allow microphone access.
6. Speak naturally. After 2.5 seconds of silence, the extension generates and plays the sentence, clears the input text, and resumes listening. Choose **Stop** to end.

## Notes

- The Web Speech API provides transcription; the `getUserMedia()` stream is used for activity/silence monitoring.
- Desktop Chrome is recommended. Recognition may rely on the browser/platform's speech service.
- Play-button detection is heuristic and may need adjustment if PocketWebTools changes its page markup.
- Use only a voice you own or have permission to clone.
