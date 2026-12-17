# Pocket Echo Web + Pocket Dictation

Static GitHub Pages apps using Pocket TTS in the browser for voice cloning and speech generation.

## Pocket Dictation

Open the live dictation page at `/pocket-tts-web/dictation.html`.

1. Load Pocket TTS.
2. Choose a WAV or other supported audio file with a voice you own or have permission to use.
3. Click **Clone voice**.
4. Click **Start dictation** and allow microphone access.
5. Chrome updates the transcript continuously. Stable interim words and finalized recognition results are queued as small text chunks.
6. Pocket TTS generates audio for each text chunk as it arrives. Audio is played in order, each generated chunk is available as a WAV download, and the complete session can be downloaded as one WAV.

The page keeps dictation running while TTS generates audio; generated speech is not re-submitted as recognized text intentionally, though microphone/speaker routing and echo can still affect recognition. Chrome Speech Recognition may use an online speech service. Pocket TTS voice cloning and synthesis run locally in the browser.

## Pocket Echo

Open `/pocket-tts-web/` for the original Pocket Echo page. Load the engines, choose or record a reference clip, then start listening.

## Hosting and performance

GitHub Pages serves static files; inference runs locally in Chrome. The first Pocket TTS load downloads model assets and may take time. Cross-origin isolation is enabled through the COI service worker where supported. Browser cache may retain model assets between visits.

Only clone voices you own or have permission to use.
