// Load the heavy TTS package only after the user clicks Load engines so the interface remains responsive.
let pocketTTSModule = null;

const $ = (id) => document.getElementById(id);
const log = (message) => { $("log").textContent += "\n" + message; $("log").scrollTop = $("log").scrollHeight; };
const setStatus = (id, message) => { $(id).textContent = message; };
const setBadge = (id, message, ready = false) => { $(id).textContent = message; $(id).classList.toggle("ready", ready); };

let tts = null, chromeRecognition = null, voiceRef = null, selectedVoiceFile = null, lastAudioUrl = null, micPermissionStream = null, micMonitorContext = null, micMonitorTimer = null, liveMicStream = null;

let wantedListening = false, isSpeaking = false, isRecordingReference = false, referenceRecorder = null, recognitionRunning = false, recognitionPausedForSpeech = false;
let playbackContext = null, playbackDestination = null, playbackPlayer = null, playbackReady = false;
let referenceChunks = [];
// Chrome Speech Recognition supplies text only; there are no local word timestamps.
function progress(label, pct) {
  $("progressLabel").textContent = label;
  $("progressPct").textContent = pct == null ? "…" : Math.round(pct) + "%";
  if (pct != null) $("progressBar").style.width = Math.max(0, Math.min(100, pct)) + "%";
}
function enableControls() {
  const enginesReady = !!tts;
  const voiceReady = enginesReady && !!voiceRef;
  $("voiceFile").disabled = !enginesReady;
  $("cloneVoice").disabled = !enginesReady || !selectedVoiceFile;
  $("recordVoice").disabled = !enginesReady;
  $("speakText").disabled = !voiceReady;
  if ($("benchmarkTTS")) $("benchmarkTTS").disabled = !voiceReady || isSpeaking;
  $("startListening").disabled = !voiceReady || wantedListening;
  $("startDictation").disabled = wantedListening;
  $("stopListening").disabled = !wantedListening;
}
function cleanText(text) { return String(text || "").trim().replace(/\s+/g, " "); }

const SAVED_VOICE_KEY = "pocket-echo-saved-reference-voice";
function openPocketEchoCache() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("pocket-echo-model-cache", 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains("models")) request.result.createObjectStore("models");
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}
async function saveReferenceVoice(file) {
  const db = await openPocketEchoCache();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction("models", "readwrite");
      tx.objectStore("models").put({ blob: file, name: file.name, type: file.type }, SAVED_VOICE_KEY);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}
async function getSavedReferenceVoice() {
  const db = await openPocketEchoCache();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("models", "readonly");
      const request = tx.objectStore("models").get(SAVED_VOICE_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
      tx.oncomplete = () => {};
    });
  } finally { db.close(); }
}

