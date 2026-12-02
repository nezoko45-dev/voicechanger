# NaturalReader Voice Loop

Chrome extension plus a small Windows launcher. No localhost server, native-messaging host, CDP port, Python runtime, or bridge.

Install `extension` in Chrome from `chrome://extensions` with Developer mode > Load unpacked. Run `NaturalReaderVoiceLauncher.exe` to open NaturalReader. Open its text editor and press Start in the floating panel. Speak a sentence; the extension inserts it, clicks Next, clicks Play, waits for playback to finish, clears/returns to the editor, then listens again. Recognition pauses during playback to prevent feedback.

Build launcher: `dotnet publish launcher/NaturalReaderVoiceLauncher.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o publish`.

NaturalReader is a JavaScript app and its DOM can change. The extension detects accessible controls at runtime and stops with a status message if it cannot safely find a control or detect playback completion. First-run microphone permission must be granted to Chrome.