const { contextBridge } = require("electron");
contextBridge.exposeInMainWorld("pocketMorph", {
  api: "http://127.0.0.1:8765"
});