// Chrome's built-in Web Speech API provides recognition without a downloaded speech model.
// Chrome handles recognition; Pocket TTS remains local for voice generation.
function getChromeSpeechRecognition() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    throw new Error("Chrome Speech Recognition is unavailable. Open VoiceChanger in the latest Google Chrome.");
  }
  if (!chromeRecognition) {
    chromeRecognition = new Recognition();
    chromeRecognition.lang = "en-US";
    chromeRecognition.continuous = true;
    chromeRecognition.interimResults = true;
    chromeRecognition.maxAlternatives = 1;
    chromeRecognition.onstart = () => {
      recognitionRunning = true;
      setBadge("listenBadge", "Listening · Chrome", true);
      setStatus("loopStatus", "Chrome Speech Recognition is listening. Speak naturally; interim words appear as you talk.");
      log("Chrome Speech Recognition started (en-US, continuous, interim results).");
    };
    chromeRecognition.onresult = (event) => {
      if (!wantedListening || isSpeaking) return;
      let interim = "";
      const finals = [];
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const text = cleanText(result[0]?.transcript || "");
        if (!text) continue;
        if (result.isFinal) finals.push(text);
        else interim = appendWithoutOverlap(interim, text);
      }
      if (finals.length) {
        for (const phrase of finals) {
          pendingSentenceParts = [appendWithoutOverlap(pendingSentenceParts.join(" "), phrase)];
          log("Chrome recognized: " + phrase);
        }
        recognitionPausedForSpeech = true;
        try { chromeRecognition.stop(); } catch {}
        if (sentenceFlushTimer) clearTimeout(sentenceFlushTimer);
        sentenceFlushTimer = setTimeout(flushRecognizedSentence, 180);
      }
      const visible = [pendingSentenceParts.join(" "), interim].filter(Boolean).join(" ");
      if (visible) {
        $("transcript").textContent = visible;
        $("textInput").value = visible;
        $("textInput").dispatchEvent(new Event("input", { bubbles: true }));
      }
    };
    chromeRecognition.onerror = (event) => {
      const code = event.error || "unknown";
      log("Chrome Speech Recognition error: " + code + (event.message ? " · " + event.message : ""));
      if (["not-allowed", "service-not-allowed", "audio-capture", "network"].includes(code)) {
        wantedListening = false;
        recognitionRunning = false;
        recognitionPausedForSpeech = false;
        if (sentenceFlushTimer) clearTimeout(sentenceFlushTimer);
        sentenceFlushTimer = null;
        pendingSentenceParts = [];
        if (micPermissionStream) micPermissionStream.getTracks().forEach(track => track.stop());
        micPermissionStream = null;
        stopMicMonitor();
        setBadge("listenBadge", code === "network" ? "Network error" : "Recognition error");
        const reason = code === "network"
          ? "Chrome's speech service reported a network error. Check internet access, then press Start Listening again."
          : "Chrome Speech Recognition could not access its speech service or microphone (" + code + "). Check Chrome site microphone permission and internet access.";
        setStatus("loopStatus", reason);
        enableControls();
      }
    };
    chromeRecognition.onend = () => {
      recognitionRunning = false;
      if (wantedListening && !isSpeaking && !recognitionPausedForSpeech) {
        setTimeout(() => {
          if (wantedListening && !isSpeaking && !recognitionPausedForSpeech) {
            startMicCapture().catch(handleRecognitionRestartFailure);
          }
        }, 180);
      }
    };
  }
  return chromeRecognition;
}
function handleRecognitionRestartFailure(error) {
  if (!wantedListening) return;
  wantedListening = false;
  recognitionRunning = false;
  recognitionPausedForSpeech = false;
  if (micPermissionStream) micPermissionStream.getTracks().forEach(track => track.stop());
  micPermissionStream = null;
  stopMicMonitor();
  const message = error?.message || String(error);
  setBadge("listenBadge", "Recognition error");
  setStatus("loopStatus", "Chrome Speech Recognition could not restart: " + message + ". Press Start Listening to try again.");
  log("Chrome recognition restart failed: " + message);
  enableControls();
}
function appendWithoutOverlap(existing, next) {
  const a = cleanText(existing).split(/\s+/).filter(Boolean);
  const b = cleanText(next).split(/\s+/).filter(Boolean);
  const max = Math.min(a.length, b.length);
  let overlap = 0;
  for (let n = 1; n <= max; n++) {
    if (a.slice(-n).join(" ").toLowerCase() === b.slice(0, n).join(" ").toLowerCase()) overlap = n;
  }
  return [...a, ...b.slice(overlap)].join(" ");
}
async function flushRecognizedSentence() {
  if (sentenceFlushTimer) clearTimeout(sentenceFlushTimer);
  sentenceFlushTimer = null;
  const sentence = cleanText(pendingSentenceParts.join(" "));
  pendingSentenceParts = [];
  if (!sentence || !wantedListening || isSpeaking) {
    recognitionPausedForSpeech = false;
    if (wantedListening) startMicCapture().catch(handleRecognitionRestartFailure);
    return;
  }
  $("transcript").textContent = sentence;
  $("textInput").value = sentence;
  $("textInput").dispatchEvent(new Event("input", { bubbles: true }));
  log("Chrome assembled sentence: " + sentence);
  try {
    if (tts && voiceRef) {
      await speak(sentence);
    } else {
      log("Dictation only: " + sentence);
      setStatus("loopStatus", "Dictated successfully. Keep speaking; words will continue appearing here. Load Pocket TTS and clone a voice only if you also want spoken echo.");
    }
  } catch (error) {
    log("Sentence playback failed: " + error.message);
  } finally {
    recognitionPausedForSpeech = false;
    if (wantedListening && !isSpeaking) startMicCapture().catch(handleRecognitionRestartFailure);
  }
}
async function loadEngines() {
  if (tts) { log("Pocket TTS is already loaded."); return; }
  $("loadEngines").disabled = true;
  $("progressBar").style.width = "0%";
  try {
    progress("Loading Pocket TTS model…", 0);
    pocketTTSModule = await import("pocket-tts-js");
    if (typeof pocketTTSModule.PocketTTS !== "function") throw new Error("Pocket TTS package loaded, but its PocketTTS export is missing.");
    if (typeof pocketTTSModule.StreamingPlayer !== "function") throw new Error("Pocket TTS package loaded, but its StreamingPlayer export is missing.");
    const threadLimit = 1;
    tts = new pocketTTSModule.PocketTTS({ language: "english_2026-04", quantized: true, voiceCloning: true, cache: true, maxThreads: threadLimit });
    log("Memory-safe TTS: INT8 quantization + WASM SIMD + Web Worker; hardware threads available: " + (navigator.hardwareConcurrency || "unknown") + "; max threads: " + threadLimit + "; cross-origin isolated: " + (window.crossOriginIsolated === true ? "yes (multithreading enabled)" : "NO (WASM falls back to one thread)"));
    await tts.load((info) => {
      if (info.type === "progress" && info.total) {
        const pct = info.loaded / info.total * 100;
        progress("Pocket TTS: " + info.label + (info.fromCache ? " (cached)" : ""), pct);
      } else if (info.status) {
        progress(info.status, null);
      }
    });
    setBadge("engineBadge", "Pocket TTS ready", true);
    setStatus("engineStatus", "Pocket TTS is ready. Chrome Speech Recognition will start when you press Start Listening.");
    progress("Pocket TTS ready · Chrome recognition ready", 100);
    log("Pocket TTS loaded. Chrome Speech Recognition will start when you press Start Listening.");
    try {
      const savedVoice = await getSavedReferenceVoice();
      if (savedVoice?.blob instanceof Blob && savedVoice.blob.size > 1000) {
        selectedVoiceFile = new File([savedVoice.blob], savedVoice.name || "saved-reference-voice", { type: savedVoice.type || savedVoice.blob.type || "audio/webm" });
        log("Restoring saved reference recording from this device; rebuilding its in-memory voice state.");
        await cloneReference(selectedVoiceFile, false);
      }
    } catch (restoreError) {
      log("Saved voice restore skipped: " + restoreError.message);
    }
  } catch (error) {
    log("Engine load failed: " + error.message);
    setStatus("engineStatus", "Load failed: " + error.message);
    setBadge("engineBadge", "Load error");
    progress("Load failed", null);
    if (tts) { tts.destroy(); tts = null; }
  } finally {
    $("loadEngines").disabled = false;
    enableControls();
    refreshInputDevices();
  }
}
$("loadEngines").addEventListener("click", loadEngines);

