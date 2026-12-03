import { PocketTTS, chunksToWavBlob } from "pocket-tts-js";

const $ = (id) => document.getElementById(id);
const log = (message) => { $("log").textContent += "\n" + message; $("log").scrollTop = $("log").scrollHeight; };
const setStatus = (id, message) => { $(id).textContent = message; };
const setBadge = (id, message, ready = false) => { $(id).textContent = message; $(id).classList.toggle("ready", ready); };

let tts = null, recognizer = null, voiceRef = null, lastAudioUrl = null, micPermissionStream = null, micMonitorContext = null, micMonitorTimer = null, liveMicStream = null;

let wantedListening = false, isSpeaking = false, isRecordingReference = false, referenceRecorder = null;
let referenceChunks = [];

function progress(label, pct) {
  $("progressLabel").textContent = label;
  $("progressPct").textContent = pct == null ? "…" : Math.round(pct) + "%";
  if (pct != null) $("progressBar").style.width = Math.max(0, Math.min(100, pct)) + "%";
}
function enableControls() {
  const ready = !!tts && !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  $("voiceFile").disabled = !ready;
  $("recordVoice").disabled = !ready;
  $("textInput").disabled = !ready || !voiceRef;
  $("speakText").disabled = !ready || !voiceRef;
  $("startListening").disabled = !ready || wantedListening;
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
    if (!(window.SpeechRecognition || window.webkitSpeechRecognition)) throw new Error("Chrome speech recognition is unavailable. Open this page in Google Chrome.");
    setBadge("engineBadge", "TTS + Chrome recognition ready", true);
    setStatus("engineStatus", "Pocket TTS and Chrome speech recognition are ready. Add a reference voice to continue.");
    progress("Models ready — no separate speech model download needed", 100);
    log("Pocket TTS loaded. Using Chrome built-in speech recognition (no Vosk download).");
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
  // Switch the shared player cleanly from live microphone passthrough to cloned TTS.
  if (liveMicStream) stopLiveMicPlayback();
  if (shouldResume) await stopMicCapture();
  $("speakText").disabled = true;
  $("startListening").disabled = true;
  setBadge("listenBadge", "Speaking…");
  setStatus("loopStatus", "Generating and playing the cloned voice…");
  try {
    const audioChunks = [];
    const metrics = await tts.generate(sentence, {
      voice: voiceRef,
      onChunk: (audio) => audioChunks.push(audio.slice())
    });
    if (!audioChunks.length) throw new Error("Pocket TTS returned no audio chunks.");
    const wavBlob = chunksToWavBlob(audioChunks, tts.sampleRate);
    const audioElement = $("audioPlayer");
    audioElement.pause();
    audioElement.srcObject = null;
    if (lastAudioUrl) URL.revokeObjectURL(lastAudioUrl);
    lastAudioUrl = URL.createObjectURL(wavBlob);
    audioElement.pause();
    audioElement.src = lastAudioUrl;
    audioElement.load();
    audioElement.volume = 1;
    audioElement.muted = false;
    if (audioElement.setSinkId && $("outputDevice").value !== "default") await audioElement.setSinkId($("outputDevice").value);
    setStatus("loopStatus", "Generated " + metrics.audioDuration.toFixed(1) + "s of speech. Starting Chrome audio playback…");
    log("Generated " + audioChunks.length + " chunks (" + metrics.audioDuration.toFixed(1) + "s); playing through the native HTML audio player.");
    try {
      await audioElement.play();
    } catch (playError) {
      audioElement.controls = true;
      setStatus("loopStatus", "Chrome blocked automatic playback. Press Play in the audio player below. " + playError.message);
      log("HTML audio play() blocked: " + playError.name + ": " + playError.message);
      throw playError;
    }
    setStatus("loopStatus", "Playing cloned speech through Chrome native audio…");
    await new Promise((resolve, reject) => {
      const cleanup = () => { audioElement.removeEventListener("ended", done); audioElement.removeEventListener("error", failed); };
      const done = () => { cleanup(); resolve(); };
      const failed = () => { cleanup(); reject(audioElement.error || new Error("HTML audio playback failed.")); };
      audioElement.addEventListener("ended", done, { once: true });
      audioElement.addEventListener("error", failed, { once: true });
      if (audioElement.ended) done();
    });
    setStatus("loopStatus", "Playback finished.");
    log("Chrome audio playback ended: " + sentence);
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
    await speak($("textInput").value);
  } catch (error) { setStatus("loopStatus", "Audio could not start: " + error.message); log("Audio player error: " + error.message); }
});

