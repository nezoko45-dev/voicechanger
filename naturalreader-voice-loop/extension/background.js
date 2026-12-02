// Sends a real browser-level Space key event to the NaturalReader tab via CDP.
// This targets the tab directly and does not activate or foreground its Chrome window.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "NR_BACKGROUND_SPACE") return;
  const tabId = sender.tab?.id;
  if (typeof tabId !== "number") {
    sendResponse({ ok: false, error: "Could not identify the NaturalReader tab." });
    return;
  }

  (async () => {
    let attachedHere = false;
    try {
      await chrome.debugger.attach({ tabId }, "1.3");
      attachedHere = true;
      await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
        type: "keyDown",
        key: " ",
        code: "Space",
        windowsVirtualKeyCode: 32,
        nativeVirtualKeyCode: 32
      });
      await new Promise(resolve => setTimeout(resolve, 90));
      await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
        type: "keyUp",
        key: " ",
        code: "Space",
        windowsVirtualKeyCode: 32,
        nativeVirtualKeyCode: 32
      });
      sendResponse({ ok: true });
    } catch (error) {
      sendResponse({
        ok: false,
        error: error?.message || String(error)
      });
    } finally {
      if (attachedHere) {
        try { await chrome.debugger.detach({ tabId }); } catch {}
      }
    }
  })();
  return true;
});