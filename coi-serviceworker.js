/*! VoiceChanger COOP/COEP service worker bootstrap.
 * Uses a service worker to add cross-origin isolation headers on GitHub Pages.
 */
if (typeof window === "undefined") {
  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

  self.addEventListener("fetch", event => {
    const request = event.request;
    if (request.cache === "only-if-cached" && request.mode !== "same-origin") return;
    event.respondWith(fetch(request).then(response => {
      if (response.status === 0) return response;
      const headers = new Headers(response.headers);
      headers.set("Cross-Origin-Opener-Policy", "same-origin");
      headers.set("Cross-Origin-Embedder-Policy", "credentialless");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers
      });
    }));
  });
} else {
  (async () => {
    const log = (...args) => console.info("[VoiceChanger isolation]", ...args);
    if (window.crossOriginIsolated) {
      log("Already cross-origin isolated.");
      return;
    }
    if (!window.isSecureContext || !("serviceWorker" in navigator)) {
      console.error("[VoiceChanger isolation] HTTPS and service-worker support are required.");
      return;
    }

    const reloadKey = "voicechanger-coi-reloaded";
    const alreadyReloaded = sessionStorage.getItem(reloadKey) === "1";
    sessionStorage.removeItem(reloadKey);

    try {
      const scriptUrl = document.currentScript && document.currentScript.src;
      if (!scriptUrl) throw new Error("Could not determine the service-worker script URL.");

      const registration = await navigator.serviceWorker.register(scriptUrl);
      log("Registered:", registration.scope);
      await navigator.serviceWorker.ready;

      if (!navigator.serviceWorker.controller) {
        await new Promise((resolve, reject) => {
          const timeout = window.setTimeout(() => {
            navigator.serviceWorker.removeEventListener("controllerchange", onChange);
            reject(new Error("Service worker became ready but did not take control of this page."));
          }, 15000);
          const onChange = () => {
            if (!navigator.serviceWorker.controller) return;
            window.clearTimeout(timeout);
            navigator.serviceWorker.removeEventListener("controllerchange", onChange);
            resolve();
          };
          navigator.serviceWorker.addEventListener("controllerchange", onChange);
          if (navigator.serviceWorker.controller) onChange();
        });
      }

      if (!navigator.serviceWorker.controller) throw new Error("No service worker controller after activation.");

      if (!alreadyReloaded) {
        sessionStorage.setItem(reloadKey, "1");
        log("Service worker controls this page. Reloading once to apply COOP/COEP headers.");
        window.location.reload();
      } else {
        log("Service worker controls the reloaded page. Checking isolation policy...");
        window.setTimeout(() => {
          log("crossOriginIsolated =", window.crossOriginIsolated,
              "| SharedArrayBuffer =", typeof SharedArrayBuffer);
        }, 0);
      }
    } catch (error) {
      console.error("[VoiceChanger isolation] Setup failed:", error);
    }
  })();
}
