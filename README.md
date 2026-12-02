# VoiceChanger PocketWeb Dictation

Chrome extension for hands-free dictation into [PocketWebTools Voice Cloning](https://pocketweb.tools/voice-cloning).

## Install
1. Extract this branch's ZIP.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`, `content.js`, `popup.html`, and `popup.js`.
4. Open PocketWebTools Voice Cloning, click the extension icon, then **Start listening**. Allow microphone access.

## Loop
- Chrome SpeechRecognition transcribes speech; a 2.5-second pause submits the sentence.
- The extension fills the text field and clicks Generate Speech.
- It prefers a newly added or source-changed audio element. If the site uses a custom player, it selects the FIRST eligible Play control in the result stack because PocketWebTools puts the newest (youngest) result first. Reference-audio controls are excluded.
- It plays the selected newest result, waits for playback to finish, and resumes listening.
- Recognition automatically restarts when Chrome ends the session or reports recoverable errors (network, no-speech, aborted, etc.).
- Permission-denied errors stop the loop and ask you to grant permission; endlessly restarting cannot bypass a browser permission block.
- Click **Stop** to end the loop.

The microphone stream is used for activity/silence monitoring; Chrome's Web Speech API supplies transcripts. Use only voices you own or have permission to clone.
