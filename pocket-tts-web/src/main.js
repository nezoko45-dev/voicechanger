import { PocketTTS, StreamingPlayer, chunksToWavBlob, resampleLinear } from "pocket-tts-js";

const $ = (id) => document.getElementById(id);
const log = (message) => { $("log").textContent += "\n" + message; $("log").scrollTop = $("log").scrollHeight; };
const setStatus = (id, message) => { $(id).textContent = message; };
const setBadge = (id, message, ready = false) => { $(id).textContent = message; $(id).classList.toggle("ready", ready); };

const VOSK_MODEL_URL = "https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz";
let tts = null, voskModel = null, recognizer = null, voiceRef = null, lastAudioUrl = null, streamPlayer = null;
let micStream = null, audioContext = null, sourceNode = null, processorNode = null;
let wantedListening = false, isSpeaking = false, isRecordingReference = false, referenceRecorder = null;
let referenceChunks = [];

function progress(label, pct) {
  $("progressLabel").textContent = label;
  $("progressPct").textContent = pct == null ? "…" : Math.round(pct) + "%";
  if (pct != null) $("progressBar").style.width = Math.max(0, Math.min(100, pct)) + "%";
}
function enableControls() {
  const ready = !!tts && !!voskModel;
  $("voiceFile").disabled = !ready;
  $("recordVoice").disabled = !ready;
  $("textInput").disabled = !ready || !voiceRef;
  $("speakText").disabled = !ready || !voiceRef;
  $("startListening").disabled = !ready || !voiceRef || wantedListening;
  $("stopListening").disabled = !wantedListening;
}
function cleanText(text) { return String(text || "").trim().replace(/\s+/g, " "); }

async function loadEngines() {
  $("loadEngines").disabled = true;
  $("progressBar").style.width = "0%";
  try {
    progress("Loading Pocket TTS model…", 0);
    tts = new PocketTTS({ language: "english_2026-04", quantized: true, voiceCloning: true, cache: true });
    await tts.load((info) => {
      if (info.type === "progress" && info.total) {
        const pct = info.loaded / info.total * 100;
        progress(info.label + (info.fromCache ? " (cached)" : ""), pct);
      } else if (info.status) {
        progress(info.status, null);
      }
    });
    setStatus("engineStatus", "Pocket TTS ready. Loading Vosk speech recognition…");
    setBadge("engineBadge", "TTS ready · Vosk loading");
    progress("Loading Vosk English model (~40 MB)…", null);
    if (!window.Vosk) throw new Error("Vosk library did not load. Check your connection and reload.");
    voskModel = await window.Vosk.createModel(VOSK_MODEL_URL);
    setBadge("engineBadge", "Both engines ready", true);
    setStatus("engineStatus", "Both engines are ready. Add a reference voice to continue.");
    progress("Models ready — cached TTS assets will be reused", 100);
    log("Pocket TTS and Vosk models loaded successfully.");
  } catch (error) {
    log("Engine load failed: " + error.message);
    setStatus("engineStatus", "Load failed: " + error.message);
    setBadge("engineBadge", "Load error");
    progress("Load failed", null);
    if (tts) { tts.destroy(); tts = null; }
    if (voskModel) { voskModel.terminate(); voskModel = null; }
  } finally {
    $("loadEngines").disabled = false;
    enableControls();
  }
}
$("loadEngines").addEventListener("click", loadEngines);

async function cloneReference(file) {
  if (!file || !tts) return;
  setStatus("voiceStatus", "Checking recording…");
  try {
    const buffer = await file.arrayBuffer();
    const context = new AudioContext();
    const decoded = await context.decodeAudioData(buffer);
    const duration = decoded.duration;
    if (duration < 3 || duration > 10) throw new Error("Reference audio must be between 3 and 10 seconds. This clip is " + duration.toFixed(1) + " seconds.");
    const mono = new Float32Array(decoded.length);
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const data = decoded.getChannelData(channel);
      for (let i = 0; i < data.length; i++) mono[i] += data[i] / decoded.numberOfChannels;
    }
    setStatus("voiceStatus", "Cloning voice from " + file.name + "…");
    voiceRef = await tts.cloneVoice(mono, { inputSampleRate: decoded.sampleRate, name: "my-reference-voice" });
    await context.close();
    setBadge("voiceBadge", "Voice cloned", true);
    setStatus("voiceStatus", "Voice ready from " + file.name + " (" + duration.toFixed(1) + " seconds).");
    enableControls();
    log("Voice clone ready: " + file.name);
  } catch (error) {
    setStatus("voiceStatus", "Voice clone failed: " + error.message);
    log("Voice clone error: " + error.message);
  }
}
$("voiceFile").addEventListener("change", (event) => cloneReference(event.target.files[0]));

