let nativePort = null;
let pending = new Map();
let nextId = 1;

function getNativePort() {
  if (nativePort) return nativePort;
  const port = chrome.runtime.connectNative("com.pocketweb.voice");
  nativePort = port;
  port.onMessage.addListener(message => {
    const id = message?.requestId;
    if (id && pending.has(id)) {
      const callback = pending.get(id);
      pending.delete(id);
      callback(message);
    } else {
      // Current host replies in order and does not echo IDs; resolve oldest request.
      const first = pending.keys().next().value;
      if (first !== undefined) {
        const callback = pending.get(first);
        pending.delete(first);
        callback(message);
      }
    }
  });
  port.onDisconnect.addListener(() => {
    const error = chrome.runtime.lastError?.message || "Native host disconnected.";
    nativePort = null;
    for (const callback of pending.values())
      callback({ ok: false, message: error });
    pending.clear();
  });
  return port;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "pocketweb-submit") return;
  const phrase = String(message.text || "").trim();
  if (!phrase) {
    sendResponse({ ok: false, message: "Chrome sent an empty transcript." });
    return;
  }
  const id = nextId++;
  pending.set(id, sendResponse);
  try {
    getNativePort().postMessage({ text: phrase });
  } catch (error) {
    pending.delete(id);
    nativePort = null;
    sendResponse({ ok: false, message: error?.message || "Could not connect to PocketWebVoice." });
  }
  return true;
});
