# Audio Soundboard (Windows)

A standalone Windows x64 soundboard built with .NET 8 WinForms and LibVLC.

## Hotkeys
- Hold **W** to loop the assigned footsteps audio; release W to stop.
- Press **F1–F5** to play the five assigned sounds.

Hotkeys are global and work while another application is focused. The app does not suppress the keystrokes.

## Audio
Choose a file for each slot. Playback uses LibVLC, supporting common audio formats and many additional formats. Select an output device from the dropdown; use Refresh after connecting or disconnecting devices.

## Build
GitHub Actions builds a self-contained single-file Windows x64 executable. Open the repository's **Actions** tab, select **Build Audio Soundboard EXE**, and download the `AudioSoundboard-Windows-x64` artifact from a successful run.