$("recordVoice").addEventListener("click", async () => {
  if (isRecordingReference) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    referenceChunks = [];
    const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "";
    referenceRecorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    referenceRecorder.ondataavailable = (event) => { if (event.data.size) referenceChunks.push(event.data); };
    referenceRecorder.onstop = async () => {
      stream.getTracks().forEach(track => track.stop());
      const blob = new Blob(referenceChunks, { type: referenceRecorder.mimeType || "audio/webm" });
      await cloneReference(new File([blob], "recorded-reference.webm", { type: blob.type }));
      $("recordVoice").textContent = "Record 5 seconds";
      isRecordingReference = false;
    };
    referenceRecorder.start();
    isRecordingReference = true;
    $("recordVoice").textContent = "Recording…";
    setStatus("voiceStatus", "Recording reference voice for 5 seconds. Speak naturally.");
    setTimeout(() => { if (referenceRecorder?.state === "recording") referenceRecorder.stop(); }, 5000);
  } catch (error) {
    setStatus("voiceStatus", "Microphone error: " + error.message);
    isRecordingReference = false;
    $("recordVoice").textContent = "Record 5 seconds";
  }
});


async function refreshOutputDevices() {
  const select = $("outputDevice");
  const previous = select.value || "default";
  if (!navigator.mediaDevices?.enumerateDevices) {
    setStatus("outputStatus", "This browser does not support audio device selection.");
    return;
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const outputs = devices.filter(device => device.kind === "audiooutput");
    select.innerHTML = "";
    const defaultOption = document.createElement("option");
    defaultOption.value = "default";
    defaultOption.textContent = "Default output device";
    select.appendChild(defaultOption);
    outputs.forEach((device, index) => {
      if (device.deviceId === "default") return;
      const option = document.createElement("option");
      option.value = device.deviceId;
      option.textContent = device.label || "Output device " + (index + 1);
      select.appendChild(option);
    });
    if ([...select.options].some(option => option.value === previous)) select.value = previous;
    setStatus("outputStatus", outputs.length > 1
      ? outputs.length + " output devices found. Select one for cloned speech."
      : "Using the browser's default output. Connect another device and press Refresh to list it.");
  } catch (error) {
    setStatus("outputStatus", "Could not list output devices: " + error.message);
  }
}
$("refreshOutputs").addEventListener("click", refreshOutputDevices);
$("outputDevice").addEventListener("change", async () => {
  const deviceId = $("outputDevice").value;
  const selected = $("outputDevice").selectedOptions[0]?.textContent || "selected device";
  try {
    let routed = false;
    if (streamPlayer?.audioContext && typeof streamPlayer.audioContext.setSinkId === "function") {
      await streamPlayer.audioContext.setSinkId(deviceId);
      routed = true;
    }
    const audio = $("audioPlayer");
    if (typeof audio.setSinkId === "function") {
      await audio.setSinkId(deviceId);
      routed = true;
    }
    if (!routed) throw new Error("This Chrome version does not support choosing an audio output.");
    setStatus("outputStatus", "Cloned speech will play through: " + selected);
    log("Audio output changed to: " + selected);
  } catch (error) {
    setStatus("outputStatus", "Could not switch output: " + error.message);
    log("Output device error: " + error.message);
  }
});
navigator.mediaDevices?.addEventListener?.("devicechange", refreshOutputDevices);
refreshOutputDevices();

async function speak(text) {
  const sentence = cleanText(text);
  if (!sentence || !tts || !voiceRef || isSpeaking) return;
  const shouldResume = wantedListening;
  isSpeaking = true;
  if (shouldResume) await stopMicCapture();
  $("speakText").disabled = true;
  $("startListening").disabled = true;
  setBadge("listenBadge", "Speaking…");
  setStatus("loopStatus", "Generating and playing the cloned voice…");
  try {
    const audioChunks = [];
    if (!streamPlayer) streamPlayer = new StreamingPlayer({ sampleRate: tts.sampleRate, primeSeconds: 0.12 });
    await streamPlayer.resume();
    streamPlayer.reset();
    setStatus("loopStatus", "Generating and streaming cloned speech to your selected output…");
    const metrics = await tts.generate(sentence, {
      voice: voiceRef,
      onChunk: (audio, meta) => {
        const copy = audio.slice();
        audioChunks.push(copy);
        streamPlayer.play(copy, meta);
      }
    });
    if (!audioChunks.length) throw new Error("Pocket TTS returned no audio chunks.");
    streamPlayer.flush();
    const wavBlob = chunksToWavBlob(audioChunks, tts.sampleRate);
    const audioElement = $("audioPlayer");
    if (lastAudioUrl) URL.revokeObjectURL(lastAudioUrl);
    lastAudioUrl = URL.createObjectURL(wavBlob);
    audioElement.src = lastAudioUrl;
    audioElement.load();
    setStatus("loopStatus", "Playing cloned speech (" + metrics.audioDuration.toFixed(1) + "s) through the selected output…");
    log("Generated " + audioChunks.length + " chunks (" + metrics.audioDuration.toFixed(1) + "s); streamed through Web Audio.");
    await new Promise(resolve => setTimeout(resolve, Math.ceil(metrics.audioDuration * 1000) + 180));
    setStatus("loopStatus", "Playback finished.");
    log("Playback schedule completed: " + sentence);
  } catch (error) {
    setStatus("loopStatus", "Speech generation failed: " + error.message);
    log("TTS error: " + error.message);
  } finally {
    isSpeaking = false;
    $("speakText").disabled = false;
    if (shouldResume && wantedListening) {
      await new Promise(resolve => setTimeout(resolve, 350));
      await startMicCapture();
    } else {
      setBadge("listenBadge", "Stopped");
      enableControls();
    }
  }
}
$("speakText").addEventListener("click", async () => {
  try {
    if (!streamPlayer && tts) streamPlayer = new StreamingPlayer({ sampleRate: tts.sampleRate, primeSeconds: 0.12 });
    if (streamPlayer) { await streamPlayer.resume(); if (typeof streamPlayer.audioContext?.setSinkId === "function") await streamPlayer.audioContext.setSinkId($("outputDevice").value); }
    await speak($("textInput").value);
  } catch (error) { setStatus("loopStatus", "Audio could not start: " + error.message); log("Audio player error: " + error.message); }
});

