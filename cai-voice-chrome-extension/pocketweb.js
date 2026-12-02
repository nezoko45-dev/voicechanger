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
      generate.click();
      say("Speech generating… waiting for the Result button.");
      const resultButton = await waitForResultButton(180000);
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

  async function waitForResultButton(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const buttons = [...document.querySelectorAll("button")];
      const result = buttons.find(el => {
        if (!el.getClientRects().length || el.disabled) return false;
        const label = [
          el.innerText,
          el.getAttribute("aria-label"),
          el.getAttribute("title"),
          el.textContent
        ].filter(Boolean).join(" ").trim();
        return /^result$/i.test(label) || /\\bresult\\b/i.test(label);
      });
      if (result) return result;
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