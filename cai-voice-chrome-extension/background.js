chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "pocketweb-submit") return;
  const text = String(message.text || "").trim();
  if (!text) {
    sendResponse({ ok: false, message: "Chrome sent an empty transcript." });
    return;
  }
  chrome.runtime.sendNativeMessage("com.pocketweb.voice", { text }, response => {
    const error = chrome.runtime.lastError;
    if (error) sendResponse({ ok: false, message: error.message });
    else sendResponse(response || { ok: false, message: "Native host returned no response." });
  });
  return true;
});