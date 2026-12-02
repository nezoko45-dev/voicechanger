# PocketWebTools Voice Loop

The Chrome extension owns the complete speech workflow:
1. Click Start dictation once and grant microphone permission.
2. Chrome SpeechRecognition listens for a finished phrase.
3. The extension fills the Voice Cloning Text to speak field.
4. It reads Chrome's UIAutomation dump from the optional watchdog and uses page DOM/accessibility labels to identify Generate Speech.
5. It clicks Generate Speech, waits for generated audio, plays it, and clears the text field.
6. After playback, it asks the Windows watchdog to minimize Chrome and resumes dictation.

## Install
1. Download and extract this folder.
2. Open chrome://extensions and enable Developer mode.
3. Choose Load unpacked and select this folder.
4. Open https://pocketweb.tools/voice-cloning.
5. Start the optional CAI-Bridge.exe watchdog, then click Start dictation on the page and allow microphone access.

## Watchdog
The watchdog is not a speech engine and does not handle phrases or TTS. It only opens/shows/minimizes regular Chrome and exposes a Windows UIAutomation control-tree dump at http://127.0.0.1:8788/uia/dump. The extension can still fill and click the page using DOM detection if the watchdog is unavailable.

SpeechRecognition may be paused by Chrome when the browser is minimized, depending on Chrome version and system behavior. If it does not resume in the background, restore Chrome before speaking again.
