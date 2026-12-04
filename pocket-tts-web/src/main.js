// Load the heavy TTS package only after the user clicks Load engines so the interface remains responsive.
let pocketTTSModule = null;

const $ = (id) => document.getElementById(id);
const log = (message) => { $("log").textContent += "\n" + message; $("log").scrollTop = $("log").scrollHeight; };
const setStatus = (id, message) => { $(id).textContent = message; };
const setBadge = (id, message, ready = false) => { $(id).textContent = message; $(id).classList.toggle("ready", ready); };

let tts = null, voskModel = null, recognizer = null, recognitionAudioContext = null, recognitionProcessor = null, recognitionSource = null, recognitionMute = null, voiceRef = null, selectedVoiceFile = null, lastAudioUrl = null, micPermissionStream = null, micMonitorContext = null, micMonitorTimer = null, liveMicStream = null, modelObjectUrl = null;

let wantedListening = false, isSpeaking = false, isRecordingReference = false, referenceRecorder = null, voskLoadPromise = null;
let voskTabLockHeld = false, releaseVoskTabLock = null;
let playbackContext = null, playbackDestination = null, playbackPlayer = null, playbackReady = false;
let referenceChunks = [];
// Rolling multi-hypothesis tracker: stabilize words across successive Vosk partials.
let partialSnapshots = [], pendingSentenceParts = [], pendingWordTimings = [], sentenceFlushTimer = null;
let utteranceStartedAt = 0, lastSpeechAt = 0;

// Map generated speech onto Vosk's measured word boundaries. The TTS sentence is
// still generated and played as ONE buffer; only its internal timing is reshaped.
// Preserve Pocket TTS pitch: keep every generated sample at its original
// sample rate and only reproduce the microphone's inter-word pauses.
function alignGeneratedAudioToInputWords(audio, words, sentence, sampleRate) {
  const usable = (words || []).filter(w => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start && w.word);
  const tokens = cleanText(sentence).split(/\s+/).filter(Boolean);
  if (usable.length < 2 || tokens.length !== usable.length || !audio?.length) {
    return { audio, alignedWords: 0, sourceSpanMs: 0 };
  }
  const firstStart = usable[0].start;
  const target = usable.map(w => ({ start: Math.max(0, w.start - firstStart), end: Math.max(0, w.end - firstStart) }));
  const sourceSpan = target[target.length - 1].end;
  if (!(sourceSpan > 0)) return { audio, alignedWords: 0, sourceSpanMs: 0 };

  const weights = tokens.map(t => Math.max(1, (t.match(/[aeiouy]+/gi) || []).length * 1.7 + t.replace(/[^a-z]/gi, "").length * 0.35));
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const sourceSamplesPerWeight = audio.length / totalWeight;
  const ranges = [];
  let sourceCursor = 0;
  let insertedSilence = 0;
  for (let i = 0; i < weights.length; i++) {
    const sourceStart = Math.min(audio.length, Math.round(sourceCursor));
    const sourceEnd = i === weights.length - 1 ? audio.length :
      Math.min(audio.length, Math.max(sourceStart, Math.round(sourceCursor + weights[i] * sourceSamplesPerWeight)));
    ranges.push([sourceStart, sourceEnd]);
    sourceCursor = sourceEnd;
    if (i < target.length - 1) insertedSilence += Math.round(Math.max(0, target[i + 1].start - target[i].end) * sampleRate);
  }
  const aligned = new Float32Array(audio.length + insertedSilence);
  let outputCursor = 0;
  for (let i = 0; i < ranges.length; i++) {
    const [a, b] = ranges[i];
    const segment = audio.subarray(a, b);
    aligned.set(segment, outputCursor);
    outputCursor += segment.length;
    if (i < target.length - 1) outputCursor += Math.round(Math.max(0, target[i + 1].start - target[i].end) * sampleRate);
  }
  return { audio: aligned, alignedWords: target.length, sourceSpanMs: Math.round(sourceSpan * 1000) };
}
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
  $("textInput").disabled = !voiceReady;
  $("speakText").disabled = !voiceReady;
  if ($("benchmarkTTS")) $("benchmarkTTS").disabled = !voiceReady || isSpeaking;
  $("startListening").disabled = !voiceReady || wantedListening;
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

