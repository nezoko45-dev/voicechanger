const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { Worker } = require("node:worker_threads");

let ttsWorker = null;
let nextId = 1;
const pending = new Map();
let voiceLoaded = false;

function getModelDir() {
  if (app.isPackaged) return path.join(process.resourcesPath, "pocket-tts");
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(base, "PocketVoiceMorph", "sherpa-onnx-pocket-tts-int8-2026-01-26");
}

function callWorker(type, payload) {
  if (!ttsWorker) return Promise.reject(new Error("Pocket TTS worker is not running."));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ttsWorker.postMessage({ id, type, payload });
  });
}

function startTtsWorker() {
  const workerPath = app.isPackaged
    ? path.join(process.resourcesPath, "app.asar.unpacked", "tts-worker.js")
    : path.join(__dirname, "tts-worker.js");
  ttsWorker = new Worker(workerPath, { workerData: { modelDir: getModelDir() } });
  ttsWorker.on("message", message => {
    const task = pending.get(message.id);
    if (!task) return;
    pending.delete(message.id);
    if (message.error) task.reject(new Error(message.error));
    else task.resolve(message.result);
  });
  ttsWorker.on("error", error => {
    for (const task of pending.values()) task.reject(error);
    pending.clear();
  });
  ttsWorker.on("exit", code => {
    if (code !== 0) {
      for (const task of pending.values()) task.reject(new Error("Pocket TTS worker exited with code " + code));
      pending.clear();
    }
    ttsWorker = null;
  });
}

ipcMain.handle("pocket:status", () => ({
  modelReady: fs.existsSync(path.join(getModelDir(), "lm_flow.int8.onnx")),
  voiceLoaded
}));

ipcMain.handle("pocket:load-voice", async (_event, incoming) => {
  const dir = path.join(app.getPath("userData"), "voice");
  fs.mkdirSync(dir, { recursive: true });
  const wavPath = path.join(dir, "reference.wav");

  let bytes;
  if (Buffer.isBuffer(incoming)) {
    bytes = incoming;
  } else if (incoming instanceof ArrayBuffer) {
    bytes = Buffer.from(incoming);
  } else if (ArrayBuffer.isView(incoming)) {
    bytes = Buffer.from(incoming.buffer, incoming.byteOffset, incoming.byteLength);
  } else if (incoming && incoming.type === "Buffer" && Array.isArray(incoming.data)) {
    bytes = Buffer.from(incoming.data);
  } else {
    throw new Error("The selected WAV could not be transferred from the app window. Please choose the WAV again.");
  }

  if (bytes.length < 44) throw new Error("This WAV file is empty or too small to contain audio.");
  if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("The selected file is not a standard WAV file. Export it as PCM WAV and try again.");
  }

  fs.writeFileSync(wavPath, bytes);
  const saved = fs.statSync(wavPath);
  if (saved.size !== bytes.length || saved.size < 44) {
    throw new Error("Electron could not save the complete WAV file. Please try selecting it again.");
  }

  let result;
  try {
    result = await callWorker("load-voice", { wavPath });
  } catch (error) {
    throw new Error("Pocket TTS could not decode this WAV. Try a PCM 16-bit WAV recording. Details: " + (error.message || String(error)));
  }
  voiceLoaded = true;
  return result;
});

ipcMain.handle("pocket:synthesize", async (_event, text) => {
  if (!voiceLoaded) throw new Error("Load your reference WAV first.");
  if (typeof text !== "string" || !text.trim()) throw new Error("Enter or dictate some text first.");
  return callWorker("synthesize", { text: text.trim() });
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

app.whenReady().then(() => {
  startTtsWorker();
  createWindow();
});
app.on("before-quit", () => { if (ttsWorker) ttsWorker.terminate(); });
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });