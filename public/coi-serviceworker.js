/* Minimal cross-origin-isolation service worker for threaded WASM where supported. */
if (!crossOriginIsolated && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("./coi-serviceworker.js").then(() => {
    if (!window.sessionStorage.getItem("coi-reloaded")) {
      window.sessionStorage.setItem("coi-reloaded", "1");
      window.location.reload();
    }
  }).catch(error => console.warn("COI service worker registration failed:", error));
}
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", event => {
  if (event.request.cache === "only-if-cached" && event.request.mode !== "same-origin") return;
  event.respondWith((async () => {
    const response = await fetch(event.request);
    const headers = new Headers(response.headers);
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  })());
});