(() => {
  if (window.__pocketWebDictationInstalled) return;
  window.__pocketWebDictationInstalled = true;

  // Chrome's prefixed Web Speech API only; no generic fallback.
  const SpeechRecognition = window.webkitSpeechRecognition;
  let recognition = null;
  let running = false;
  let busy = false;
  let restartTimer = null;
  let speechWatchdog = null;
  let speechSessionStartedAt = 0;
  let lastTranscriptAt = 0;
  let phraseTimer = null;
  let latestPhrase = "";
  let finalPhraseBuffer = "";
  let interimPhraseBuffer = "";
  let lastSpeechAt = 0;
  let generationStartedAt = 0;
  let statusNode = null;
  let micStream = null;
  let audioContext = null;
  let analyser = null;
  let meterFrame = null;
  let silenceObserved = false;
  let micHasSpoken = false;
  let silenceRestarted = false;
  const PAUSE_MS = 2500;

  function showStatus(message) {
    if (!statusNode || !statusNode.isConnected) {
      statusNode = document.createElement("div");
      statusNode.id = "pocketweb-dictation-status";
      Object.assign(statusNode.style, {
        position:"fixed", right:"16px", bottom:"16px", zIndex:"2147483647",
        background:"#111827", color:"#fff", padding:"10px 14px", borderRadius:"10px",
        font:"13px system-ui,sans-serif", maxWidth:"320px", boxShadow:"0 4px 20px #0004"
      });
      document.documentElement.appendChild(statusNode);
    }
    statusNode.textContent = "VoiceChanger Dictation: " + message;
  }

  function findTextBox() {
    const candidates = [...document.querySelectorAll("textarea,[contenteditable=true],[role=textbox],input:not([type]),input[type=text]")];
    const usable = candidates.filter(el => {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && !el.disabled && !el.readOnly &&
        style.visibility !== "hidden" && style.display !== "none";
    });
    const score = el => {
      const hint = [
        el.getAttribute("placeholder"), el.getAttribute("aria-label"),
        el.getAttribute("name"), el.getAttribute("data-placeholder"),
        el.id, el.className
      ].join(" ").toLowerCase();
      let points = el.tagName === "TEXTAREA" ? 30 : (el.isContentEditable ? 20 : 0);
      if (/text|speech|script|prompt|enter|type|message|input/.test(hint)) points += 25;
      if (/search|email|password|voice name|language/.test(hint)) points -= 50;
      if (el.getAttribute("role") === "textbox") points += 10;
      return points;
    };
    return usable.sort((a,b) => score(b) - score(a))[0] || null;
  }

  function findGenerateButton() {
    const buttons = [...document.querySelectorAll("button,[role=button],input[type=button],input[type=submit]")];
    return buttons.find(el => {
      const text = (el.innerText || el.textContent || el.value || "").trim().toLowerCase();
      return text.includes("generate speech") || text === "generate" || text.includes("generate audio");
    });
  }

  function setText(el, text) {
    el.focus();
    if (el.isContentEditable || el.getAttribute("contenteditable") === "true") {
      el.textContent = text;
    } else {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, text); else el.value = text;
    }
    try {
      el.dispatchEvent(new InputEvent("input", { bubbles:true, inputType:"insertText", data:text }));
    } catch {
      el.dispatchEvent(new Event("input", { bubbles:true }));
    }
    el.dispatchEvent(new Event("change", { bubbles:true }));
  }

  function stopRecognition() {
    clearTimeout(restartTimer);
    clearTimeout(phraseTimer);
    clearTimeout(speechWatchdog);
    const oldRecognition = recognition;
    recognition = null;
    try { oldRecognition?.stop(); } catch {}
  }

  function stopMicrophoneMeter() {
    if (meterFrame !== null) cancelAnimationFrame(meterFrame);
    meterFrame = null;
    try { audioContext?.close(); } catch {}
    audioContext = null;
    analyser = null;
    if (micStream) micStream.getTracks().forEach(track => track.stop());
    micStream = null;
  }

  async function startMicrophoneMeter() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("getUserMedia is unavailable here. Open PocketWebTools in a secure, supported Chrome tab.");
    }
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    audioContext = new (window.AudioContext || window.webkitAudioContext)();
    const source = audioContext.createMediaStreamSource(micStream);
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    const meter = () => {
      if (!running || !analyser) return;
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i++) {
        const normalized = (samples[i] - 128) / 128;
        sum += normalized * normalized;
      }
      const rms = Math.sqrt(sum / samples.length);
      // The stream is used to detect actual microphone activity and silence.
      // SpeechRecognition supplies the transcript because it cannot accept a getUserMedia stream.
      const now = Date.now();
      if (rms > 0.018) {
        lastSpeechAt = now;
        micHasSpoken = true;
        silenceRestarted = false;
        silenceObserved = false;
        if (latestPhrase) armSilenceTimer();
      } else if (micHasSpoken && now - lastSpeechAt >= PAUSE_MS) {
        if (latestPhrase && !silenceObserved) {
          // Final transcript exists: let the normal 2.5-second phrase timer process it.
          silenceObserved = true;
          armSilenceTimer();
        } else if (!latestPhrase && !busy && running && recognition && !silenceRestarted) {
          // No final transcript arrived after a real pause. Recycle the Web Speech
          // session once per silence period; getUserMedia remains the audio-level
          // watchdog and the next sound re-arms this recovery.
          silenceRestarted = true;
          const oldRecognition = recognition;
          recognition = null;
          try { oldRecognition.stop(); } catch {}
          clearTimeout(restartTimer);
          restartTimer = setTimeout(() => {
            if (running && !busy && !recognition) startRecognition();
          }, 250);
        }
      }
      meterFrame = requestAnimationFrame(meter);
    };
    meterFrame = requestAnimationFrame(meter);
  }

  function flushPendingPhrase() {
    const phrase = latestPhrase.trim();
    latestPhrase = "";
    finalPhraseBuffer = "";
    interimPhraseBuffer = "";
    silenceObserved = false;
    clearTimeout(phraseTimer);
    if (phrase) processPhrase(phrase);
  }

  function armSilenceTimer() {
    clearTimeout(phraseTimer);
    if (!latestPhrase) return;
    phraseTimer = setTimeout(() => {
      const remaining = PAUSE_MS - (Date.now() - lastSpeechAt);
      if (remaining > 0) {
        phraseTimer = setTimeout(() => {
          if (Date.now() - lastSpeechAt >= PAUSE_MS && latestPhrase) flushPendingPhrase();
          else armSilenceTimer();
        }, remaining);
        return;
      }
      flushPendingPhrase();
    }, PAUSE_MS);
  }

  function schedulePhrase(text) {
    latestPhrase = text.trim();
    lastSpeechAt = Date.now();
    armSilenceTimer();
  }

  function isVisible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
  }

  function findResultPlayButton(phrase) {
    // PocketWebTools places the newest generated result FIRST in its result
    // stack. The first eligible player is therefore the youngest result; using
    // the last button was selecting an older result lower in the DOM.
    const buttons = [...document.querySelectorAll("button,[role=button],input[type=button]")].filter(isVisible);
    const playButtons = buttons.filter(el => {
      const text = (el.innerText || el.textContent || el.value || "").trim().toLowerCase();
      const label = (el.getAttribute("aria-label") || el.title || "").trim().toLowerCase();
      const icon = (el.querySelector("svg use")?.getAttribute("href") ||
        el.querySelector("svg use")?.getAttributeNS("http://www.w3.org/1999/xlink", "href") || "").toLowerCase();
      return text === "play" || label === "play" || label.includes("play audio") ||
        label.includes("play result") || icon.includes("play");
    });
    const eligible = playButtons.filter(button => {
      let node = button;
      for (let depth = 0; node && depth < 7; depth++, node = node.parentElement) {
        const text = (node.innerText || node.textContent || "").toLowerCase();
        if (text.includes("reference audio") || text.includes("upload reference")) return false;
      }
      return true;
    });
    return eligible[0] || null;
  }
  async function waitForResultPlayButton(phrase, timeoutMs = 60000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (!running) return null;
      const button = findResultPlayButton(phrase);
      // Prefer a newly-created Play control. Some versions of the page reuse an
      // existing result card, so after a short render grace period accept the
      // latest visible non-reference Play control even if its node was reused.
      if (button && generationStartedAt && button.getAttribute("data-pw-seen") !== "old") return button;
      // PocketWebTools can reuse the same bottom result-player button between
      // generations. In that case it is still marked "old", even though it now
      // controls the new output, and the result card may not repeat the phrase.
      // After allowing the page time to generate/render, accept the last visible
      // non-reference Play control as the reused result player.
      if (button && generationStartedAt && Date.now() - generationStartedAt > 5000) return button;
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    return null;
  }

  function audioSnapshot() {
    return new Map([...document.querySelectorAll("audio,video")].map(el => [
      el,
      el.currentSrc || el.src || el.querySelector("source")?.src || ""
    ]));
  }

  function newestGeneratedAudio(before) {
    const candidates = [...document.querySelectorAll("audio,video")].filter(el => {
      const src = el.currentSrc || el.src || el.querySelector("source")?.src || "";
      return src && (!before.has(el) || before.get(el) !== src);
    });
    return candidates[candidates.length - 1] || null;
  }

  async function waitForNewestAudio(before, timeoutMs = 120000) {
    const started = Date.now();
    while (running && Date.now() - started < timeoutMs) {
      const audio = newestGeneratedAudio(before);
      if (audio && (audio.readyState >= 1 || audio.duration > 0)) return audio;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return null;
  }

  async function playAndWait(audio) {
    if (!audio) throw new Error("The newest generated audio player was not found.");
    try {
      if (audio.paused || audio.ended) {
        audio.currentTime = 0;
        await audio.play();
      }
    } catch (error) {
      // If the site already started playback, do not treat a rejected duplicate
      // play() request as a generation failure.
      if (audio.paused) throw new Error("Could not start the newest audio result: " + (error?.message || "playback was blocked."));
    }
    showStatus("Playing the newest generated result…");
    const started = Date.now();
    while (running && Date.now() - started < 180000) {
      if (audio.ended) return;
      if (audio.paused && audio.currentTime > 0 && audio.duration > 0 &&
          audio.duration - audio.currentTime < 0.35) return;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    if (running) throw new Error("Playback did not finish within 3 minutes.");
  }

  async function waitForPlaybackToFinishCustom(playButton) {
    const started = Date.now();
    let sawPause = false;
    while (running && Date.now() - started < 180000) {
      const label = (playButton.getAttribute("aria-label") || playButton.title || playButton.textContent || "").toLowerCase();
      const icon = (playButton.querySelector("svg use")?.getAttribute("href") ||
        playButton.querySelector("svg use")?.getAttributeNS("http://www.w3.org/1999/xlink", "href") || "").toLowerCase();
      if (label.includes("pause") || icon.includes("pause")) sawPause = true;
      if (sawPause && (label.includes("play") || icon.includes("play"))) return;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    if (running) throw new Error("Could not confirm that the newest result finished playing.");
  }

  async function processPhrase(phrase) {
    if (!running || busy || !phrase) return;
    busy = true;
    stopRecognition();
    try {
      showStatus('Generating: "' + phrase.slice(0, 70) + (phrase.length > 70 ? "…" : "") + '"');
      const box = findTextBox();
      const button = findGenerateButton();
      if (!box || !button) throw new Error("Could not find the text box or Generate Speech button on this page.");
      clearTimeout(phraseTimer);
      latestPhrase = "";

      // Snapshot every current player before generating. The result we accept
      // must have a newly-added audio node or a changed audio source, so an old
      // reference/player result can never win merely because it is last on screen.
      const previousAudio = audioSnapshot();
      document.querySelectorAll("button,[role=button],input[type=button]").forEach(el => {
        const label = (el.innerText || el.textContent || el.value || el.getAttribute("aria-label") || el.title || "").trim().toLowerCase();
        if (label === "play" || label.includes("play audio") || label.includes("play result")) el.setAttribute("data-pw-seen", "old");
      });
      generationStartedAt = Date.now();
      setText(box, phrase);
      button.click();
      showStatus("Generating speech — waiting for a new audio result…");

      const newestAudio = await waitForNewestAudio(previousAudio);
      if (!running) return;
      if (newestAudio) {
        await playAndWait(newestAudio);
      } else {
        // Fallback for a page build that uses a custom player without an
        // exposed audio element. Only use the last visible non-reference Play
        // control, and never fall back until generation had time to complete.
        const playButton = await waitForResultPlayButton(phrase, 120000);
        if (!running) return;
        if (!playButton) throw new Error("No new audio player appeared after generation. Check that the voice model finished loading.");
        showStatus("Playing the newest visible result…");
        playButton.removeAttribute("data-pw-seen");
        playButton.click();
        await new Promise(resolve => setTimeout(resolve, 700));
        const activeAudio = [...document.querySelectorAll("audio,video")].filter(el => !el.paused && !el.ended);
        if (activeAudio.length) await playAndWait(activeAudio[activeAudio.length - 1]);
        else await waitForPlaybackToFinishCustom(playButton);
      }
    } catch (error) {
      showStatus(error.message || "Something went wrong.");
      await new Promise(resolve => setTimeout(resolve, 1800));
    } finally {
      busy = false;
      if (running) {
        clearTimeout(restartTimer);
        restartTimer = setTimeout(() => { if (running && !busy && !recognition) startRecognition(); }, 300);
      }
    }
  }

  function startRecognition() {
    if (!running || busy) return;
    if (!SpeechRecognition) {
      showStatus("Chrome Speech Recognition (webkitSpeechRecognition) is unavailable. Open this page in desktop Google Chrome.");
      running = false; stopMicrophoneMeter(); return;
    }
    const instance = new SpeechRecognition();
    recognition = instance;
    instance.continuous = true;
    instance.interimResults = true;
    instance.lang = document.documentElement.lang || navigator.language || "en-US";
    instance.onaudiostart = () => {
      if (instance === recognition && running) showStatus("Chrome has opened the microphone and is receiving audio…");
    };
    instance.onsoundstart = () => {
      if (instance === recognition && running) showStatus("Microphone audio detected — listening for speech…");
    };
    instance.onspeechstart = () => {
      if (instance !== recognition || !running) return;
      speechSessionStartedAt = Date.now();
      lastTranscriptAt = 0;
      clearTimeout(speechWatchdog);
      showStatus("Speech detected — transcribing…");
      // Chrome can leave a recognition session stuck in the transcribing state.
      // If it produces no transcript, recycle only that session and keep listening.
      speechWatchdog = setTimeout(() => {
        if (instance !== recognition || !running || busy) return;
        if (!lastTranscriptAt && Date.now() - speechSessionStartedAt >= 7000) {
          showStatus("Chrome transcription stalled — restarting recognition…");
          recognition = null;
          try { instance.abort(); } catch { try { instance.stop(); } catch {} }
          clearTimeout(restartTimer);
          restartTimer = setTimeout(() => {
            if (running && !busy && !recognition) startRecognition();
          }, 350);
        }
      }, 7200);
    };
    instance.onspeechend = () => {
      if (instance !== recognition || !running) return;
      showStatus("Speech ended — finalizing transcript…");
      // Allow Chrome a short grace period to deliver its final result.
      clearTimeout(speechWatchdog);
      speechWatchdog = setTimeout(() => {
        if (instance !== recognition || !running || busy) return;
        if (!lastTranscriptAt) {
          showStatus("No transcript returned — restarting Chrome recognition…");
          recognition = null;
          try { instance.abort(); } catch { try { instance.stop(); } catch {} }
          clearTimeout(restartTimer);
          restartTimer = setTimeout(() => {
            if (running && !busy && !recognition) startRecognition();
          }, 350);
        }
      }, 2200);
    };
    instance.onaudioend = () => {
      if (instance === recognition && running && !busy) showStatus("Chrome audio capture ended — restarting microphone recognition…");
    };
    instance.onnomatch = () => {
      if (instance === recognition && running) showStatus("Audio received, but Chrome could not recognize the words. Speak closer to the mic.");
    };
    instance.onresult = event => {
      if (instance !== recognition || !running || busy) return;
      clearTimeout(speechWatchdog);
      lastTranscriptAt = Date.now();
      let receivedSpeech = false;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const transcript = (event.results[i][0]?.transcript || "").trim();
        if (!transcript) continue;
        receivedSpeech = true;
        if (event.results[i].isFinal) {
          finalPhraseBuffer = (finalPhraseBuffer + " " + transcript).trim();
          interimPhraseBuffer = "";
        } else {
          // Keep the latest interim hypothesis. Chrome may not emit isFinal
          // reliably before a continuous session ends, so silence finalizes it.
          interimPhraseBuffer = transcript;
        }
      }
      if (!receivedSpeech) return;
      if (interimPhraseBuffer) {
        speechWatchdog = setTimeout(() => {
          if (instance !== recognition || !running || busy) return;
          if (Date.now() - lastTranscriptAt >= 6500) {
            showStatus("Transcript stopped updating — restarting recognition…");
            recognition = null;
            try { instance.abort(); } catch { try { instance.stop(); } catch {} }
            clearTimeout(restartTimer);
            restartTimer = setTimeout(() => {
              if (running && !busy && !recognition) startRecognition();
            }, 350);
          }
        }, 6800);
      }
      const combined = [finalPhraseBuffer, interimPhraseBuffer].filter(Boolean).join(" ").trim();
      if (!combined) return;
      schedulePhrase(combined);
      const box = findTextBox();
      if (box) setText(box, combined);
      showStatus((interimPhraseBuffer ? "Dictating: " : "Speech captured: ") + combined.slice(0, 55));
    };
    instance.onerror = event => {
      if (instance !== recognition || !running) return;
      clearTimeout(speechWatchdog);
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        // Permission errors cannot be fixed by looping start(); require the user
        // to grant microphone/speech permission and press Start again.
        showStatus("Speech recognition permission blocked. Allow microphone access, then press Start again.");
        running = false;
        stopMicrophoneMeter();
        clearTimeout(restartTimer);
        recognition = null;
        try { instance.stop(); } catch {}
        return;
      }
      const detail = event.error === "no-speech" ? "Chrome received no recognizable speech (check the selected microphone and input level)" :
        event.error === "audio-capture" ? "Chrome could not capture audio. Check Windows microphone selection and Chrome site microphone permission" :
        event.error === "network" ? "Chrome speech service network error" :
        event.error === "aborted" ? "Recognition was interrupted" :
        "Chrome Speech Recognition error: " + event.error;
      showStatus(detail + " — restarting recognition…");
      // Chrome normally fires onend after onerror. Force a stop so that even
      // errors that do not naturally close the session reach the restart path.
      try { instance.stop(); } catch {}
    };
    instance.onend = () => {
      if (instance !== recognition || !running || busy) return;
      recognition = null;
      clearTimeout(speechWatchdog);
      clearTimeout(restartTimer);
      restartTimer = setTimeout(() => {
        if (running && !busy && !recognition) startRecognition();
      }, 700);
    };
    try {
      instance.start();
      showStatus("Chrome Speech Recognition started. Speak now; audio and speech detection will be shown here.");
    } catch (error) {
      showStatus("Could not start browser speech recognition: " + (error?.message || "retrying") + ".");
      clearTimeout(restartTimer);
      restartTimer = setTimeout(() => {
        if (running && !busy && instance === recognition) { recognition = null; startRecognition(); }
      }, 1200);
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.action === "START") {
      if (!SpeechRecognition) { sendResponse({message:"Chrome Speech Recognition (webkitSpeechRecognition) is unavailable. Open this page in desktop Google Chrome."}); return; }
      if (running) { sendResponse({message:"Already listening."}); return; }
      running = true; busy = false;
      // Start Web Speech directly from the user's Start click. Requiring a
      // separate getUserMedia stream here could fail after the popup-to-tab
      // message loses transient user activation, preventing all dictation.
      startRecognition();
      sendResponse({message:"Starting Chrome speech recognition. Allow microphone access if prompted."});
      return;
    }
    if (message?.action === "STOP") {
      running = false;
      busy = false;
      latestPhrase = "";
      finalPhraseBuffer = "";
      interimPhraseBuffer = "";
      lastSpeechAt = 0;
      stopRecognition();
      stopMicrophoneMeter();
      showStatus("Stopped.");
      sendResponse({ message:"Listening stopped." });
    }
  });
})();