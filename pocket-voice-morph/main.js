const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const sherpa = require("sherpa-onnx-node");

let tts = null;
let voice = null;

function getModelDir() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(base, "PocketVoiceMorph", "sherpa-onnx-pocket-tts-int8-2026-01-26");
}

function ensureEngine() {
  if (tts) return tts;
  const modelDir = getModelDir();
  if (!fs.existsSync(path.join(modelDir, "lm_flow.int8.onnx"))) {
    throw new Error("Pocket TTS model is missing. Close the app and run SETUP-VOICE-ENGINE.bat.");
  }
  tts = new sherpa.OfflineTts({
    model: {
      pocket: {
        lmFlow: path.join(modelDir, "lm_flow.int8.onnx"),
        lmMain: path.join(modelDir, "lm_main.int8.onnx"),
        encoder: path.join(modelDir, "encoder.onnx"),
        decoder: path.join(modelDir, "decoder.int8.onnx"),
        textConditioner: path.join(modelDir, "text_conditioner.onnx"),
        vocabJson: path.join(modelDir, "vocab.json"),
        tokenScoresJson: path.join(modelDir, "token_scores.json"),
        voiceEmbeddingCacheCapacity: 12
      },
      debug: false,
      numThreads: Math.max(2, Math.min(6, os.cpus().length - 1)),
      provider: "cpu"
    },
    maxNumSentences: 1
  });
  return tts;
}

ipcMain.handle("pocket:status", () => ({
  modelReady: fs.existsSync(path.join(getModelDir(), "lm_flow.int8.onnx")),
  engineLoaded: !!tts,
  voiceLoaded: !!voice
}));

ipcMain.handle("pocket:load-voice", async (_event, bytes) => {
  try {
    const dir = path.join(app.getPath("userData"), "voice");
    fs.mkdirSync(dir, { recursive: true });
    const wavPath = path.join(dir, "reference.wav");
    fs.writeFileSync(wavPath, Buffer.from(bytes));
    const wave = sherpa.readWave(wavPath);
    if (!wave.samples || wave.samples.length < 1000) throw new Error("The WAV file appears to be empty or invalid.");
    voice = { samples: wave.samples, sampleRate: wave.sampleRate };
    return { ok: true, sampleRate: wave.sampleRate, duration: wave.samples.length / wave.sampleRate };
  } catch (error) {
    voice = null;
    throw new Error("Could not load that WAV: " + error.message);
  }
});

ipcMain.handle("pocket:synthesize", async (_event, text) => {
  if (!voice) throw new Error("Load your reference WAV first.");
  if (typeof text !== "string" || !text.trim()) throw new Error("Enter or dictate some text first.");
  const engine = ensureEngine();
  const generationConfig = new sherpa.GenerationConfig({
    speed: 1.0,
    referenceAudio: voice.samples,
    referenceSampleRate: voice.sampleRate,
    numSteps: 5,
    extra: { max_reference_audio_len: 12 }
  });
  return await new Promise((resolve, reject) => {
    setImmediate(() => {
      try {
        const audio = engine.generate({ text: text.trim(), generationConfig });
        resolve({
          samples: Buffer.from(audio.samples.buffer, audio.samples.byteOffset, audio.samples.byteLength),
          sampleRate: audio.sampleRate
        });
      } catch (error) { reject(error); }
    });
  });
});

function createWindow() {
  const win = new BrowserWindow({
    width: 1040,
    height: 800,
    minWidth: 760,
    minHeight: 640,
    backgroundColor: "#11101a",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.loadFile(path.join(__dirname, "renderer", "index.html"));
}

app.whenReady().then(createWindow);
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });