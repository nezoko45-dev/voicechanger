chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "watchdog") return;
  const path = String(message.path || "");
  const allowed = ["/watchdog/open", "/watchdog/show", "/watchdog/minimize", "/watchdog/status", "/uia/dump"];
  if (!allowed.includes(path)) {
    sendResponse({ok:false,error:"Unsupported watchdog request"});
    return;
  }
  fetch("http://127.0.0.1:8788" + path, {
    method: path === "/uia/dump" || path === "/watchdog/status" ? "GET" : "POST",
    cache: "no-store",
    headers: {"Content-Type":"application/json"},
    body: path === "/uia/dump" || path === "/watchdog/status" ? undefined : JSON.stringify(message.body || {})
  })
    .then(async response => {
      const data = await response.json();
      if (!response.ok || data.ok === false) throw new Error(data.error || "Watchdog returned HTTP " + response.status);
      return data;
    })
    .then(sendResponse)
    .catch(error => sendResponse({ok:false,error:String(error)}));
  return true;
});