const { app, BrowserWindow, session } = require("electron");
const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const AdmZip = require("adm-zip");
const tar = require("tar");

let server;
const mime = { ".html":"text/html", ".js":"text/javascript", ".css":"text/css", ".wasm":"application/wasm", ".json":"application/json", ".svg":"image/svg+xml", ".png":"image/png" };
const modelDir = () => path.join(app.getPath("userData"), "vosk-model");
const modelArchive = () => path.join(app.getPath("userData"), "vosk-model.tar.gz");
const modelZip = () => path.join(app.getPath("userData"), "vosk-model.zip");
const modelUrl = "https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip";

function download(url, destination) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, response => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume(); return download(response.headers.location, destination).then(resolve, reject);
      }
      if (response.statusCode !== 200) { response.resume(); return reject(new Error("Model download failed: HTTP " + response.statusCode)); }
      const output = fs.createWriteStream(destination);
      response.pipe(output);
      output.on("finish", () => output.close(resolve));
      output.on("error", reject);
    });
    request.on("error", reject);
  });
}
async function ensureModel() {
  await fsp.mkdir(app.getPath("userData"), { recursive: true });
  try { await fsp.access(path.join(modelDir(), "am", "final.mdl")); await fsp.access(modelArchive()); return; } catch {}
  const zipPath = modelZip();
  await download(modelUrl, zipPath);
  const extractRoot = path.join(app.getPath("userData"), "vosk-extract");
  await fsp.rm(extractRoot, { recursive: true, force: true });
  await fsp.mkdir(extractRoot, { recursive: true });
  new AdmZip(zipPath).extractAllTo(extractRoot, true);
  const entries = await fsp.readdir(extractRoot, { withFileTypes: true });
  const extracted = entries.find(entry => entry.isDirectory());
  if (!extracted) throw new Error("Downloaded Vosk archive has no model folder.");
  await fsp.rm(modelDir(), { recursive: true, force: true });
  await fsp.cp(path.join(extractRoot, extracted.name), modelDir(), { recursive: true });
  await tar.c({ gzip: true, file: modelArchive(), cwd: app.getPath("userData") }, ["vosk-model"]);
  await fsp.rm(extractRoot, { recursive: true, force: true });
  await fsp.rm(zipPath, { force: true });
}
function startServer() {
  const root = path.join(__dirname, "..", "dist");
  server = http.createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
      if (pathname === "/api/ensure-vosk-model" && req.method === "POST") {
        await ensureModel(); res.writeHead(200, { "content-type":"application/json" }); return res.end(JSON.stringify({ ok:true }));
      }
      if (pathname === "/models/model.tar.gz") {
        const file = modelArchive();
        try { await fsp.access(file); } catch { res.writeHead(404); return res.end("Model not ready"); }
        res.writeHead(200, { "content-type":"application/gzip", "content-length":(await fsp.stat(file)).size });
        return fs.createReadStream(file).pipe(res);
      }
      const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const file = path.resolve(root, relative);
      if (!file.startsWith(root + path.sep) && file !== path.join(root, "index.html")) { res.writeHead(403); return res.end(); }
      const data = await fsp.readFile(file);
      res.writeHead(200, { "content-type":mime[path.extname(file)] || "application/octet-stream" });
      res.end(data);
    } catch (error) { res.writeHead(500); res.end(error.message); }
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}
async function createWindow() {
  const port = await startServer();
  const win = new BrowserWindow({ width: 1120, height: 850, minWidth: 760, minHeight: 650, backgroundColor:"#0b1020", webPreferences:{ contextIsolation:true, nodeIntegration:false, sandbox:true } });
  await win.loadURL("http://127.0.0.1:" + port);
}
app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => callback(permission === "media"));
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => permission === "media");
  await createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on("window-all-closed", () => { if (server) server.close(); if (process.platform !== "darwin") app.quit(); });
