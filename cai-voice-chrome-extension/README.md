# PocketWebTools Chrome Speech + EXE

This version deliberately splits the work:

- **Chrome extension:** only captures speech with Chrome's built-in `SpeechRecognition` and forwards each completed sentence.
- **PocketWebVoice.exe:** receives the sentence through Chrome Native Messaging, uses Windows UI Automation to fill PocketWebTools, clicks Generate Speech, and activates the generated Play control.

There is no localhost server, HTTP bridge, debug port, or Windows speech-recognition engine.

## Install

1. Download and extract both artifacts from the same GitHub Actions run:
   - `PocketWebVoice-win-x64`
   - `PocketWebChromeExtension`
2. Extract the EXE ZIP. Run `PocketWebVoice.exe`.
3. In the EXE, click **Install Chrome connection**. This registers the native-messaging host for your Windows user.
4. Extract the extension ZIP to a permanent folder.
5. In Chrome, open `chrome://extensions`, enable **Developer mode**, and choose **Load unpacked**. Select the extracted extension folder.
6. Restart Chrome after installing the native host.
7. Open https://pocketweb.tools/voice-cloning and load your reference voice / complete its permission step.
8. Click **Start dictation** in the small Chrome panel and allow microphone access.

## How it works

Chrome recognizes one utterance, sends its final transcript to the EXE, and waits for the EXE response before starting the next recognition session. The EXE is responsible for page automation. The extension does not inspect or click PocketWebTools controls.

The EXE currently relies on Chrome exposing page controls through Windows UI Automation. If PocketWebTools does not expose its text field or buttons to Windows accessibility, the EXE will report that rather than silently pretending it worked.

To remove the native host registration, delete:
`HKCU\Software\Google\Chrome\NativeMessagingHosts\com.pocketweb.voice`
and the folder:
`%LOCALAPPDATA%\PocketWebVoice`.
