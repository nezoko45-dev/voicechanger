const { app, BrowserWindow, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http");
let backend;
const PORT = 8765;
function waitForBackend() {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      http.get(`http://127.0.0.1:${PORT}/health`, r => {
        r.resume(); if (r.statusCode === 200) resolve();
        else retry();
      }).on("error", retry);
      function retry() {
        if (Date.now() - started > 300000) reject(new Error("Pocket TTS backend did not start. Run SETUP-VOICE-ENGINE.bat."));
        else setTimeout(check, 700);
      }
    };
    check();
  });
}
function startBackend() {
  const root = app.isPackaged ? path.join(process.resourcesPath, "backend") : path.join(__dirname, "backend");
  const script = path.join(root, "server.py");
  const candidates = [
    path.join(process.env.LOCALAPPDATA || app.getPath("userData"), "PocketVoiceMorph", "python", "Scripts", "python.exe"),
    "python"
  ];
  let command = candidates[0];
  if (!fs.existsSync(command)) command = candidates[1];
  backend = spawn(command, [script, "--port", String(PORT)], { cwd: root, windowsHide: true, stdio: "ignore" });
  backend.on("error", err => console.error("Backend launch failed:", err));
}
function createWindow() {
  const win = new BrowserWindow({
    width: 1040, height: 780, minWidth: 760, minHeight: 620,
    backgroundColor: "#11101a",
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false }
  });
  win.loadFile(path.join(__dirname, "renderer", "index.html"));
}
app.whenReady().then(async () => {
  startBackend();
  try { await waitForBackend(); createWindow(); }
  catch (e) {
    const { dialog } = require("electron");
    dialog.showErrorBox("Voice engine not ready", e.message);
    app.quit();
  }
});
app.on("before-quit", () => { if (backend && !backend.killed) backend.kill(); });
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