async function cloneReference(file, persistReference = true) {
  if (!file) {
    setStatus("voiceStatus", "Choose an audio recording first.");
    return;
  }
  if (!tts) {
    setStatus("voiceStatus", "Load the engines before cloning a voice.");
    return;
  }

  $("cloneVoice").disabled = true;
  voiceRef = null;
  setBadge("voiceBadge", "Preparing reference…");
  setStatus("voiceStatus", "Decoding " + file.name + "…");
  let context = null;
  let mono = null;

  try {
    if (!file.size) throw new Error("The selected audio file is empty.");
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) throw new Error("This browser does not support audio decoding.");

    context = new AudioContextClass();
    const buffer = await file.arrayBuffer();
    const decoded = await context.decodeAudioData(buffer);
    const duration = decoded.duration;
    if (!Number.isFinite(duration) || duration < 1) {
      throw new Error("Reference audio must contain at least 1 second of speech.");
    }

    // Keep the encoder input bounded to avoid a large temporary allocation.
    // A clean 3–5 second clip is enough for a useful voice reference and
    // reduces the encoder work compared with processing the full 10 seconds.
    const secondsToUse = Math.min(duration, 5);
    const samplesToUse = Math.min(decoded.length, Math.floor(secondsToUse * decoded.sampleRate));
    if (decoded.numberOfChannels === 1) {
      // Reuse the decoded mono channel instead of allocating another full copy.
      mono = decoded.getChannelData(0).subarray(0, samplesToUse);
    } else {
      mono = new Float32Array(samplesToUse);
      for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
        const data = decoded.getChannelData(channel);
        const gain = 1 / decoded.numberOfChannels;
        for (let i = 0; i < samplesToUse; i++) mono[i] += data[i] * gain;
      }
    }

    // The decoder is no longer needed during the much heavier neural encoder pass.
    try { await context.close(); } catch {}
    context = null;

    setBadge("voiceBadge", "Cloning…", true);
    setStatus("voiceStatus", "Cloning voice from " + file.name + " (" + (samplesToUse / decoded.sampleRate).toFixed(1) + " seconds)…");
    const sampleRate = decoded.sampleRate;
    const reference = await tts.cloneVoice(mono, { inputSampleRate: sampleRate, name: "my-reference-voice" });
    mono = null;
    voiceRef = reference;
    if (persistReference) {
      try {
        await saveReferenceVoice(file);
        log("Reference recording saved locally. It will be restored automatically after the next engine load.");
      } catch (cacheError) {
        log("Voice works for this session, but its local save failed: " + cacheError.message);
      }
    }
    setBadge("voiceBadge", "Voice cloned", true);
    setStatus("voiceStatus", "Voice ready from " + file.name + ". You can now speak or test the cloned voice.");
    log("Voice clone ready: " + file.name + " (" + (samplesToUse / sampleRate).toFixed(1) + "s at " + sampleRate + " Hz).");
  } catch (error) {
    mono = null;
    voiceRef = null;
    setBadge("voiceBadge", "Clone failed");
    const message = error?.message || String(error) || "Unknown cloning error";
    setStatus("voiceStatus", "Voice clone failed: " + message);
    log("Voice clone error: " + (error?.name || "Error") + ": " + message + (error?.stack ? " | " + error.stack.split("\\n").slice(0, 3).join(" | ") : ""));
  } finally {
    if (context && context.state !== "closed") {
      try { await context.close(); } catch {}
    }
    enableControls();
    $("cloneVoice").disabled = !tts || !selectedVoiceFile;
  }
}
$("voiceFile").addEventListener("change", (event) => {
  selectedVoiceFile = event.target.files?.[0] || null;
  $("cloneVoice").disabled = !tts || !selectedVoiceFile;
  if (selectedVoiceFile) setStatus("voiceStatus", "Selected " + selectedVoiceFile.name + ". Press Clone voice to create the voice reference.");
});
$("cloneVoice").addEventListener("click", () => cloneReference(selectedVoiceFile));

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
    setStatus("micInputStatus", devices.length
      ? devices.length + " microphone input(s) found. This selector controls the level meter and direct mic monitor; Chrome recognition uses your Chrome/Windows default input."
      : "No microphone inputs found. Chrome recognition uses your Chrome/Windows default input.");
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

