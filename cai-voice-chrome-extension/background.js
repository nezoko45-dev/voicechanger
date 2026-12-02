chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "poll-pocket-tts") return;
  fetch("http://127.0.0.1:8788/tts/next", {cache:"no-store"})
    .then(async response => {
      if (!response.ok) throw new Error("Local bridge returned HTTP " + response.status);
      return response.json();
    })
    .then(sendResponse)
    .catch(error => sendResponse({ok:false, available:false, error:String(error)}));
  return true;
});