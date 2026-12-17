(() => {
  if (window.__pocketWebChromeSpeechOnly) return;
  window.__pocketWebChromeSpeechOnly = true;

  let listening = false;
  let busy = false;
  let recognition = null;
  let transcript = "";
  let restartTimer = 0;
  let retry = 0;

  const panel = document.createElement("div");
  Object.assign(panel.style, {
    position: "fixed", right: "12px", bottom: "12px", zIndex: "2147483647",
    padding: "11px 13px", borderRadius: "10px", background: "#17243b",
    color: "#fff", font: "13px system-ui", boxShadow: "0 2px 12px #0008"
  });
  panel.innerHTML = '<b style="font-size:14px">PocketWebTools Voice Bridge</b><div style="font-size:11px;opacity:.8;margin-top:3px">Chrome mic → this page’s cloned voice</div><div id="pww-status" style="margin:9px 0">Ready — load a reference voice first</div><button id="pww-start" type="button">🎙 Start</button> <button id="pww-stop" type="button" disabled>Stop</button>';
  (document.documentElement || document).appendChild(panel);

  const status = panel.querySelector("#pww-status");
  const startButton = panel.querySelector("#pww-start");
  const stopButton = panel.querySelector("#pww-stop");
  const say = message => { status.textContent = message; };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  function restart(delay) {
    if (!listening || busy) return;
    clearTimeout(restartTimer);
    restartTimer = setTimeout(startRecognition, delay ?? Math.min(5000, 500 * Math.pow(1.7, retry++)));
  }

  async function sendPhrase(phrase) {
    busy = true;
    say("Putting recognized text into the TTS field…");
    try {
      // Use the page DOM directly. Never send keyboard focus to Chrome's address bar.
      const visible = element => !!element && element.getClientRects().length > 0;
      const field = [...document.querySelectorAll("textarea")]
        .find(el => visible(el) &&
          (el.placeholder || "").toLowerCase().includes("type or paste the text you want spoken"));
      if (!field) throw new Error("The PocketWebTools TTS textarea was not found. Make sure the voice-cloning page is loaded.");
      field.focus({ preventScroll: false });
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (setter) setter.call(field, phrase);
      else field.value = phrase;
      field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: phrase }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(300);
      if (field.value.trim() !== phrase.trim()) throw new Error("The TTS field did not accept the recognized text.");
      say("Text entered. Starting Generate Speech…");
      const generate = [...document.querySelectorAll("button")]
        .find(el => visible(el) && /generate\s*speech/i.test((el.innerText || el.getAttribute("aria-label") || "").trim()));
      if (!generate) throw new Error("Generate Speech button not found.");
      if (generate.disabled) throw new Error("Generate Speech is disabled. Check the reference voice and permission checkbox.");
      const generateContext = generate.ownerDocument;
      const generateBottom = generate.getBoundingClientRect().bottom;
      // Snapshot the current player state before generation. A result is eligible only
      // if its Play control is newly created OR the page's audio source changes.
      const beforePlayerState = snapshotPlayerState();
      generate.click();
      say("Speech generating… waiting for the newest audio result.");
      const resultButton = await waitForResultButton(180000, generateBottom, generateContext, beforePlayerState);
      if (!resultButton) throw new Error("Speech generation finished or timed out, but the Result button did not appear.");
      resultButton.click();
      // Generation is complete and the new result has been started. Clear only the
      // text composer; the generated audio is already held by PocketWebTools' player.
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (setter) setter.call(field, "");
      else field.value = "";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
      say("Generated audio playing. Text field cleared; restarting microphone…");
    } catch (error) {
      say("TTS field error: " + (error?.message || String(error)));
    } finally {
      busy = false;
      if (listening) restart(900);
    }
  }

  // Multi-beam DOM search: scan the main page, same-origin frames, and open shadow roots.
  function scanDocuments(rootDoc = document, docs = [], seen = new Set()) {
    if (!rootDoc || seen.has(rootDoc)) return docs;
    seen.add(rootDoc);
    docs.push(rootDoc);
    for (const frame of rootDoc.querySelectorAll("iframe,frame")) {
      try {
        const childDoc = frame.contentDocument;
        if (childDoc) scanDocuments(childDoc, docs, seen);
      } catch {}
    }
    for (const host of rootDoc.querySelectorAll("*")) {
      if (host.shadowRoot) {
        for (const el of host.shadowRoot.querySelectorAll("iframe,frame")) {
          try { if (el.contentDocument) scanDocuments(el.contentDocument, docs, seen); } catch {}
        }
      }
    }
    return docs;
  }

  function deepElements(root, selector, output = []) {
    try {
      output.push(...root.querySelectorAll(selector));
      for (const el of root.querySelectorAll("*")) {
        if (el.shadowRoot) deepElements(el.shadowRoot, selector, output);
      }
    } catch {}
    return output;
  }

  function resultLabel(el) {
    return [el.innerText, el.getAttribute?.("aria-label"), el.getAttribute?.("title"),
      el.getAttribute?.("data-testid"), el.textContent, el.value]
      .filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  }

  function isVisibleAndEnabled(el) {
    if (!el || !el.getClientRects?.().length || el.disabled ||
        el.getAttribute?.("aria-disabled") === "true") return false;
    const style = el.ownerDocument.defaultView.getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity || 1) > 0;
  }

  function collectPlayButtons() {
    const output = [];
    for (const doc of scanDocuments()) {
      const candidates = deepElements(doc,
        'button,a,[role="button"],[role="tab"],[onclick],[tabindex],svg');
      for (const el of candidates) {
        if (!isVisibleAndEnabled(el)) continue;
        const svg = el.matches("svg") ? el : el.querySelector?.("svg");
        if (!svg) continue;
        const paths = [...svg.querySelectorAll("path")];
        const pathData = paths.map(p => p.getAttribute("d") || "").join(" ");
        const label = resultLabel(el);
        const triangle = /M5\.25\s+5\.653/.test(pathData) ||
          /M\s*5\.25\s*5\.653/.test(pathData);
        const playWord = /play|result|audio|listen/i.test(label);
        if (triangle || playWord) {
          const control = el.matches("svg") ? (el.closest("button,[role=button],a") || el) : el;
          if (isVisibleAndEnabled(control))
            output.push({ el: control, doc, top: control.getBoundingClientRect().top,
              triangle, playWord, label, pathData });
        }
      }
    }
    return output;
  }

  function audioSignature(doc) {
    return deepElements(doc, "audio,source")
      .map(el => [
        el.tagName,
        el.getAttribute("src") || "",
        el.currentSrc || "",
        el.getAttribute("data-src") || ""
      ].join("|")).join(";");
  }

  function snapshotPlayerState() {
    const docs = scanDocuments();
    return {
      buttons: new Set(collectPlayButtons().map(item => item.el)),
      audio: new Map(docs.map(doc => [doc, audioSignature(doc)]))
    };
  }

  function findResultControl(minTop = -Infinity, sourceDoc = document, before = { buttons: new Set(), audio: new Map() }) {
    const all = collectPlayButtons();
    const isNewest = item => {
      // A freshly inserted Play control is the strongest signal.
      if (!before.buttons.has(item.el)) return true;
      // Some pages reuse the same player button; accept it only if its audio source changed.
      return before.audio.get(item.doc) !== audioSignature(item.doc);
    };

    // Exact PocketWebTools player, but only when it belongs to this generation cycle.
    let found = all.filter(item =>
      item.el.tagName === "BUTTON" &&
      item.el.getAttribute("aria-label") === "Play" &&
      item.el.classList.contains("bg-accent") &&
      item.triangle &&
      item.doc === sourceDoc &&
      item.top > minTop &&
      isNewest(item)
    ).at(-1);
    if (found) return found.el;

    // Other newly-created play controls are allowed; existing/older results are never clicked.
    found = all.filter(item => item.triangle && isNewest(item)).at(-1);
    if (found) return found.el;

    // Accessible Result labels are also accepted only if the control is newly created.
    const docs = scanDocuments();
    for (const doc of docs) {
      const candidates = deepElements(doc,
        'button,a,[role="button"],[role="tab"],input[type="button"],input[type="submit"],[onclick],[tabindex]');
      found = candidates.find(el => isVisibleAndEnabled(el) &&
        /^(view\s+|show\s+|open\s+)?result(?:s)?$/i.test(resultLabel(el)) &&
        !before.buttons.has(el));
      if (found) return found;
    }
    return null;
  }

  async function waitForResultButton(timeoutMs, minTop = -Infinity, sourceDoc = document, before = { buttons: new Set(), audio: new Map() }) {
    const deadline = Date.now() + timeoutMs;
    let lastDebug = "";
    while (Date.now() < deadline) {
      const result = findResultControl(minTop, sourceDoc, before);
      if (result) return result;
      const debug = collectPlayButtons().map(item =>
        (item.triangle ? "triangle" : "icon") + ":" + (item.label || item.el.tagName) +
        "@" + Math.round(item.top)
      ).slice(0, 12).join(" | ");
      if (debug && debug !== lastDebug) {
        lastDebug = debug;
        say("Waiting for newest result only: " + debug.slice(0, 150));
      }
      await wait(500);
    }
    return null;
  }

  function startRecognition() {
    if (!listening || busy || recognition) return;
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      say("Chrome Speech Recognition is unavailable. Use current Google Chrome.");
      return;
    }
    let session;
    transcript = "";
    try {
      session = new SpeechRecognition();
      recognition = session;
      session.lang = "en-US";
      session.continuous = false;
      session.interimResults = true;
      session.maxAlternatives = 1;
      session.onstart = () => { retry = 0; say("Listening — speak a sentence…"); };
      session.onresult = event => {
        let interim = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const words = result[0].transcript.trim();
          if (result.isFinal && words) transcript += (transcript ? " " : "") + words;
          else if (words) interim = words;
        }
        if (interim) say("Hearing: " + interim);
      };
      session.onerror = event => {
        if (event.error !== "no-speech" && event.error !== "aborted")
          say("Chrome microphone: " + event.error + " — retrying…");
      };
      session.onend = () => {
        if (recognition === session) recognition = null;
        const phrase = transcript.trim();
        transcript = "";
        if (!listening || busy) return;
        if (phrase) sendPhrase(phrase);
        else restart();
      };
      session.start();
    } catch (error) {
      if (recognition === session) recognition = null;
      say("Could not start Chrome recognition: " + error.message);
      restart();
    }
  }

  startButton.addEventListener("click", () => {
    listening = true;
    startButton.disabled = true;
    stopButton.disabled = false;
    startRecognition();
  });

  stopButton.addEventListener("click", () => {
    listening = false;
    busy = false;
    clearTimeout(restartTimer);
    const active = recognition;
    recognition = null;
    try { active?.stop(); } catch {}
    startButton.disabled = false;
    stopButton.disabled = true;
    say("Stopped.");
  });

  say("PocketWebTools is ready. Click Start and speak a sentence.");
})();