async function ensureStreamingOutput() {
  const audioElement = $("audioPlayer");
  if (playbackReady && playbackContext && playbackContext.state !== "closed") {
    if (playbackContext.state === "suspended") await playbackContext.resume();
    // Restore the TTS stream if the user previously switched the same player
    // to direct microphone monitoring.
    if (audioElement.srcObject !== playbackDestination.stream) {
      audioElement.pause();
      audioElement.removeAttribute("src");
      audioElement.srcObject = playbackDestination.stream;
    }
    audioElement.controls = true;
    audioElement.muted = false;
    if (audioElement.setSinkId && $("outputDevice").value !== "default") {
      await audioElement.setSinkId($("outputDevice").value);
    }
    if (audioElement.paused) await audioElement.play();
    return;
  }

  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) throw new Error("Web Audio is not supported in this browser.");
  playbackContext = new AudioContextClass({ sampleRate: tts.sampleRate });
  await playbackContext.resume();
  playbackDestination = playbackContext.createMediaStreamDestination();
  playbackPlayer = new pocketTTSModule.StreamingPlayer({
    sampleRate: tts.sampleRate,
    audioContext: playbackContext,
    // Begin playback as soon as the first generated audio chunk arrives.
    // The model's first chunk is larger than 5 ms; this is the player's startup threshold.
    primeSeconds: 0.005,
    leadSeconds: 0.01,
    onUnderrun: (info) => {
      log("Audio stream underrun #" + info.count + " (" + info.gapSeconds.toFixed(3) + "s).");
      setStatus("latencyStatus", "Audio underrun detected · " + info.count + ". Increasing buffer may help.");
    }
  });
  await playbackPlayer.resume();
  playbackPlayer.analyser.disconnect();
  playbackPlayer.analyser.connect(playbackDestination);

  audioElement.pause();
  audioElement.removeAttribute("src");
  audioElement.srcObject = playbackDestination.stream;
  audioElement.volume = 1;
  audioElement.muted = false;
  if (audioElement.setSinkId && $("outputDevice").value !== "default") {
    await audioElement.setSinkId($("outputDevice").value);
  }
  await audioElement.play();
  playbackReady = true;
  log("Persistent low-latency audio output initialized; it will be reused between phrases.");
}