async function startMicCapture() {
  if (!wantedListening || isSpeaking || recognizer) return;
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    wantedListening = false;
    setStatus("loopStatus", "Chrome speech recognition is unavailable. Open this page in Google Chrome.");
    setBadge("listenBadge", "Recognition unavailable");
    enableControls();
    return;
  }
  try {
    recognizer = new SpeechRecognition();
    recognizer.lang = "en-US";
    recognizer.continuous = false;
    recognizer.interimResults = true;
    recognizer.maxAlternatives = 1;
    recognizer.onstart = () => {
      const track = micPermissionStream?.getAudioTracks?.()[0];
      const micName = track?.label ? " (" + track.label + ")" : "";
      setBadge("listenBadge", "Listening", true);
      setStatus("loopStatus", "Microphone is active" + micName + ". Speak a sentence…");
      log("Recognition started" + micName + ".");
    };
    recognizer.onresult = async (event) => {
      let interim = "";
      let finalText = "";
      // Read only newly delivered results so phrases are not repeated.
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const part = cleanText(event.results[i][0]?.transcript);
        if (event.results[i].isFinal) finalText += (finalText ? " " : "") + part;
        else interim += (interim ? " " : "") + part;
      }

      // Show recognized words immediately in the same field used by Pocket TTS.
      if (interim || finalText) {
        const visibleText = cleanText([finalText, interim].filter(Boolean).join(" "));
        $("transcript").textContent = visibleText;
        $("textInput").value = visibleText;
        $("textInput").dispatchEvent(new Event("input", { bubbles: true }));
      }

      if (finalText && wantedListening && !isSpeaking) {
        const phrase = cleanText(finalText);
        $("transcript").textContent = phrase;
        $("textInput").value = phrase;
        $("textInput").dispatchEvent(new Event("input", { bubbles: true }));
        log("Automatically sent recognized speech to Pocket TTS: " + phrase);
        if (voiceRef) {
          setStatus("loopStatus", "Recognized speech automatically sent to Pocket TTS. Generating your cloned voice…");
          await speak(phrase);
        } else {
          setStatus("loopStatus", "Speech was automatically transcribed into the TTS field. Add a reference voice once to enable automatic spoken replies.");
        }
      }
    };
    recognizer.onerror = (event) => {
      log("Chrome speech recognition error: " + event.error);
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        wantedListening = false;
        setBadge("listenBadge", "Microphone blocked");
        setStatus("loopStatus", "Microphone permission was blocked. Allow microphone access for this GitHub Pages site in Chrome site settings.");
        enableControls();
      } else if (event.error === "audio-capture") {
        wantedListening = false;
        setBadge("listenBadge", "No microphone audio");
        setStatus("loopStatus", "Chrome cannot capture microphone audio. Check Windows input device and Chrome site microphone settings.");
        enableControls();
      } else if (event.error === "no-speech") {
        setStatus("loopStatus", "No speech reached Chrome. Check the selected Windows microphone and its input level. Still listening…");
      } else if (event.error === "network") {
        wantedListening = false;
        setBadge("listenBadge", "Speech service offline");
        setStatus("loopStatus", "Chrome's online speech recognition service returned a network error. The mic may be working, but Chrome cannot transcribe until its speech service is reachable. Check internet, VPN, firewall, or browser restrictions.");
        enableControls();
      }
    };
    recognizer.onend = () => {
      recognizer = null;
      if (wantedListening && !isSpeaking) {
        setTimeout(() => { if (wantedListening && !isSpeaking && !recognizer) startMicCapture(); }, 250);
      } else if (!wantedListening) {
        setBadge("listenBadge", "Stopped");
      }
    };
    recognizer.start();
    enableControls();
  } catch (error) {
    recognizer = null;
    wantedListening = false;
    setStatus("loopStatus", "Could not start Chrome speech recognition: " + error.message);
    setBadge("listenBadge", "Recognition error");
    log("Chrome recognition start error: " + error.message);
    enableControls();
  }
}
async function stopMicCapture() {
  if (recognizer) {
    const current = recognizer;
    recognizer = null;
    current.onend = null;
    current.onresult = null;
    current.onerror = null;
    try { current.stop(); } catch {}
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
    setStatus("micInputStatus", "Meter is monitoring " + (track.label || "the selected input") + ". IMPORTANT: Chrome dictation listens to the Windows default recording device. Set Windows default input to Voicemeeter Output (B1), or Voicemeeter AUX Output (B2) if using B2.");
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
  if (tts) tts.destroy();
  if (liveMicStream) liveMicStream.getTracks().forEach(track => track.stop());
  if (lastAudioUrl) URL.revokeObjectURL(lastAudioUrl);
});
enableControls();

// Populate device choices on page load; Chrome may reveal friendly labels after permission.
refreshInputDevices();
