const $ = id => document.getElementById(id);
const api = window.pocketMorph;
let recognition = null;
let shouldListen = false;
let speaking = false;
let voiceReady = false;
let pending = "";
let debounce = null;
let currentUrl = null;

function setStatus(message) { $("status").textContent = message; }

function makeWav(samplesBuffer, sampleRate) {
  const samples = new Float32Array(samplesBuffer.buffer, samplesBuffer.byteOffset, samplesBuffer.byteLength / 4);
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const write = (offset, value) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 32768 : s * 32767, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

async function refreshStatus() {
  const state = await api.status();
  if (!state.modelReady) {
    setStatus("Pocket TTS model missing. Close the app and run SETUP-VOICE-ENGINE.bat.");
    $("start").disabled = true;
    return;
  }
  setStatus(state.engineLoaded ? "Pocket TTS engine loaded." : "Pocket TTS model found. Load a voice WAV to begin.");
  $("start").disabled = !voiceReady;
}

$("upload").onclick = async () => {
  const file = $("voice").files[0];
  if (!file) { setStatus("Choose a WAV file first."); return; }
  if (!file.name.toLowerCase().endsWith(".wav")) { setStatus("Please choose a WAV file."); return; }
  try {
    setStatus("Loading voice reference…");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = await api.loadVoice(bytes);
    voiceReady = true;
    $("voiceStatus").textContent = "Voice loaded: " + file.name + " · " + result.duration.toFixed(1) + " seconds";
    $("start").disabled = false;
    setStatus("Voice reference ready. Pocket TTS will clone this speaker.");
  } catch (error) { setStatus(error.message); }
};

async function outputs() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach(track => track.stop());
  } catch (_) {}
  const devices = await navigator.mediaDevices.enumerateDevices();
  const output = devices.filter(d => d.kind === "audiooutput");
  $("output").innerHTML = output.map((d, i) => {
    const label = d.label || ("Audio output " + (i + 1));
    const safe = label.replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
    return '<option value="' + d.deviceId + '">' + safe + "</option>";
  }).join("");
}

async function playSamples(result) {
  const blob = makeWav(result.samples, result.sampleRate);
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = URL.createObjectURL(blob);
  const player = $("player");
  player.pause();
  player.src = currentUrl;
  const deviceId = $("output").value;
  if (deviceId && player.setSinkId) await player.setSinkId(deviceId);
  await player.play();
  await new Promise((resolve, reject) => {
    player.onended = resolve;
    player.onerror = () => reject(new Error("Audio playback failed."));
  });
}

async function speak(text) {
  if (!voiceReady) { setStatus("Load your WAV voice reference first."); return; }
  if (!text.trim()) return;
  speaking = true;
  if (recognition) { try { recognition.stop(); } catch (_) {} }
  setStatus("Generating speech with Pocket TTS…");
  try {
    const result = await api.synthesize(text);
    setStatus("Playing your cloned voice…");
    await playSamples(result);
    $("transcript").textContent = "";
    $("typed").value = "";
    setStatus("Ready for the next sentence.");
  } catch (error) {
    setStatus("Pocket TTS error: " + error.message);
  } finally {
    speaking = false;
    if (shouldListen) startRecognition();
  }
}

function queueFinal(text) {
  pending = (pending + " " + text).trim();
  $("transcript").textContent = pending;
  clearTimeout(debounce);
  debounce = setTimeout(() => {
    const phrase = pending.trim();
    pending = "";
    if (phrase) speak(phrase);
  }, 850);
}

function startRecognition() {
  if (!shouldListen || speaking || !recognition) return;
  try { recognition.start(); } catch (_) {}
}

function setupRecognition() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    setStatus("Speech recognition is unavailable in this Electron build. Use the typed text box.");
    return false;
  }
  recognition = new SpeechRecognition();
  recognition.lang = "en-US";
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.onresult = event => {
    let interim = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      if (result.isFinal) queueFinal(result[0].transcript);
      else interim += result[0].transcript;
    }
    if (interim && !pending) $("transcript").textContent = interim;
  };
  recognition.onerror = event => {
    if (event.error !== "no-speech" && event.error !== "aborted") setStatus("Dictation: " + event.error + ". Check microphone and internet access.");
  };
  recognition.onend = () => {
    if (shouldListen && !speaking) setTimeout(startRecognition, 350);
  };
  return true;
}

$("start").onclick = () => {
  if (!setupRecognition()) return;
  shouldListen = true;
  $("start").disabled = true;
  $("stop").disabled = false;
  setStatus("Listening. Speak a sentence; Pocket TTS will speak it after you pause.");
  startRecognition();
};

$("stop").onclick = () => {
  shouldListen = false;
  clearTimeout(debounce);
  pending = "";
  if (recognition) { try { recognition.stop(); } catch (_) {} }
  $("start").disabled = !voiceReady;
  $("stop").disabled = true;
  setStatus("Dictation stopped.");
};

$("speak").onclick = () => speak($("typed").value);
$("output").addEventListener("change", async () => {
  const player = $("player");
  if (player.setSinkId && $("output").value) {
    try { await player.setSinkId($("output").value); } catch (error) { setStatus(error.message); }
  }
});

(async () => {
  try {
    await outputs();
    await refreshStatus();
  } catch (error) { setStatus(error.message); }
  navigator.mediaDevices?.addEventListener?.("devicechange", outputs);
})();