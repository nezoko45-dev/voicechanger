import json
import queue
import threading
import urllib.request
import zipfile
from pathlib import Path
import tkinter as tk
from tkinter import filedialog, messagebox

import numpy as np
import sounddevice as sd
import soundfile as sf
import torch
from vosk import Model, KaldiRecognizer
from chatterbox.tts import ChatterboxTTS

APP_DIR = Path.home() / "AppData" / "Local" / "ChatterboxEchoAgent"
MODEL_DIR = APP_DIR / "vosk-model-small-en-us-0.15"
VOSK_URL = "https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip"
SAMPLE_RATE = 16000

class EchoAgent:
    def __init__(self, root):
        self.root = root
        self.root.title("Chatterbox Echo Agent")
        self.root.geometry("420x300")
        self.root.resizable(False, False)
        self.events = queue.Queue()
        self.audio_queue = queue.Queue()
        self.running = False
        self.busy = False
        self.stream = None
        self.recognizer = None
        self.vosk_model = None
        self.tts = None
        self.voice_path = tk.StringVar()
        self.status = tk.StringVar(value="Ready — load models to begin.")
        self.device = "cuda" if torch.cuda.is_available() else "cpu"

        tk.Label(root, text="Chatterbox Echo Agent", font=("Segoe UI", 17, "bold")).pack(pady=(14, 4))
        tk.Label(root, text="Speak a sentence. The agent repeats it in your selected AI voice.", wraplength=370).pack(pady=4)
        row = tk.Frame(root); row.pack(fill="x", padx=18, pady=8)
        tk.Entry(row, textvariable=self.voice_path).pack(side="left", fill="x", expand=True)
        tk.Button(row, text="Voice WAV…", command=self.choose_voice).pack(side="right", padx=(6,0))
        self.start_button = tk.Button(root, text="Start listening", command=self.start, width=22, height=2)
        self.start_button.pack(pady=6)
        tk.Button(root, text="Stop", command=self.stop, width=22).pack(pady=3)
        tk.Label(root, textvariable=self.status, wraplength=380, fg="#2456a6").pack(pady=12)
        tk.Label(root, text="First launch downloads the speech model. Chatterbox downloads its weights on first use.", font=("Segoe UI", 8), wraplength=380).pack(side="bottom", pady=10)
        self.root.after(100, self.poll_events)
        threading.Thread(target=self.load_models, daemon=True).start()

    def set_status(self, text):
        self.events.put(("status", text))

    def choose_voice(self):
        path = filedialog.askopenfilename(filetypes=[("WAV audio", "*.wav")])
        if path:
            self.voice_path.set(path)

    def ensure_vosk_model(self):
        APP_DIR.mkdir(parents=True, exist_ok=True)
        if not MODEL_DIR.exists():
            archive = APP_DIR / "vosk-model.zip"
            self.set_status("Downloading offline speech recognition model…")
            urllib.request.urlretrieve(VOSK_URL, archive)
            with zipfile.ZipFile(archive) as z:
                z.extractall(APP_DIR)
            archive.unlink(missing_ok=True)
        return Model(str(MODEL_DIR))

    def load_models(self):
        try:
            self.set_status("Loading offline speech recognition…")
            self.vosk_model = self.ensure_vosk_model()
            self.set_status("Loading Chatterbox voice engine on " + self.device.upper() + "…")
            self.tts = ChatterboxTTS.from_pretrained(device=self.device)
            self.set_status("Ready. Choose a reference WAV if you want voice cloning.")
        except Exception as exc:
            self.set_status("Model load failed: " + str(exc))

    def audio_callback(self, indata, frames, time_info, status):
        if self.running and not self.busy:
            self.audio_queue.put(bytes(indata))

    def start(self):
        if self.vosk_model is None or self.tts is None:
            self.set_status("Models are still loading, or failed to load. Check the status.")
            return
        if self.running:
            return
        self.running = True
        self.new_recognizer()
        try:
            self.stream = sd.RawInputStream(samplerate=SAMPLE_RATE, blocksize=4000, dtype="int16",
                channels=1, callback=self.audio_callback)
            self.stream.start()
            self.set_status("Listening… speak a sentence, then pause.")
        except Exception as exc:
            self.running = False
            self.set_status("Microphone error: " + str(exc))

    def new_recognizer(self):
        self.recognizer = KaldiRecognizer(self.vosk_model, SAMPLE_RATE)

    def stop(self):
        self.running = False
        self.busy = False
        if self.stream:
            try: self.stream.stop(); self.stream.close()
            except Exception: pass
            self.stream = None
        self.set_status("Stopped.")

    def handle_sentence(self, text):
        if not text.strip() or self.busy or not self.running:
            return
        self.busy = True
        self.set_status("Echoing: " + text[:90])
        threading.Thread(target=self.speak, args=(text,), daemon=True).start()

    def speak(self, text):
        try:
            kwargs = {}
            ref = self.voice_path.get().strip()
            if ref and Path(ref).is_file():
                kwargs["audio_prompt_path"] = ref
            wav = self.tts.generate(text, **kwargs)
            audio = wav.detach().cpu().squeeze().numpy()
            sd.play(audio, self.tts.sr, blocking=True)
            self.set_status("Playback finished. Restarting recognizer…")
        except Exception as exc:
            self.set_status("Speech generation error: " + str(exc))
        finally:
            if self.running:
                self.new_recognizer()
                self.busy = False
                self.set_status("Listening…")

    def poll_events(self):
        try:
            while True:
                kind, value = self.events.get_nowait()
                if kind == "status":
                    self.status.set(value)
        except queue.Empty:
            pass
        if self.running and not self.busy and self.recognizer:
            try:
                while not self.audio_queue.empty() and not self.busy:
                    data = self.audio_queue.get_nowait()
                    if self.recognizer.AcceptWaveform(data):
                        result = json.loads(self.recognizer.Result())
                        sentence = result.get("text", "").strip()
                        if sentence:
                            self.handle_sentence(sentence)
                            break
            except Exception as exc:
                self.set_status("Recognition error: " + str(exc))
                self.new_recognizer()
        self.root.after(40, self.poll_events)

if __name__ == "__main__":
    root = tk.Tk()
    app = EchoAgent(root)
    root.protocol("WM_DELETE_WINDOW", lambda: (app.stop(), root.destroy()))
    root.mainloop()