async function startMicCapture() {
  if (!wantedListening || !voskModel || isSpeaking || micStream) return;
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 }
    });
    await refreshOutputDevices();
    audioContext = new AudioContext({ sampleRate: 16000 });
    await audioContext.resume();
    recognizer = new voskModel.KaldiRecognizer();
    recognizer.on("result", async (message) => {
      const phrase = cleanText(message.result?.text);
      if (!phrase || !wantedListening || isSpeaking) return;
      $("transcript").textContent = phrase;
      log("Recognized: " + phrase);
      await speak(phrase);
    });
    recognizer.on("partialresult", (message) => {
      const partial = cleanText(message.result?.partial);
      if (partial) $("transcript").textContent = partial;
    });
    sourceNode = audioContext.createMediaStreamSource(micStream);
    processorNode = audioContext.createScriptProcessor(4096, 1, 1);
    processorNode.onaudioprocess = (event) => {
      if (!recognizer || isSpeaking) return;
      try { const input = event.inputBuffer.getChannelData(0); const pcm = audioContext.sampleRate === 16000 ? input : resampleLinear(input, audioContext.sampleRate, 16000); recognizer.acceptWaveform(pcm); }
      catch (error) { log("Vosk audio error: " + error.message); }
    };
    sourceNode.connect(processorNode);
    processorNode.connect(audioContext.destination);
    setBadge("listenBadge", "Listening", true);
    setStatus("loopStatus", "Listening continuously. Finished phrases are echoed automatically.");
    enableControls();
  } catch (error) {
    wantedListening = false;
    await stopMicCapture();
    setStatus("loopStatus", "Could not start microphone: " + error.message);
    setBadge("listenBadge", "Microphone error");
    enableControls();
  }
}
async function stopMicCapture() {
  if (processorNode) { processorNode.disconnect(); processorNode.onaudioprocess = null; processorNode = null; }
  if (sourceNode) { sourceNode.disconnect(); sourceNode = null; }
  if (micStream) { micStream.getTracks().forEach(track => track.stop()); micStream = null; }
  if (audioContext) { await audioContext.close().catch(() => {}); audioContext = null; }
  if (recognizer) { recognizer.remove(); recognizer = null; }
}
$("startListening").addEventListener("click", async () => {
  if (!voiceRef || !voskModel) return;
  try {
    // Unlock the TTS AudioContext directly inside the user's click.
    // Later Vosk result events are not browser user gestures, so waiting
    // until speak() to resume can leave playback permanently suspended.
    if (!streamPlayer) streamPlayer = new StreamingPlayer({ sampleRate: tts.sampleRate, primeSeconds: 0.12 });
    await streamPlayer.resume();
    if (typeof streamPlayer.audioContext?.setSinkId === "function") await streamPlayer.audioContext.setSinkId($("outputDevice").value);
    wantedListening = true;
    enableControls();
    await startMicCapture();
  } catch (error) {
    wantedListening = false;
    await stopMicCapture();
    setBadge("listenBadge", "Audio error");
    setStatus("loopStatus", "Could not start audio playback: " + error.message);
    log("Audio start error: " + error.message);
    enableControls();
  }
});
$("stopListening").addEventListener("click", async () => {
  wantedListening = false;
  await stopMicCapture();
  setBadge("listenBadge", "Stopped");
  setStatus("loopStatus", "Listening stopped.");
  enableControls();
});

window.addEventListener("beforeunload", () => {
  wantedListening = false;
  if (voskModel) voskModel.terminate();
  if (tts) tts.destroy();
  if (streamPlayer) streamPlayer.destroy();
  if (lastAudioUrl) URL.revokeObjectURL(lastAudioUrl);
});
enableControls();
