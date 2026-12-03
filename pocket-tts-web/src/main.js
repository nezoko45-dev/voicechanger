import { PocketTTS, StreamingPlayer } from "pocket-tts-js";

const $ = (id) => document.getElementById(id);
const log = (message) => { $("log").textContent += "\n" + message; $("log").scrollTop = $("log").scrollHeight; };
const setStatus = (id, message) => { $(id).textContent = message; };
const setBadge = (id, message, ready = false) => { $(id).textContent = message; $(id).classList.toggle("ready", ready); };

let tts = null, voskModel = null, recognizer = null, recognitionAudioContext = null, recognitionProcessor = null, recognitionSource = null, recognitionMute = null, voiceRef = null, lastAudioUrl = null, micPermissionStream = null, micMonitorContext = null, micMonitorTimer = null, liveMicStream = null, modelObjectUrl = null;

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
  $("startListening").disabled = !ready || wantedListening;
  $("stopListening").disabled = !wantedListening;
}
function cleanText(text) { return String(text || "").trim().replace(/\s+/g, " "); }

async function loadVoskModel() {
  if (voskModel) return;
  if (!window.Vosk?.createModel) throw new Error("Vosk browser engine did not load. Refresh the page and try again.");
  const modelUrl = "https://huggingface.co/pwndl11/vosk-model-small-en-us-0.15/resolve/main/model.tar.gz?download=true";
  const cacheKey = "pocket-echo-vosk-small-en-us-015";
  let modelBlob = null;
  try {
    const cached = await new Promise((resolve, reject) => {
      const request = indexedDB.open("pocket-echo-model-cache", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("models");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction("models", "readonly");
        const get = tx.objectStore("models").get(cacheKey);
        get.onsuccess = () => { resolve(get.result || null); db.close(); };
        get.onerror = () => { reject(get.error); db.close(); };
      };
    });
    if (cached instanceof Blob && cached.size > 1000000) modelBlob = cached;
  } catch (error) { log("Persistent model cache unavailable; downloading normally: " + error.message); }

  if (!modelBlob) {
    progress("Downloading Vosk English model…", 0);
    setStatus("engineStatus", "Downloading Vosk small English model. First download is about 40 MB; keep this tab open.");
    let response;
    try {
      response = await fetch(modelUrl, { cache: "force-cache", mode: "cors" });
    } catch (networkError) {
      throw new Error("Could not reach the Vosk model mirror. " + networkError.message + " Check the connection or try again; the model is hosted on Hugging Face now.");
    }
    if (!response.ok || !response.body) throw new Error("Vosk model mirror returned HTTP " + response.status + ".");
    const total = Number(response.headers.get("content-length")) || 0;
    const reader = response.body.getReader();
    const chunks = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      const pct = total ? loaded / total * 100 : null;
      const mb = (loaded / 1048576).toFixed(1);
      const totalText = total ? " / " + (total / 1048576).toFixed(1) + " MB" : " MB";
      progress("Downloading Vosk: " + mb + totalText, pct);
      setStatus("engineStatus", "Vosk model download: " + mb + totalText + ". This is a one-time download.");
    }
    if (loaded < 1000000) throw new Error("Vosk model download was incomplete (" + loaded + " bytes).");
    modelBlob = new Blob(chunks, { type: "application/gzip" });
    try {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("pocket-echo-model-cache", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("models");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction("models", "readwrite");
        tx.objectStore("models").put(modelBlob, cacheKey);
        tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
      });
      db.close();
      log("Vosk model saved in IndexedDB for future launches.");
    } catch (error) { log("Could not save Vosk model cache: " + error.message); }
  } else {
    progress("Vosk model loaded from local cache", 100);
    log("Using cached Vosk English model (" + (modelBlob.size / 1048576).toFixed(1) + " MB).");
  }

  modelObjectUrl = URL.createObjectURL(modelBlob);
  progress("Initializing Vosk speech engine…", null);
  voskModel = await window.Vosk.createModel(modelObjectUrl);
  voskModel.setLogLevel(-1);
  recognizer = new voskModel.KaldiRecognizer(16000);
  recognizer.setWords(false);
  recognizer.on("partialresult", (message) => {
    const partial = cleanText(message.result?.partial);
    if (!partial || !wantedListening || isSpeaking) return;
    $("transcript").textContent = partial;
    $("textInput").value = partial;
    $("textInput").dispatchEvent(new Event("input", { bubbles: true }));
  });
  recognizer.on("result", async (message) => {
    const phrase = cleanText(message.result?.text);
    if (!phrase || !wantedListening || isSpeaking) return;
    $("transcript").textContent = phrase;
    $("textInput").value = phrase;
    $("textInput").dispatchEvent(new Event("input", { bubbles: true }));
    log("Vosk recognized: " + phrase);
    if (voiceRef) {
      setStatus("loopStatus", "Vosk recognized your sentence. Generating your cloned Pocket TTS voice…");
      await speak(phrase);
    } else {
      setStatus("loopStatus", "Vosk transcribed your speech. Add a reference voice to enable automatic cloned playback.");
    }
  });
  progress("Vosk model ready", 100);
}
async function loadEngines() {
  $("loadEngines").disabled = true;
  $("progressBar").style.width = "0%";
  try {
    progress("Loading Pocket TTS model…", 0);
    tts = new PocketTTS({ language: "english_2026-04", quantized: true, voiceCloning: true, cache: true });
    await tts.load((info) => {
      if (info.type === "progress" && info.total) {
        const pct = info.loaded / info.total * 100;
        progress("Pocket TTS: " + info.label + (info.fromCache ? " (cached)" : ""), pct);
      } else if (info.status) {
        progress(info.status, null);
      }
    });
    await loadVoskModel();
    setBadge("engineBadge", "Pocket TTS + Vosk ready", true);
    setStatus("engineStatus", "Pocket TTS voice cloning and offline Vosk dictation are ready. Add a reference voice to continue.");
    progress("Both engines ready", 100);
    log("Pocket TTS loaded for cloned speech. Vosk loaded for local offline speech recognition.");
  } catch (error) {
    log("Engine load failed: " + error.message);
    setStatus("engineStatus", "Load failed: " + error.message);
    setBadge("engineBadge", "Load error");
    progress("Load failed", null);
    if (tts && !voskModel) { tts.destroy(); tts = null; }
  } finally {
    $("loadEngines").disabled = false;
    enableControls();
    refreshInputDevices();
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



async function refreshInputDevices() {
  const select = $("inputDevice");
  if (!select || !navigator.mediaDevices?.enumerateDevices) return;
  const previous = select.value;
  try {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === "audioinput");
    select.innerHTML = "";
    devices.forEach((device, index) => {
      const option = document.createElement("option");
      option.value = device.deviceId;
      option.textContent = device.label || "Microphone " + (index + 1);
      select.appendChild(option);
    });
    if ([...select.options].some(option => option.value === previous)) select.value = previous;
    setStatus("micInputStatus", devices.length ? devices.length + " microphone input(s) found." : "No microphone inputs found.");
  } catch (error) { setStatus("micInputStatus", "Could not list microphones: " + error.message); }
}
function stopMicMonitor() {
  if (micMonitorTimer) clearInterval(micMonitorTimer);
  micMonitorTimer = null;
  if (micMonitorContext) micMonitorContext.close().catch(() => {});
  micMonitorContext = null;
  if ($("micLevel")) $("micLevel").style.width = "0%";
}
async function startMicMonitor(stream) {
  stopMicMonitor();
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return;
  micMonitorContext = new AudioContextClass();
  await micMonitorContext.resume();
  const source = micMonitorContext.createMediaStreamSource(stream);
  const analyser = micMonitorContext.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);
  let lastSignal = Date.now(), warned = false;
  micMonitorTimer = setInterval(() => {
    analyser.getByteTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) { const v = (sample - 128) / 128; sum += v * v; }
    const rms = Math.sqrt(sum / samples.length);
    const pct = Math.min(100, Math.round(rms * 1000));
    $("micLevel").style.width = pct + "%";
    if (rms > 0.004) {
      lastSignal = Date.now(); warned = false;
      setStatus("micInputStatus", "Microphone signal detected · input level " + pct + "%.");
    } else if (Date.now() - lastSignal > 3500 && !warned && wantedListening) {
      warned = true;
      setStatus("micInputStatus", "Microphone is connected, but no sound is reaching it. Check the selected input and Windows input volume.");
      log("Microphone signal is near zero.");
    }
  }, 150);
}
$("refreshInputs")?.addEventListener("click", refreshInputDevices);
$("inputDevice")?.addEventListener("change", () => {
  if (wantedListening) {
    setStatus("loopStatus", "Input changed. Press Stop, then Start Listening to reconnect.");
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

async function startLiveMicPlayback() {
  const audio = $("audioPlayer");
  try {
    const selectedMic = $("inputDevice")?.value;
    const audioConstraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    if (selectedMic) audioConstraints.deviceId = { exact: selectedMic };
    liveMicStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
    if (audio.setSinkId && $("outputDevice").value !== "default") {
      await audio.setSinkId($("outputDevice").value);
    }
    audio.pause();
    audio.removeAttribute("src");
    audio.srcObject = liveMicStream;
    audio.controls = false;
    audio.volume = 1;
    audio.muted = false;
    await audio.play();
    $("liveMicPlayback").textContent = "Stop live mic playback";
    setStatus("loopStatus", "LIVE MIC AUDIO: your microphone is being sent directly to the audio player/output. No TTS generation.");
    setStatus("outputStatus", "Live microphone audio is routed through the selected output device.");
    log("Live microphone stream connected directly to the HTML audio player.");
  } catch (error) {
    if (liveMicStream) liveMicStream.getTracks().forEach(track => track.stop());
    liveMicStream = null;
    audio.srcObject = null;
    $("liveMicPlayback").textContent = "Play mic live";
    setStatus("loopStatus", "Could not start live microphone playback: " + error.message);
    log("Live mic playback error: " + error.name + ": " + error.message);
  }
}
function stopLiveMicPlayback() {
  const audio = $("audioPlayer");
  audio.pause();
  audio.srcObject = null;
  if (liveMicStream) liveMicStream.getTracks().forEach(track => track.stop());
  liveMicStream = null;
  $("liveMicPlayback").textContent = "Play mic live";
  audio.controls = true;
  setStatus("loopStatus", "Live microphone playback stopped.");
  log("Live microphone playback stopped.");
}
$("liveMicPlayback")?.addEventListener("click", () => {
  if (liveMicStream) stopLiveMicPlayback();
  else startLiveMicPlayback();
});

$("refreshOutputs").addEventListener("click", refreshOutputDevices);
$("outputDevice").addEventListener("change", async () => {
  const deviceId = $("outputDevice").value;
  const selected = $("outputDevice").selectedOptions[0]?.textContent || "selected device";
  try {
    let routed = false;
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
  if (liveMicStream) stopLiveMicPlayback();
  if (shouldResume) await stopMicCapture();

  $("speakText").disabled = true;
  $("startListening").disabled = true;
  setBadge("listenBadge", "Streaming voice…", true);
  setStatus("loopStatus", "Pocket TTS is generating and playing audio chunks as they arrive…");

  let streamContext = null;
  let streamDestination = null;
  let streamPlayer = null;
  const audioElement = $("audioPlayer");

  try {
    // Route Pocket TTS's streaming PCM through a MediaStream so the native
    // HTML audio element can still use setSinkId() for Voicemeeter/output selection.
    streamContext = new AudioContext({ sampleRate: tts.sampleRate });
    streamDestination = streamContext.createMediaStreamDestination();
    streamPlayer = new StreamingPlayer({
      sampleRate: tts.sampleRate,
      audioContext: streamContext,
      primeSeconds: 0.12,
      leadSeconds: 0.035,
      onUnderrun: (info) => log("Audio stream underrun #" + info.count + " (" + info.gapSeconds.toFixed(3) + "s).")
    });
    await streamPlayer.resume();

    // StreamingPlayer routes through its analyser; redirect that output from
    // speakers to the MediaStreamAudioDestinationNode / HTML audio element.
    streamPlayer.analyser.disconnect();
    streamPlayer.analyser.connect(streamDestination);

    audioElement.pause();
    audioElement.removeAttribute("src");
    audioElement.srcObject = streamDestination.stream;
    audioElement.controls = false;
    audioElement.volume = 1;
    audioElement.muted = false;
    if (audioElement.setSinkId && $("outputDevice").value !== "default") {
      await audioElement.setSinkId($("outputDevice").value);
    }
    await audioElement.play();

    const startedAt = performance.now();
    const metrics = await tts.generate(sentence, {
      voice: voiceRef,
      onChunk: (audio, meta) => streamPlayer.play(audio, meta)
    });
    streamPlayer.flush();

    // The final PCM may still be queued after generation resolves. Wait for
    // the scheduled audio clock, not for the MediaStream's ended event.
    const scheduledEnd = streamPlayer._nextStartTime || streamContext.currentTime;
    while (streamContext.state === "running" && streamContext.currentTime < scheduledEnd + 0.04) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }

    const elapsed = ((performance.now() - startedAt) / 1000).toFixed(2);
    setStatus("loopStatus", "Finished " + metrics.audioDuration.toFixed(1) + "s of cloned speech. First audio played during generation.");
    log("Pocket TTS streamed " + metrics.audioDuration.toFixed(1) + "s of audio in " + elapsed + "s.");
  } catch (error) {
    setStatus("loopStatus", "Streaming speech failed: " + error.message);
    log("TTS streaming error: " + error.name + ": " + error.message);
    throw error;
  } finally {
    audioElement.pause();
    audioElement.srcObject = null;
    audioElement.controls = true;
    if (streamDestination) {
      streamDestination.stream.getTracks().forEach(track => track.stop());
    }
    if (streamPlayer) {
      try { await streamPlayer.destroy(); } catch {}
    }
    if (streamContext && streamContext.state !== "closed") {
      try { await streamContext.close(); } catch {}
    }
    isSpeaking = false;
    $("speakText").disabled = false;
    if (shouldResume && wantedListening) {
      await new Promise(resolve => setTimeout(resolve, 180));
      await startMicCapture();
    } else {
      setBadge("listenBadge", "Stopped");
      enableControls();
    }
  }
}
$("speakText").addEventListener("click", async () => {
  try {
    await speak($("textInput").value);
  } catch (error) { setStatus("loopStatus", "Audio could not start: " + error.message); log("Audio player error: " + error.message); }
});

async function startMicCapture() {
  if (!wantedListening || isSpeaking || recognitionProcessor) return;
  if (!voskModel || !recognizer) {
    setStatus("loopStatus", "Vosk is not loaded yet. Press Load engines first.");
    return;
  }
  try {
    const track = micPermissionStream?.getAudioTracks?.()[0];
    if (!track || track.readyState !== "live") throw new Error("The microphone stream is not active. Press Start Listening again.");
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    recognitionAudioContext = new AudioContextClass({ sampleRate: 16000 });
    await recognitionAudioContext.resume();
    recognitionSource = recognitionAudioContext.createMediaStreamSource(micPermissionStream);
    recognitionProcessor = recognitionAudioContext.createScriptProcessor(4096, 1, 1);
    recognitionMute = recognitionAudioContext.createGain();
    recognitionMute.gain.value = 0;
    recognitionProcessor.onaudioprocess = (event) => {
      if (!wantedListening || isSpeaking || !recognizer) return;
      try { recognizer.acceptWaveform(event.inputBuffer); }
      catch (error) { log("Vosk audio processing error: " + error.message); }
    };
    recognitionSource.connect(recognitionProcessor);
    recognitionProcessor.connect(recognitionMute);
    recognitionMute.connect(recognitionAudioContext.destination);
    const micName = track.label ? " (" + track.label + ")" : "";
    setBadge("listenBadge", "Listening · Vosk", true);
    setStatus("loopStatus", "Vosk is listening locally" + micName + ". Speak naturally; partial words appear as you talk.");
    log("Vosk continuous microphone recognition started" + micName + " at " + recognitionAudioContext.sampleRate + " Hz.");
    enableControls();
  } catch (error) {
    await stopMicCapture();
    wantedListening = false;
    setStatus("loopStatus", "Could not start Vosk microphone recognition: " + error.message);
    setBadge("listenBadge", "Recognition error");
    log("Vosk recognition start error: " + error.message);
    enableControls();
  }
}
async function stopMicCapture() {
  if (recognitionProcessor) {
    recognitionProcessor.onaudioprocess = null;
    try { recognitionProcessor.disconnect(); } catch {}
    recognitionProcessor = null;
  }
  if (recognitionSource) { try { recognitionSource.disconnect(); } catch {} recognitionSource = null; }
  if (recognitionMute) { try { recognitionMute.disconnect(); } catch {} recognitionMute = null; }
  if (recognitionAudioContext) {
    const context = recognitionAudioContext;
    recognitionAudioContext = null;
    try { await context.close(); } catch {}
  }
}
$("startListening").addEventListener("click", async () => {
  wantedListening = true;
  $("startListening").disabled = true;
  $("transcript").textContent = "Requesting microphone…";
  setStatus("loopStatus", "Requesting microphone permission and checking the input device…");
  try {
    if (!micPermissionStream || micPermissionStream.getAudioTracks().every(track => track.readyState !== "live")) {
      const selectedMic = $("inputDevice")?.value;
      const audioConstraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: true };
      if (selectedMic) audioConstraints.deviceId = { exact: selectedMic };
      micPermissionStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      await refreshInputDevices();
      await startMicMonitor(micPermissionStream);
    }
    const track = micPermissionStream.getAudioTracks()[0];
    if (!track) throw new Error("No audio input track was returned.");
    log("Microphone permission granted: " + (track.label || "input device") + "; state=" + track.readyState + ".");
    $("transcript").textContent = "Microphone ready — waiting for speech…";
    setStatus("micInputStatus", "Vosk is listening to this selected input locally. For Voicemeeter, choose Voicemeeter Output (B1) or Voicemeeter AUX Output (B2), and enable the matching bus on your mic strip.");
    await startMicCapture();
  } catch (error) {
    wantedListening = false;
    if (micPermissionStream) micPermissionStream.getTracks().forEach(track => track.stop());
    micPermissionStream = null;
    setBadge("listenBadge", "Microphone error");
    setStatus("loopStatus", "Could not open microphone: " + error.name + ": " + error.message + ". Check Chrome site settings → Microphone and Windows Settings → Privacy & security → Microphone.");
    log("getUserMedia failed: " + error.name + ": " + error.message);
    enableControls();
  }
});
$("stopListening").addEventListener("click", async () => {
  wantedListening = false;
  await stopMicCapture();
  if (micPermissionStream) micPermissionStream.getTracks().forEach(track => track.stop());
  micPermissionStream = null;
  stopMicMonitor();
  setBadge("listenBadge", "Stopped");
  setStatus("loopStatus", "Listening stopped.");
  enableControls();
});
window.addEventListener("beforeunload", () => {
  wantedListening = false;
  if (micPermissionStream) micPermissionStream.getTracks().forEach(track => track.stop());
  stopMicMonitor();
  stopMicCapture();
  if (recognizer) { try { recognizer.remove(); } catch {} }
  if (voskModel) { try { voskModel.terminate(); } catch {} }
  if (modelObjectUrl) URL.revokeObjectURL(modelObjectUrl);
  if (tts) tts.destroy();
  if (liveMicStream) liveMicStream.getTracks().forEach(track => track.stop());
  if (lastAudioUrl) URL.revokeObjectURL(lastAudioUrl);
});
enableControls();

// Populate device choices on page load; Chrome may reveal friendly labels after permission.
refreshInputDevices();
