# PocketWebTools Voice Loop (Standalone)

The Chrome extension performs the complete voice workflow. It does not communicate with an EXE, localhost server, port, or native-messaging host.

## Install the extension
1. Extract the extension folder.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Choose **Load unpacked** and select this `cai-voice-chrome-extension` folder.
4. Open https://pocketweb.tools/voice-cloning.
5. Load/select the reference voice and complete any required permission checkbox.
6. Click **Start dictation** on the page and allow microphone access.

## Voice workflow
1. Chrome SpeechRecognition listens for a phrase.
2. The extension enters the recognized phrase into the Voice Cloning text field.
3. It clicks Generate Speech and waits for the new audio result.
4. It plays the result, clears the text field, and starts listening again.

## Launcher EXE
The separate PocketWebLauncher.exe only opens Chrome at the Voice Cloning page. It does not run a server and does not need to remain open. The extension works without the EXE if the page is already open.

Chrome may pause microphone recognition when its window is minimized. Keep the Voice Cloning tab available while dictating.
