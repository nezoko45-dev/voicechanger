chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "poll-pocket-tts" && message?.type !== "post-pocket-tts") return;
  const path = message.type === "poll-pocket-tts" ? "/tts/next" : message.path;
  fetch("http://127.0.0.1:8788" + path, {
    method: message.type === "poll-pocket-tts" ? "GET" : "POST",
    cache:"no-store",
    headers: message.type === "poll-pocket-tts" ? {} : {"Content-Type":"application/json"},
    body: message.type === "poll-pocket-tts" ? undefined : JSON.stringify(message.body || {})
  })
    .then(async response => {
      if (!response.ok) throw new Error("Local bridge returned HTTP " + response.status);
      return response.json();
    })
    .then(sendResponse)
    .catch(error => sendResponse({ok:false, available:false, error:String(error)}));
  return true;
});