// Keep one tab responsible for the Vosk worker/model. Two tabs loading the
// same large model at once can compete for memory and leave the loader hanging.
async function acquireVoskTabLock() {
  if (voskTabLockHeld) return;
  if (!navigator.locks?.request) {
    log("Web Locks API unavailable; keep only one Pocket Echo tab open while using Vosk.");
    return;
  }
  let resolveAcquired;
  const acquired = new Promise(resolve => { resolveAcquired = resolve; });
  navigator.locks.request("pocket-echo-vosk-single-tab", { mode: "exclusive", ifAvailable: true }, async lock => {
    if (!lock) {
      resolveAcquired(false);
      return;
    }
    voskTabLockHeld = true;
    resolveAcquired(true);
    await new Promise(resolve => { releaseVoskTabLock = resolve; });
    voskTabLockHeld = false;
    releaseVoskTabLock = null;
  }).catch(error => {
    log("Vosk tab lock error: " + error.message);
    resolveAcquired(false);
  });
  const ok = await acquired;
  if (!ok) throw new Error("Another Pocket Echo tab is already using Vosk. Close the other Pocket Echo tab, then reload this page and press Start Listening again.");
}

async function loadVoskModel() {
  if (voskModel) return;
  if (voskLoadPromise) return voskLoadPromise;
  voskLoadPromise = loadVoskModelInternal();
  try { await voskLoadPromise; } finally { voskLoadPromise = null; }
}
async function loadVoskModelInternal() {
  if (!window.Vosk?.Model) throw new Error("Vosk browser engine did not load. Refresh the page and try again.");

  // Use Model directly rather than createModel(). In vosk-browser 0.0.8,
  // createModel() listens only for the "load" event; worker "error" events
  // never reject its promise, which can leave the UI stuck on Loading Vosk.
  const modelUrl = "https://fiddle-app.github.io/voice-models/vosk-model-small-en-us-0.15.tar.gz";
  progress("Starting Vosk model loader…", null);
  setStatus("engineStatus", "Starting Vosk worker. Download and model setup can take a moment.");
  setStatus("loopStatus", "Vosk worker started. Waiting for download / initialization…");
  log("Starting Vosk with explicit worker error handling.");

  let model = null;
  let timeoutId = null;
  try {
    // Start Vosk at verbose level so worker-side WASM/download errors are not hidden.
    model = new window.Vosk.Model(modelUrl, 2);
    const loadedModel = await new Promise((resolve, reject) => {
      let settled = false;
      const worker = model.worker;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        if (worker) {
          worker.removeEventListener?.("error", onWorkerError);
          worker.removeEventListener?.("messageerror", onWorkerMessageError);
        }
        if (error) reject(error);
        else resolve(value);
      };
      const onWorkerError = event => {
        const detail = event?.message || event?.error?.message || "The Vosk Web Worker could not start.";
        finish(new Error("Vosk worker startup failed: " + detail));
      };
      const onWorkerMessageError = () => finish(new Error("Vosk worker sent a message that Chrome could not deserialize."));
      // vosk-browser forwards worker messages through Model events, but worker
      // startup/runtime errors are native Worker events and are not forwarded.
      // Listen to both channels so a failed worker cannot leave the UI waiting.
      worker?.addEventListener?.("error", onWorkerError);
      worker?.addEventListener?.("messageerror", onWorkerMessageError);
      model.on("load", message => {
        if (message?.result) finish(null, model);
        else finish(new Error("Vosk worker reported that model loading failed. Check the model archive and browser console."));
      });
      model.on("error", message => {
        // Worker errors may contain a string, Error, or a partially formed
        // payload. Preserve the raw payload instead of replacing it with
        // "Unknown Vosk worker error".
        let detail = message?.error ?? message?.message ?? message?.detail;
        if (detail instanceof Error) detail = detail.stack || detail.message;
        if (detail == null || detail === "") {
          try { detail = JSON.stringify(message); } catch { detail = String(message); }
        }
        const rendered = typeof detail === "string" ? detail : JSON.stringify(detail);
        log("Vosk worker emitted error payload: " + rendered);
        finish(new Error("Vosk worker error: " + rendered));
      });
      // The worker may finish before the event handlers are attached.
      if (model.ready === true) finish(null, model);
      timeoutId = setTimeout(() => finish(new Error("Vosk initialization timed out after 120 seconds. Check the Vosk worker, model download, and browser console.")), 120000);
    });

    voskModel = loadedModel;
    voskModel.setLogLevel(-1);
    recognizer = new voskModel.KaldiRecognizer(16000);
    recognizer.setWords(true);
    recognizer.on("partialresult", (message) => {
      const partial = cleanText(message.result?.partial);
      if (!partial || !wantedListening || isSpeaking) return;

      partialSnapshots.push(partial.split(/\\s+/));
      if (partialSnapshots.length > 4) partialSnapshots.shift();
      const window = partialSnapshots.slice(-3);
      let stableCount = 0;
      if (window.length >= 2) {
        const limit = Math.min(...window.map(words => words.length));
        while (stableCount < limit &&
          window.every(words => words[stableCount]?.toLowerCase() === window[0][stableCount]?.toLowerCase())) {
          stableCount++;
        }
      }
      const stable = window.length >= 2 ? window[0].slice(0, stableCount) : [];
      const visible = [...pendingSentenceParts, [...stable, ...partial.split(/\\s+/).slice(stableCount)].join(" ")].filter(Boolean).join(" ");
      $("transcript").textContent = visible || partial;
      $("textInput").value = visible || partial;
      $("textInput").dispatchEvent(new Event("input", { bubbles: true }));
    });

    function appendWithoutOverlap(existing, next) {
      const a = cleanText(existing).split(/\\s+/).filter(Boolean);
      const b = cleanText(next).split(/\\s+/).filter(Boolean);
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
      const speechWindowMs = utteranceStartedAt && lastSpeechAt ? Math.max(1, lastSpeechAt - utteranceStartedAt) : 0;
      const wordTimings = pendingWordTimings.slice();
      utteranceStartedAt = 0;
      lastSpeechAt = 0;
      pendingSentenceParts = [];
      pendingWordTimings = [];
      partialSnapshots = [];
      if (!sentence || !wantedListening || isSpeaking) return;
      $("transcript").textContent = sentence;
      $("textInput").value = sentence;
      $("textInput").dispatchEvent(new Event("input", { bubbles: true }));
      log("Vosk assembled sentence: " + sentence);
      if (voiceRef) {
        setStatus("loopStatus", "Sentence assembled from stable Vosk results. Generating Pocket TTS…");
        try { await speak(sentence, speechWindowMs, wordTimings); }
        catch (error) { log("Sentence playback failed: " + error.message); }
      } else {
        setStatus("loopStatus", "Vosk assembled a complete phrase. Add a reference voice for automatic playback.");
      }
    }

    recognizer.on("result", (message) => {
      const phrase = cleanText(message.result?.text);
      if (!phrase || !wantedListening || isSpeaking) return;
      partialSnapshots = [];
      pendingSentenceParts = [appendWithoutOverlap(pendingSentenceParts.join(" "), phrase)];
      const assembled = cleanText(pendingSentenceParts.join(" "));
      $("transcript").textContent = assembled;
      $("textInput").value = assembled;
      $("textInput").dispatchEvent(new Event("input", { bubbles: true }));
      log("Vosk final segment: " + phrase);
      const resultWords = Array.isArray(message.result?.result) ? message.result.result : [];
      if (resultWords.length) {
        const previousEnd = pendingWordTimings.length ? pendingWordTimings[pendingWordTimings.length - 1].end : 0;
        const firstStart = Number(resultWords[0].start) || 0;
        const timeOffset = pendingWordTimings.length && firstStart <= previousEnd ? previousEnd : 0;
        for (const word of resultWords) {
          if (word.word && Number.isFinite(word.start) && Number.isFinite(word.end) && word.end > word.start) {
            pendingWordTimings.push({ word: word.word, start: word.start + timeOffset, end: word.end + timeOffset });
          }
        }
        log("Vosk word boundaries captured: " + resultWords.length);
      }
      if (sentenceFlushTimer) clearTimeout(sentenceFlushTimer);
      sentenceFlushTimer = setTimeout(flushRecognizedSentence, 9);
      setStatus("loopStatus", "Building a complete sentence from Vosk results…");
    });

    progress("Vosk model ready", 100);
    log("Vosk model loaded and recognizer initialized.");
    setStatus("engineStatus", "Pocket TTS and Vosk are ready.");
  } catch (error) {
    clearTimeout(timeoutId);
    if (model && !voskModel) {
      // The library's public terminate message assumes a model was created.
      // Terminate the underlying worker directly on failed initialization.
      try { model.worker?.terminate(); } catch {}
    }
    throw error;
  }
}
async function loadEngines() {
  if (tts) { log("Pocket TTS is already loaded; Vosk loads only when Start Listening is pressed."); return; }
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
    setStatus("engineStatus", "Pocket TTS is ready. Vosk will load only when you press Start Listening, reducing startup memory use.");
    progress("Pocket TTS ready · Vosk deferred", 100);
    log("Pocket TTS loaded. Vosk loading deferred until Start Listening to reduce peak memory use.");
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
    if (tts && !voskModel) { tts.destroy(); tts = null; }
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

async function ensureStreamingOutput() {
  if (playbackReady && playbackContext && playbackContext.state !== "closed") {
    if (playbackContext.state === "suspended") await playbackContext.resume();
    if ($("audioPlayer").paused) await $("audioPlayer").play();
    return;
  }

  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) throw new Error("Web Audio is not supported in this browser.");
  const audioElement = $("audioPlayer");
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

    // Keep Vosk's speaking guard active until the final scheduled chunk has
    // played, so microphone leakage from the speakers is not transcribed.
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
      setBadge("listenBadge", "Listening · Vosk", true);
      setStatus("loopStatus", "Ready for your next sentence.");
      enableControls();
    } else {
      setBadge("listenBadge", "Stopped");
      enableControls();
    }
  }
}
async function benchmarkPocketTTS() {
  if (!tts || !voiceRef || isSpeaking) return;
  const sentence = cleanText($("textInput").value) || "Hello there, this is a Pocket Echo speed test.";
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
      setBadge("listenBadge", "Listening · Vosk", true);
      setStatus("loopStatus", "Benchmark and playback finished. Ready for your next phrase.");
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
  if (!wantedListening || isSpeaking || recognitionProcessor) return;
  if (!voskModel || !recognizer) {
    setStatus("loopStatus", "Vosk is not loaded yet. Start Listening will load it automatically.");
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
      const input = event.inputBuffer.getChannelData(0);
      let energy = 0;
      for (let i = 0; i < input.length; i++) energy += input[i] * input[i];
      if (Math.sqrt(energy / input.length) > 0.008) {
        const now = performance.now();
        if (!utteranceStartedAt) utteranceStartedAt = now;
        lastSpeechAt = now;
      }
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

    // Keep this as the first awaited operation after the click. This ensures
    // the browser permission prompt appears before model or audio setup work.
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
    log("Microphone opened: " + (track.label || "input device") + ".");
    await acquireVoskTabLock();
    $("transcript").textContent = "Microphone connected — loading Vosk…";
    setStatus("loopStatus", "Microphone connected. Loading speech recognition model now…");
    setBadge("listenBadge", "Microphone connected", true);

    // Monitoring is optional. Never let an AudioContext resume or device-list
    // refresh prevent the actual speech recognizer from starting.
    startMicMonitor(micPermissionStream).catch(error => log("Mic meter unavailable (recognition can still run): " + error.message));
    refreshInputDevices().catch(error => log("Device list refresh skipped: " + error.message));

    await loadVoskModel();
    if (!wantedListening) return;

    $("transcript").textContent = "Microphone ready — waiting for speech…";
    setStatus("micInputStatus", "Microphone connected. Choose your Voicemeeter input above if you want to route that signal into Pocket Echo.");
    await startMicCapture();
  } catch (error) {
    wantedListening = false;
    if (releaseVoskTabLock) releaseVoskTabLock();
    if (micPermissionStream) micPermissionStream.getTracks().forEach(track => track.stop());
    micPermissionStream = null;
    stopMicMonitor();
    setBadge("listenBadge", "Startup error");
    $("transcript").textContent = "Microphone startup failed.";
    setStatus("loopStatus", "Could not start: " + error.name + ": " + error.message + ". If no Chrome permission popup appeared, click the site icon beside the address bar → Site settings → Microphone → Allow, then reload.");
    log("Pocket Echo microphone startup error: " + error.name + ": " + error.message);
    enableControls();
  }
});
$("stopListening").addEventListener("click", async () => {
  wantedListening = false;
  if (sentenceFlushTimer) clearTimeout(sentenceFlushTimer);
  sentenceFlushTimer = null;
  pendingSentenceParts = []; pendingWordTimings = []; partialSnapshots = [];
  await stopMicCapture();
  if (micPermissionStream) micPermissionStream.getTracks().forEach(track => track.stop());
  micPermissionStream = null;
  stopMicMonitor();
  setBadge("listenBadge", "Stopped");
  setStatus("loopStatus", "Listening stopped.");
  enableControls();
});
window.addEventListener("beforeunload", () => {
  if (releaseVoskTabLock) releaseVoskTabLock();
  wantedListening = false;
  if (micPermissionStream) micPermissionStream.getTracks().forEach(track => track.stop());
  stopMicMonitor();
  stopMicCapture();
  if (recognizer) { try { recognizer.remove(); } catch {} }
  if (voskModel) { try { voskModel.terminate(); } catch {} }
  if (modelObjectUrl) URL.revokeObjectURL(modelObjectUrl);
  if (playbackPlayer) { try { playbackPlayer.destroy(); } catch {} }
  if (playbackContext && playbackContext.state !== "closed") { try { playbackContext.close(); } catch {} }
  if (tts) tts.destroy();
  if (liveMicStream) liveMicStream.getTracks().forEach(track => track.stop());
  if (lastAudioUrl) URL.revokeObjectURL(lastAudioUrl);
});
enableControls();

// Populate device choices on page load; Chrome may reveal friendly labels after permission.
refreshInputDevices();
