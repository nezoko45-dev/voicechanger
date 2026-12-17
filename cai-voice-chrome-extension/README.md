# PocketWebTools Chrome Speech + Character.AI Voice

The extension adds an in-page **PocketWebTools Voice Bridge** panel to the PocketWebTools voice-cloning page. For PocketWebTools, it does not need the native EXE, localhost server, or Chrome remote-debugging port.

## PocketWebTools voice cloning

1. Open `chrome://extensions` in regular Chrome.
2. Enable **Developer mode** and click **Load unpacked**.
3. Select this `cai-voice-chrome-extension` folder.
4. Open https://pocketweb.tools/voice-cloning.
5. Load or record your reference voice and confirm the site's voice-permission checkbox.
6. Use the **PocketWebTools Voice Bridge** panel in the page and click **Start**.
7. Speak a sentence. Chrome recognition fills the page's own text field, clicks **Generate speech**, and starts the newly generated result. The text field is cleared after generation and dictation resumes.

The bridge uses Chrome's built-in SpeechRecognition and the page's own local voice-cloning model. The reference voice and generated audio remain in PocketWebTools in your browser. Only use a voice you own or have explicit permission to clone.

## Character.AI

The extension's separate Character.AI content script remains available for the existing CAI voice workflow. Its native-messaging helper setup is independent of the PocketWebTools in-page bridge.
