const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("pocketMorph", {
  status: () => ipcRenderer.invoke("pocket:status"),
  loadVoice: bytes => ipcRenderer.invoke("pocket:load-voice", bytes),
  synthesize: text => ipcRenderer.invoke("pocket:synthesize", text)
});