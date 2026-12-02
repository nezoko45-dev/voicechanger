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
  panel.innerHTML = '<b>Chrome Speech Dictation</b><div id="pww-status" style="margin:7px 0">Ready</div><button id="pww-start">🎙 Start dictation</button> <button id="pww-stop" disabled>Stop</button>';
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
      const generateBottom = generate.getBoundingClientRect().bottom;
      generate.click();
      say("Speech generating… waiting for the generated audio play control.");
      const resultButton = await waitForResultButton(180000, generateBottom);
      if (!resultButton) throw new Error("Speech generation finished or timed out, but the Result button did not appear.");
      resultButton.click();
      say("Result button clicked. Restarting Chrome microphone…");
    } catch (error) {
      say("TTS field error: " + (error?.message || String(error)));
    } finally {
      busy = false;
      if (listening) restart(900);
    }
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
    return [
      el.innerText,
      el.getAttribute?.("aria-label"),
      el.getAttribute?.("title"),
      el.getAttribute?.("data-testid"),
      el.textContent,
      el.value
    ].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  }

  function isVisibleAndEnabled(el) {
    if (!el || !el.getClientRects?.().length) return false;
    if (el.disabled || el.getAttribute?.("aria-disabled") === "true") return false;
    const style = getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity || 1) > 0;
  }

  function findResultControl(minTop = -Infinity) {
    // PocketWebTools' generated-result play button uses this exact SVG play-triangle path.
    // Restrict it to controls below Generate Speech so the reference-voice player is not clicked.
    const playPathPrefix = "M5.25 5.653c0-.856.917-1.398 1.667-.986";
    const playButton = deepElements(document, "button").find(el =>
      isVisibleAndEnabled(el) &&
      el.getBoundingClientRect().top > minTop &&
      [...el.querySelectorAll("svg path")].some(path =>
        (path.getAttribute("d") || "").startsWith(playPathPrefix)
      )
    );
    if (playButton) return playButton;

    const selector = 'button,a,[role="button"],[role="tab"],input[type="button"],input[type="submit"],[onclick],[tabindex]';
    const candidates = deepElements(document, selector);
    const exact = candidates.find(el =>
      isVisibleAndEnabled(el) &&
      /^(view\s+|show\s+|open\s+)?result(?:s)?$/i.test(resultLabel(el))
    );
    if (exact) return exact;

    // Some UI frameworks put the visible "Result" label inside a non-semantic wrapper.
    const labels = deepElements(document, "*").filter(el =>
      isVisibleAndEnabled(el) &&
      (el.children.length === 0 || el.childElementCount === 0) &&
      /^(view\s+|show\s+|open\s+)?result(?:s)?$/i.test((el.textContent || "").replace(/\s+/g, " ").trim())
    );
    for (const label of labels) {
      let parent = label;
      for (let depth = 0; depth < 5 && parent; depth++, parent = parent.parentElement) {
        if (!parent) break;
        const role = parent.getAttribute?.("role");
        const tag = parent.tagName?.toLowerCase();
        const clickable = ["button", "a"].includes(tag) || role === "button" || role === "tab" ||
          parent.hasAttribute?.("onclick") || parent.hasAttribute?.("tabindex");
        if (clickable && isVisibleAndEnabled(parent)) return parent;
      }
    }
    return null;
  }

  async function waitForResultButton(timeoutMs, minTop = -Infinity) {
    const deadline = Date.now() + timeoutMs;
    let lastDebug = "";
    while (Date.now() < deadline) {
      const result = findResultControl(minTop);
      if (result) return result;
      const visibleLabels = deepElements(document, 'button,a,[role="button"],[role="tab"]')
        .filter(isVisibleAndEnabled)
        .map(resultLabel)
        .filter(Boolean)
        .slice(-30);
      const debug = visibleLabels.join(" | ");
      if (debug && debug !== lastDebug) {
        lastDebug = debug;
        say("Waiting for Result… visible controls: " + debug.slice(0, 180));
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

  say("Click Start dictation. Chrome will ask for microphone permission.");
})();