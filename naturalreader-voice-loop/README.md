# NaturalReader Voice Loop

Chrome extension plus a small Windows launcher. No localhost server, native-messaging host, remote-debugging port, Python runtime, or separate bridge.

## Install

1. Open `chrome://extensions` in Chrome.
2. Enable Developer mode and choose **Load unpacked**.
3. Select the `extension` folder.
4. Accept Chrome's debugger permission prompt. The extension uses Chrome's debugger API only to send NaturalReader's Spacebar shortcut to its own tab in the background.
5. Run `NaturalReaderVoiceLauncher.exe` to open NaturalReader, then press **Start** in the floating extension panel.

## Dictation loop

Chrome Speech Recognition listens for one sentence at a time. The extension inserts the sentence and asks its service worker to send a real browser-level Spacebar key event directly to the NaturalReader tab. It does not look for or click a **Next** button, because that control is not present in the user's NaturalReader layout. This works while Chrome is in the background and does not bring Chrome in front of VRChat. The extension then waits for playback to finish, clears/returns to the editor, and starts listening again. Recognition pauses during playback to prevent feedback.

The extension temporarily attaches to the NaturalReader tab with `chrome.debugger` for the key event and detaches immediately afterward. No localhost endpoint or separate debugging port is opened.

## Build launcher

```powershell
dotnet publish launcher/NaturalReaderVoiceLauncher.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o publish
```

NaturalReader is a JavaScript app and its DOM can change. The extension detects accessible controls at runtime and stops with a status message if it cannot safely find a control or detect playback completion. First-run microphone permission must be granted to Chrome.
