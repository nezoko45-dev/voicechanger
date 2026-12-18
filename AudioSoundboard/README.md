# Audio Soundboard (Windows)

A standalone Windows x64 soundboard built with .NET 8 WinForms and **NAudio**. It uses Windows audio devices directly and does not require LibVLC, VLC, or external media runtimes.

## Hotkeys
- Hold **W** to loop the assigned footsteps audio; release W to stop.
- Press **F1–F5** to play the five assigned sounds.

Hotkeys are global and work while another application is focused. The app does not suppress the keystrokes.

## Audio
Choose a WAV or MP3 file for each slot. Select an output device from the Windows audio device dropdown; use Refresh after connecting or disconnecting devices. The footsteps slot loops while W is held.

## Build
GitHub Actions builds a self-contained single-file Windows x64 executable. Open the repository's **Actions** tab, select **Build Audio Soundboard EXE**, and download the `AudioSoundboard-Windows-x64` artifact from a successful run.
