/*! coi-serviceworker v0.1.7 - Guido Zuidhof and contributors, licensed under MIT */
let coepCredentialless = false;
if (typeof window === 'undefined') {
    self.addEventListener("install", () => self.skipWaiting());
    self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
    self.addEventListener("message", (ev) => {
        if (!ev.data) return;
        if (ev.data.type === "deregister") {
            self.registration.unregister().then(() => self.clients.matchAll()).then(clients => clients.forEach(client => client.navigate(client.url)));
        } else if (ev.data.type === "coepCredentialless") {
            coepCredentialless = ev.data.value;
        }
    });
    self.addEventListener("fetch", event => {
        const r = event.request;
        if (r.cache === "only-if-cached" && r.mode !== "same-origin") return;
        const request = coepCredentialless && r.mode === "no-cors" ? new Request(r, { credentials: "omit" }) : r;
        event.respondWith(fetch(request).then(response => {
            if (response.status === 0) return response;
            const headers = new Headers(response.headers);
            headers.set("Cross-Origin-Embedder-Policy", coepCredentialless ? "credentialless" : "require-corp");
            if (!coepCredentialless) headers.set("Cross-Origin-Resource-Policy", "cross-origin");
            headers.set("Cross-Origin-Opener-Policy", "same-origin");
            return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
        }).catch(error => console.error(error)));
    });
} else {
    (() => {
        const reloaded = window.sessionStorage.getItem("coiReloadedBySelf");
        window.sessionStorage.removeItem("coiReloadedBySelf");
        const degrading = reloaded === "coepdegrade";
        const coi = { shouldRegister: () => !reloaded, shouldDeregister: () => false, coepCredentialless: () => true, coepDegrade: () => true, doReload: () => window.location.reload(), quiet: false, ...window.coi };
        const n = navigator, controlling = n.serviceWorker && n.serviceWorker.controller;
        if (controlling && !window.crossOriginIsolated) window.sessionStorage.setItem("coiCoepHasFailed", "true");
        const failed = window.sessionStorage.getItem("coiCoepHasFailed");
        if (controlling) {
            const degrade = coi.coepDegrade() && !(degrading || window.crossOriginIsolated);
            n.serviceWorker.controller.postMessage({ type: "coepCredentialless", value: degrade || failed && coi.coepDegrade() ? false : coi.coepCredentialless() });
            if (degrade) { window.sessionStorage.setItem("coiReloadedBySelf", "coepdegrade"); coi.doReload(); }
            if (coi.shouldDeregister()) n.serviceWorker.controller.postMessage({ type: "deregister" });
        }
        if (window.crossOriginIsolated !== false || !coi.shouldRegister()) return;
        if (!window.isSecureContext || !n.serviceWorker) { console.error("COOP/COEP service worker unavailable in this browser context."); return; }
        n.serviceWorker.register(document.currentScript.src).then(registration => {
            console.log("COOP/COEP service worker registered", registration.scope);
            registration.addEventListener("updatefound", () => { window.sessionStorage.setItem("coiReloadedBySelf", "updatefound"); coi.doReload(); });
            if (registration.active && !n.serviceWorker.controller) { window.sessionStorage.setItem("coiReloadedBySelf", "notcontrolling"); coi.doReload(); }
        }, error => console.error("COOP/COEP service worker registration failed:", error));
    })();
}
