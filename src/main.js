const $ = id => document.getElementById(id);
const clean = value => String(value || "").trim().replace(/\\s+/g, " ");
let recognition = null;
let listening = false;
let restartTimer = null;

function log(message) {
  const panel = $("log");
  panel.textContent += "\\n" + message;
  panel.scrollTop = panel.scrollHeight;
}

function setStatus(message, active = false) {
  $("status").textContent = message;
  $("micBadge").textContent = active ? "Listening" : "Stopped";
  $("micBadge").classList.toggle("ready", active);
  $("startMic").disabled = active;
  $("stopMic").disabled = !active;
}

function createRecognition() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    setStatus("Speech Recognition is unavailable. Open this page in Google Chrome on desktop.");
    log("ERROR: SpeechRecognition / webkitSpeechRecognition is not supported.");
    $("startMic").disabled = true;
    return null;
  }

  const instance = new SpeechRecognition();
  instance.lang = "en-US";
  instance.continuous = true;
  instance.interimResults = true;
  instance.maxAlternatives = 1;

  instance.onstart = () => {
    if (!listening) return;
    setStatus("Listening. Speak now — your words should appear below.", true);
    log("Recognition started.");
  };

  instance.onresult = event => {
    let interim = "";
    let finalText = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      const phrase = clean(result[0]?.transcript);
      if (!phrase) continue;
      if (result.isFinal) finalText += phrase + " ";
      else interim += phrase + " ";
    }

    if (finalText) {
      const existing = $("transcript").value.trim();
      $("transcript").value = existing ? existing + " " + clean(finalText) : clean(finalText);
      $("transcript").scrollTop = $("transcript").scrollHeight;
      log("Final: " + clean(finalText));
    }
    $("interim").textContent = clean(interim) ? "Hearing: " + clean(interim) : "";
  };

  instance.onerror = event => {
    log("Recognition error: " + event.error);
    if (event.error === "not-allowed" || event.error === "service-not-allowed") {
      listening = false;
      clearTimeout(restartTimer);
      setStatus("Microphone permission was blocked. Allow microphone access for this site in Chrome, then try again.");
    } else if (event.error === "audio-capture") {
      listening = false;
      setStatus("Chrome could not access a microphone. Check that Windows has a microphone selected and available.");
    } else if (event.error !== "no-speech" && event.error !== "aborted") {
      setStatus("Chrome dictation error: " + event.error + ". See Diagnostics.");
    }
  };

  instance.onend = () => {
    log("Recognition session ended.");
    if (!listening) return;
    clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
      if (!listening) return;
      try {
        instance.start();
      } catch (error) {
        log("Restart attempt: " + error.message);
      }
    }, 250);
  };

  return instance;
}

function startDictation() {
  if (listening) return;
  if (!recognition) recognition = createRecognition();
  if (!recognition) return;
  listening = true;
  $("interim").textContent = "";
  setStatus("Starting Chrome Speech Recognition…", true);
  try {
    recognition.start();
    log("Start requested.");
  } catch (error) {
    listening = false;
    setStatus("Could not start dictation: " + error.message);
    log("Start error: " + (error.stack || error));
  }
}

function stopDictation() {
  listening = false;
  clearTimeout(restartTimer);
  if (recognition) {
    try { recognition.stop(); } catch (error) { log("Stop: " + error.message); }
  }
  $("interim").textContent = "";
  setStatus("Dictation stopped.");
  log("Stop requested.");
}

$("startMic").addEventListener("click", startDictation);
$("stopMic").addEventListener("click", stopDictation);
$("clearText").addEventListener("click", () => {
  $("transcript").value = "";
  $("interim").textContent = "";
  log("Transcript cleared.");
});

window.addEventListener("beforeunload", () => {
  listening = false;
  clearTimeout(restartTimer);
  try { recognition?.abort(); } catch {}
});

log("Ready. No external models or audio engines are loaded.");
