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

  function sendPhrase(phrase) {
    busy = true;
    say("Sending recognized sentence to PocketWebVoice…");
    chrome.runtime.sendMessage({ type: "pocketweb-submit", text: phrase }, response => {
      const error = chrome.runtime.lastError;
      if (error) say("EXE connection error: " + error.message + ". Open PocketWebVoice and install Chrome connection.");
      else if (!response?.ok) say("Automation error: " + (response?.message || "No response from EXE."));
      else say("Speech generated. Restarting Chrome microphone…");
      busy = false;
      if (listening) restart(600);
    });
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