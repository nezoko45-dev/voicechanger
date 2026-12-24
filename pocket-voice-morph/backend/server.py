import argparse, asyncio, json, os, queue, threading, time, uuid
from pathlib import Path
import numpy as np
import sounddevice as sd
from scipy.signal import resample_poly
from math import gcd
from vosk import Model, KaldiRecognizer
from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
import uvicorn
from pocket_tts import TTSModel
from scipy.io.wavfile import write as write_wav

ROOT = Path(__file__).resolve().parent
USER = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "PocketVoiceMorph"
USER.mkdir(parents=True, exist_ok=True)
MODEL_DIR = USER / "vosk-model-small-en-us-0.15"
VOICE_FILE = USER / "clone.wav"
SPEECH_DIR = USER / "speech"
SPEECH_DIR.mkdir(exist_ok=True)
voice_state_cache = None
RATE = 16000
input_rate = RATE
app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
tts = None
vosk_model = None
mic_stream = None
recognizer = None
audio_queue = queue.Queue(maxsize=80)
clients = set()
loop = None
worker_task = None
is_listening = False
last_final = 0.0

class StartRequest(BaseModel):
    device: int | None = None

async def broadcast(data):
    dead = []
    for ws in list(clients):
        try: await ws.send_text(json.dumps(data))
        except Exception: dead.append(ws)
    for ws in dead: clients.discard(ws)

def audio_callback(indata, frames, timing, status):
    if status: pass
    try: audio_queue.put_nowait(bytes(indata))
    except queue.Full: pass

async def recognize_loop():
    global recognizer, last_final
    while is_listening:
        try: chunk = await asyncio.to_thread(audio_queue.get, True, 0.5)
        except queue.Empty: continue
        if input_rate != RATE:
            divisor = gcd(input_rate, RATE)
            audio = np.frombuffer(chunk, dtype=np.int16)
            chunk = resample_poly(audio, RATE // divisor, input_rate // divisor).astype(np.int16).tobytes()
        if recognizer.AcceptWaveform(chunk):
            result = json.loads(recognizer.Result())
            text = (result.get("text") or "").strip()
            if text:
                last_final = time.time()
                await broadcast({"type":"transcript","text":text,"final":True})
                asyncio.create_task(generate_for_text(text))
        else:
            partial = json.loads(recognizer.PartialResult()).get("partial","").strip()
            if partial: await broadcast({"type":"transcript","text":partial,"final":False})

async def generate_for_text(text):
    global tts, voice_state_cache
    try:
        if tts is None: raise RuntimeError("TTS model is not loaded.")
        if not VOICE_FILE.exists(): raise RuntimeError("Choose a WAV voice sample first.")
        if voice_state_cache is None:
            voice_state_cache = await asyncio.to_thread(tts.get_state_for_audio_prompt, str(VOICE_FILE))
        audio = await asyncio.to_thread(tts.generate_audio, voice_state_cache, text)
        samples = audio.detach().cpu().numpy().astype(np.float32)
        peak = float(np.max(np.abs(samples))) if samples.size else 0
        if peak > 1: samples = samples / peak * 0.95
        speech_id = uuid.uuid4().hex
        speech_path = SPEECH_DIR / f"{speech_id}.wav"
        await asyncio.to_thread(write_wav, str(speech_path), tts.sample_rate, samples)
        await broadcast({"type":"speech_ready","url":f"/speech/{speech_id}.wav","text":text})
    except Exception as e:
        await broadcast({"type":"error","message":str(e)})

@app.on_event("startup")
async def startup():
    global tts, vosk_model, loop
    loop = asyncio.get_running_loop()
    if not MODEL_DIR.exists(): print("Vosk model missing. Run SETUP-VOICE-ENGINE.bat.")
    else: vosk_model = await asyncio.to_thread(Model, str(MODEL_DIR))
    tts = await asyncio.to_thread(TTSModel.load_model)

@app.get("/health")
def health(): return {"ok": True, "voice_loaded": VOICE_FILE.exists(), "dictation_model": vosk_model is not None}

@app.get("/devices")
def devices():
    result = []
    for i, d in enumerate(sd.query_devices()):
        if d["max_input_channels"] > 0:
            result.append({"id":i,"name":d["name"]})
    return result

@app.post("/voice")
async def upload_voice(file: UploadFile = File(...)):
    if not file.filename.lower().endswith(".wav"): raise HTTPException(400, "Please choose a WAV voice sample.")
    data = await file.read()
    if len(data) > 30 * 1024 * 1024: raise HTTPException(413, "WAV file is too large (30 MB limit).")
    VOICE_FILE.write_bytes(data)
    global voice_state_cache
    voice_state_cache = None
    return {"ok":True,"name":file.filename}

@app.post("/start")
async def start(req: StartRequest):
    global mic_stream, recognizer, is_listening, worker_task, input_rate
    if vosk_model is None: raise HTTPException(503, "Offline dictation model is missing. Run SETUP-VOICE-ENGINE.bat.")
    if not VOICE_FILE.exists(): raise HTTPException(400, "Upload your cloned voice WAV first.")
    if is_listening: return {"ok":True}
    recognizer = KaldiRecognizer(vosk_model, RATE)
    while not audio_queue.empty():
        try: audio_queue.get_nowait()
        except queue.Empty: break
    try:
        device_info = sd.query_devices(req.device, "input")
        input_rate = int(device_info["default_samplerate"])
        mic_stream = sd.RawInputStream(samplerate=input_rate, blocksize=max(1, input_rate // 2), device=req.device, dtype="int16", channels=1, callback=audio_callback)
        mic_stream.start()
    except Exception as e: raise HTTPException(400, f"Could not open microphone: {e}")
    is_listening = True
    worker_task = asyncio.create_task(recognize_loop())
    await broadcast({"type":"status","text":"Listening continuously"})
    return {"ok":True}

@app.post("/stop")
async def stop():
    global mic_stream, is_listening
    is_listening = False
    if mic_stream:
        mic_stream.stop(); mic_stream.close(); mic_stream = None
    return {"ok":True}

@app.get("/speech/{speech_id}.wav")
def speech(speech_id: str):
    if not speech_id.isalnum(): raise HTTPException(400, "Invalid speech id.")
    path = SPEECH_DIR / f"{speech_id}.wav"
    if not path.exists(): raise HTTPException(404, "Generated speech not found.")
    return FileResponse(path, media_type="audio/wav", filename="pocket-voice.wav")

@app.websocket("/events")
async def events(ws):
    await ws.accept(); clients.add(ws)
    try:
        while True: await ws.receive_text()
    except Exception: clients.discard(ws)

if __name__ == "__main__":
    parser=argparse.ArgumentParser(); parser.add_argument("--port",type=int,default=8765); args=parser.parse_args()
    uvicorn.run(app,host="127.0.0.1",port=args.port,log_level="warning")