function makeSentenceWav(audio, sampleRate) {
  const buffer = new ArrayBuffer(44 + audio.length * 2);
  const view = new DataView(buffer);
  const write = (offset, value) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  write(0, "RIFF"); view.setUint32(4, 36 + audio.length * 2, true);
  write(8, "WAVE"); write(12, "fmt "); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, "data"); view.setUint32(40, audio.length * 2, true);
  for (let i = 0, offset = 44; i < audio.length; i++, offset += 2) {
    const sample = Math.max(-1, Math.min(1, audio[i]));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

async function speak(text, inputSpeechWindowMs = 0, inputWordTimings = []) {
  const sentence = cleanText(text);
  if (!sentence || !tts || !voiceRef || isSpeaking) return;
  const shouldResume = wantedListening;
  isSpeaking = true;
  if (shouldResume && chromeRecognition && recognitionRunning) {
    recognitionPausedForSpeech = true;
    try { chromeRecognition.stop(); } catch {}
  }
  if (liveMicStream) stopLiveMicPlayback();

  $("speakText").disabled = true;
  $("startListening").disabled = true;
  setBadge("listenBadge", "Streaming generated audio…", true);
  setStatus("loopStatus", "Generating the sentence and starting playback on the first audio chunk (5 ms player threshold)…");

  const startedAt = performance.now();
  let metrics = null;
  let firstChunkAt = 0;
  let chunkCount = 0;
  let streamAudioSeconds = 0;

  try {
    await ensureStreamingOutput();
    playbackPlayer.reset();

    // Pocket TTS emits real-time chunks from its worker. Feed each chunk directly
    // into the gapless player instead of collecting the whole sentence first.
    metrics = await tts.generate(sentence, {
      voice: voiceRef,
      onChunk: (audio, meta) => {
        if (!audio?.length) return;
        if (!firstChunkAt) {
          firstChunkAt = performance.now();
          setBadge("listenBadge", "Playing · streaming TTS", true);
          setStatus("loopStatus", "First generated audio arrived. Playing while Pocket TTS continues synthesizing…");
          log("First audio chunk reached playback after " + Math.round(firstChunkAt - startedAt) + " ms.");
        }
        chunkCount++;
        streamAudioSeconds += audio.length / tts.sampleRate;
        playbackPlayer.play(audio, meta);
      }
    });

    if (!chunkCount) throw new Error("Pocket TTS finished without producing audio chunks.");
    playbackPlayer.flush();

    // Keep recognition paused until the final scheduled chunk has played,
    // so microphone leakage from the speakers is not transcribed.
    const scheduledEnd = Number(playbackPlayer._nextStartTime) || playbackContext.currentTime;
    const remainingMs = Math.max(0, (scheduledEnd - playbackContext.currentTime) * 1000);
    if (remainingMs > 0) await new Promise(resolve => setTimeout(resolve, remainingMs + 20));

    const wallMs = Math.round(performance.now() - startedAt);
    const firstAudioMs = Math.round(firstChunkAt - startedAt);
    const synthesisMs = Math.round((metrics.genTime || 0) * 1000);
    const audioDuration = Number(metrics.audioDuration) || streamAudioSeconds;
    const rtf = metrics.rtfx ? metrics.rtfx.toFixed(2) : (audioDuration > 0 && synthesisMs > 0 ? (audioDuration / (synthesisMs / 1000)).toFixed(2) : "—");
    setStatus("latencyStatus", "Pocket TTS streaming · first audio " + firstAudioMs + " ms · " + synthesisMs + " ms model time · " + wallMs + " ms total · " + audioDuration.toFixed(2) + "s audio · " + rtf + "x real-time · " + chunkCount + " chunks");
    setStatus("loopStatus", "Finished streaming and playing the sentence. Ready for the next phrase.");
    log("Pocket TTS streamed " + chunkCount + " audio chunks directly to playback. First chunk: " + firstAudioMs + " ms; startup buffer threshold: 5 ms; original pitch and sample rate preserved.");
  } catch (error) {
    setStatus("loopStatus", "Streaming playback failed: " + error.message);
    log("TTS streaming error: " + error.name + ": " + error.message);
    throw error;
  } finally {
    isSpeaking = false;
    $("speakText").disabled = false;
    if (shouldResume && wantedListening) {
      recognitionPausedForSpeech = false;
      setBadge("listenBadge", "Listening · Chrome", true);
      setStatus("loopStatus", "Ready for your next sentence.");
      enableControls();
      startMicCapture().catch(handleRecognitionRestartFailure);
    } else {
      setBadge("listenBadge", "Stopped");
      enableControls();
    }
  }
}
async function benchmarkPocketTTS() {
  if (!tts || !voiceRef || isSpeaking) return;
  const sentence = cleanText($("textInput").value) || "Hello there, this is a VoiceChanger speed test.";
  const resumeListening = wantedListening;
  if (resumeListening && chromeRecognition && recognitionRunning) {
    recognitionPausedForSpeech = true;
    try { chromeRecognition.stop(); } catch {}
  }
  isSpeaking = true;
  $("benchmarkTTS").disabled = true;
  $("speakText").disabled = true;
  $("startListening").disabled = true;
  setBadge("listenBadge", "Benchmarking TTS…", true);
  setStatus("benchmarkStatus", "Preparing audio output, then running one warm-up and three timed generations.");
  log("TTS benchmark started for: " + sentence);
  const trials = [];
  let finalChunks = [];
  try {
    await ensureStreamingOutput();
    for (let i = 0; i < 4; i++) {
      const chunks = [];
      const started = performance.now();
      const metrics = await tts.generate(sentence, {
        voice: voiceRef,
        onChunk: audio => { if (audio?.length) chunks.push(audio); }
      });
      const wallMs = performance.now() - started;
      const samples = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
      const audioSeconds = Number(metrics.audioDuration) || (tts.sampleRate ? samples / tts.sampleRate : 0);
      const modelMs = Number(metrics.genTime) > 0 ? metrics.genTime * 1000 : null;
      if (!samples) throw new Error("Pocket TTS returned no audio during benchmark run " + (i + 1) + ".");
      trials.push({ wallMs, modelMs, audioSeconds, rtfx: Number(metrics.rtfx) || (audioSeconds > 0 ? audioSeconds / (wallMs / 1000) : 0) });
      if (i === 3) finalChunks = chunks;
      const label = i === 0 ? "Warm-up" : "Run " + i;
      log(label + ": " + Math.round(wallMs) + " ms wall" + (modelMs ? " · " + Math.round(modelMs) + " ms model" : "") + " · " + audioSeconds.toFixed(2) + "s generated audio.");
      setStatus("benchmarkStatus", label + " complete · " + Math.round(wallMs) + " ms. " + (i < 3 ? "Continuing…" : "Preparing full-sentence playback…"));
    }
    const measured = trials.slice(1);
    const sortedWall = measured.map(x => x.wallMs).sort((a,b) => a-b);
    const medianWall = sortedWall[1];
    const avgWall = measured.reduce((sum,x) => sum + x.wallMs, 0) / measured.length;
    const avgModel = measured.filter(x => x.modelMs != null);
    const avgAudio = measured.reduce((sum,x) => sum + x.audioSeconds, 0) / measured.length;
    const avgRtf = measured.reduce((sum,x) => sum + x.rtfx, 0) / measured.length;
    const modelText = avgModel.length ? " · avg model time " + Math.round(avgModel.reduce((sum,x) => sum + x.modelMs, 0) / avgModel.length) + " ms" : "";
    const result = "TTS benchmark · median " + Math.round(medianWall) + " ms · average " + Math.round(avgWall) + " ms wall" + modelText + " · " + avgAudio.toFixed(2) + "s audio · " + avgRtf.toFixed(2) + "x real-time. " + (medianWall <= 800 ? "Under the 800 ms target!" : Math.round(medianWall - 800) + " ms above the 800 ms target.");
    setStatus("latencyStatus", result);
    log(result + " (warm-up excluded; three measured runs; generation only).");

    // Restore audible output by playing the final measured result as one complete sentence.
    const totalSamples = finalChunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const completeAudio = new Float32Array(totalSamples);
    let offset = 0;
    for (const chunk of finalChunks) {
      completeAudio.set(chunk, offset);
      offset += chunk.length;
    }
    finalChunks.length = 0;
    const outputBuffer = playbackContext.createBuffer(1, completeAudio.length, tts.sampleRate);
    outputBuffer.copyToChannel(completeAudio, 0);
    const source = playbackContext.createBufferSource();
    source.buffer = outputBuffer;
    source.connect(playbackDestination);
    setBadge("listenBadge", "Playing benchmark sample…", true);
    setStatus("benchmarkStatus", result + " Playing the final benchmark sample now…");
    await new Promise((resolve, reject) => {
      source.onended = resolve;
      try { source.start(); } catch (error) { reject(error); }
    });
    setStatus("benchmarkStatus", result + " Playback restored; final sample played.");
    log("Benchmark sample played as one complete sentence through the selected audio output.");
  } catch (error) {
    setStatus("benchmarkStatus", "Benchmark/playback failed: " + error.message);
    log("TTS benchmark/playback error: " + error.name + ": " + error.message);
  } finally {
    isSpeaking = false;
    enableControls();
    if (wantedListening) {
      recognitionPausedForSpeech = false;
      setBadge("listenBadge", "Listening · Chrome", true);
      setStatus("loopStatus", "Benchmark and playback finished. Ready for your next phrase.");
      startMicCapture().catch(handleRecognitionRestartFailure);
    } else {
      setBadge("listenBadge", "Stopped");
    }
  }
}
$("benchmarkTTS").addEventListener("click", benchmarkPocketTTS);

$("speakText").addEventListener("click", async () => {
  try {
    await speak($("textInput").value);
  } catch (error) { setStatus("loopStatus", "Audio could not start: " + error.message); log("Audio player error: " + error.message); }
});

async function startMicCapture() {
  if (!wantedListening || isSpeaking || recognitionRunning || recognitionPausedForSpeech) return;
  try {
    const track = micPermissionStream?.getAudioTracks?.()[0];
    if (!track || track.readyState !== "live") throw new Error("The microphone stream is not active. Press Start Listening again.");
    const recognition = getChromeSpeechRecognition();
    recognition.start();
    recognitionRunning = true;
    log("Starting Chrome Speech Recognition using Chrome's configured microphone input.");
  } catch (error) {
    recognitionRunning = false;
    if (error.name === "InvalidStateError") return;
    throw error;
  }
}
async function stopMicCapture() {
  recognitionPausedForSpeech = false;
  recognitionRunning = false;
  if (chromeRecognition) {
    chromeRecognition.onend = null;
    try { chromeRecognition.abort(); } catch {}
    chromeRecognition = null;
  }
}
$("startDictation").addEventListener("click", async () => {
  if (wantedListening) return;
  wantedListening = true;
  $("startDictation").disabled = true;
  $("transcript").textContent = "Opening microphone for dictation…";
  setBadge("listenBadge", "Opening dictation…");
  setStatus("loopStatus", "Starting Chrome dictation. Pocket TTS does not need to be loaded.");
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Microphone access requires HTTPS in Chrome.");
    if (!window.SpeechRecognition && !window.webkitSpeechRecognition) throw new Error("Chrome Speech Recognition is unavailable. Open this page in Google Chrome.");
    if (!micPermissionStream || micPermissionStream.getAudioTracks().every(track => track.readyState !== "live")) {
      micPermissionStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }
    const track = micPermissionStream.getAudioTracks()[0];
    if (!track || track.readyState !== "live") throw new Error("No live microphone track was returned.");
    log("Dictation microphone ready: " + (track.label || "default input") + ".");
    startMicMonitor(micPermissionStream).catch(error => log("Mic meter unavailable: " + error.message));
    refreshInputDevices().catch(() => {});
    $("transcript").textContent = "Microphone ready — speak now.";
    setStatus("loopStatus", "Dictation is active. Your words will appear in the text area without requiring Pocket TTS.");
    await startMicCapture();
    enableControls();
  } catch (error) {
    wantedListening = false;
    await stopMicCapture();
    if (micPermissionStream) micPermissionStream.getTracks().forEach(track => track.stop());
    micPermissionStream = null;
    stopMicMonitor();
    setBadge("listenBadge", "Dictation error");
    $("transcript").textContent = "Dictation could not start.";
    setStatus("loopStatus", "Dictation startup failed: " + error.name + ": " + error.message + ". Check Chrome site settings → Microphone → Allow.");
    log("Dictation startup error: " + error.name + ": " + error.message);
    enableControls();
  }
});
$("startListening").addEventListener("click", async () => {
  if (wantedListening) return;
  wantedListening = true;
  $("startListening").disabled = true;
  $("transcript").textContent = "Opening microphone…";
  setStatus("loopStatus", "Opening microphone. If Chrome asks, choose Allow…");
  setBadge("listenBadge", "Opening microphone…");

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone access is unavailable. Open this page over HTTPS in Chrome.");
    }
    if (!window.SpeechRecognition && !window.webkitSpeechRecognition) {
      throw new Error("Chrome Speech Recognition is unavailable. Please use the latest Google Chrome.");
    }

    // Request permission and keep the input meter alive. The Web Speech API
    // itself uses Chrome's configured default microphone; the selector below
    // only selects the meter/direct-monitor input because Web Speech has no
    // API for passing it a custom MediaStream.
    if (!micPermissionStream || micPermissionStream.getAudioTracks().every(track => track.readyState !== "live")) {
      const selectedMic = $("inputDevice")?.value;
      const baseConstraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: selectedMic ? { ...baseConstraints, deviceId: { exact: selectedMic } } : baseConstraints
        });
      } catch (deviceError) {
        if (!selectedMic || ["NotAllowedError", "NotFoundError", "SecurityError"].includes(deviceError.name)) throw deviceError;
        log("Selected input could not be opened (" + deviceError.name + "); retrying the system default.");
        stream = await navigator.mediaDevices.getUserMedia({ audio: baseConstraints });
      }
      micPermissionStream = stream;
    }

    const track = micPermissionStream.getAudioTracks()[0];
    if (!track || track.readyState !== "live") throw new Error("Chrome returned no live microphone track.");
    log("Microphone permission granted: " + (track.label || "input device") + ".");
    startMicMonitor(micPermissionStream).catch(error => log("Mic meter unavailable: " + error.message));
    refreshInputDevices().catch(error => log("Device list refresh skipped: " + error.message));
    $("transcript").textContent = "Microphone ready — starting Chrome Speech Recognition…";
    setStatus("loopStatus", "Starting Chrome's built-in speech recognition. An internet connection may be required.");
    setStatus("micInputStatus", "Meter input: " + (track.label || "selected device") + ". Speech recognition input: Chrome/Windows default microphone.");
    await startMicCapture();
  } catch (error) {
    wantedListening = false;
    await stopMicCapture();
    if (micPermissionStream) micPermissionStream.getTracks().forEach(track => track.stop());
    micPermissionStream = null;
    stopMicMonitor();
    setBadge("listenBadge", "Startup error");
    $("transcript").textContent = "Microphone startup failed.";
    setStatus("loopStatus", "Could not start: " + error.name + ": " + error.message + ". Check Chrome site settings → Microphone → Allow.");
    log("VoiceChanger Chrome recognition startup error: " + error.name + ": " + error.message);
    enableControls();
  }
});
$("stopListening").addEventListener("click", async () => {
  wantedListening = false;
  if (sentenceFlushTimer) clearTimeout(sentenceFlushTimer);
  sentenceFlushTimer = null;
  pendingSentenceParts = [];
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
  if (chromeRecognition) { try { chromeRecognition.abort(); } catch {} }

  if (playbackPlayer) { try { playbackPlayer.destroy(); } catch {} }
  if (playbackContext && playbackContext.state !== "closed") { try { playbackContext.close(); } catch {} }
  if (tts) tts.destroy();
  if (liveMicStream) liveMicStream.getTracks().forEach(track => track.stop());
  if (lastAudioUrl) URL.revokeObjectURL(lastAudioUrl);
});
enableControls();

// Populate device choices on page load; Chrome may reveal friendly labels after permission.
refreshInputDevices();
