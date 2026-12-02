(() => {
  if (window.__PW_VOSK_BRIDGE_INSTALLED) return;
  window.__PW_VOSK_BRIDGE_INSTALLED = true;

  const LIBRARY_URL = "https://cdn.jsdelivr.net/npm/vosk-browser@0.0.8/dist/vosk.js";
  const MODEL_URL = "https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz";
  let libraryPromise = null;
  let modelPromise = null;
  let model = null;
  let recognizer = null;
  let stream = null;
  let context = null;
  let source = null;
  let processor = null;
  let silentGain = null;
  let active = false;
  let resetting = false;
  let stopPromise = Promise.resolve();

  function emit(type, payload = {}) {
    window.postMessage({ source: "PW_VOSK_BRIDGE", type, ...payload }, "*");
  }

  function loadLibrary() {
    if (window.Vosk?.createModel) return Promise.resolve(window.Vosk);
    if (libraryPromise) return libraryPromise;
    libraryPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = LIBRARY_URL;
      script.onload = () => window.Vosk?.createModel ? resolve(window.Vosk) : reject(new Error("Vosk library loaded but its API was not found."));
      script.onerror = () => reject(new Error("Could not load Vosk WASM library from jsDelivr."));
      (document.head || document.documentElement).appendChild(script);
    });
    return libraryPromise;
  }

  async function loadModel() {
    if (model) return model;
    if (!modelPromise) modelPromise = loadLibrary().then(Vosk => Vosk.createModel(MODEL_URL));
    model = await modelPromise;
    return model;
  }

  async function makeRecognizer() {
    const m = await loadModel();
    const next = new m.KaldiRecognizer(context.sampleRate);
    next.on("result", message => {
      if (!active || resetting || next !== recognizer) return;
      const text = (message?.result?.text || "").trim();
      if (!text) return;
      resetting = true;
      emit("FINAL", { text });
      // The controller stops this audio session for generation/playback and
      // creates a fresh KaldiRecognizer when listening resumes.
      resetting = true;
      emit("FINAL", { text });
    });
    });
    next.on("partialresult", message => {
      if (!active || resetting || next !== recognizer) return;
      const text = (message?.result?.partial || "").trim();
      if (text) emit("PARTIAL", { text });
    });
    return next;
  }

  async function stop() {
    active = false;
    resetting = false;
    stopPromise = (async () => {
      try { if (processor) processor.onaudioprocess = null; } catch {}
      try { source?.disconnect(); } catch {}
      try { processor?.disconnect(); } catch {}
      try { silentGain?.disconnect(); } catch {}
      try { stream?.getTracks().forEach(track => track.stop()); } catch {}
      try { await context?.close(); } catch {}
      try { recognizer?.remove?.(); } catch {}
      source = processor = silentGain = stream = context = recognizer = null;
    })();
    await stopPromise;
  }
  async function start() {
    if (active) return;
    await stopPromise;
    active = true;
    resetting = false;
    try {
      emit("STATUS", { message: "Loading Vosk WASM and the English model (first download is about 40 MB)…" });
      const Vosk = await loadLibrary();
      Vosk.setLogLevel?.(-2);
      await loadModel();
      if (!active) return;
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false
      });
      context = new (window.AudioContext || window.webkitAudioContext)();
      await context.resume();
      source = context.createMediaStreamSource(stream);
      processor = context.createScriptProcessor(4096, 1, 1);
      silentGain = context.createGain();
      silentGain.gain.value = 0;
      recognizer = await makeRecognizer();
      if (!active) return;
      processor.onaudioprocess = event => {
        if (!active || resetting || !recognizer) return;
        try { recognizer.acceptWaveform(event.inputBuffer); }
        catch (error) { emit("ERROR", { message: "Audio processing failed: " + (error?.message || String(error)) }); }
      };
      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(context.destination);
      emit("STATUS", { ready: true, message: "Vosk is listening locally. Speak a sentence, then pause briefly." });
    } catch (error) {
      active = false;
      await stop();
      emit("ERROR", { message: error?.message || String(error) });
    }
  }

  window.addEventListener("message", event => {
    if (event.source !== window || event.data?.source !== "PW_VOSK_EXTENSION") return;
    if (event.data.action === "START") start();
    if (event.data.action === "STOP") stop();
  });
})();
