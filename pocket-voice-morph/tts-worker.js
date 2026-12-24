const { parentPort, workerData } = require("node:worker_threads");
const sherpa = require("sherpa-onnx-node");
const path = require("node:path");
const fs = require("node:fs");
let tts = null;
let voice = null;

function ensureEngine() {
  if (tts) return tts;
  const dir = workerData.modelDir;
  const required = ["lm_flow.int8.onnx", "lm_main.int8.onnx", "encoder.onnx", "decoder.int8.onnx", "text_conditioner.onnx", "vocab.json", "token_scores.json"];
  const missing = required.filter(file => !fs.existsSync(path.join(dir, file)));
  if (missing.length) throw new Error("Pocket TTS model is incomplete. Missing: " + missing.join(", "));
  tts = new sherpa.OfflineTts({
    model: {
      pocket: {
        lmFlow: path.join(dir, "lm_flow.int8.onnx"),
        lmMain: path.join(dir, "lm_main.int8.onnx"),
        encoder: path.join(dir, "encoder.onnx"),
        decoder: path.join(dir, "decoder.int8.onnx"),
        textConditioner: path.join(dir, "text_conditioner.onnx"),
        vocabJson: path.join(dir, "vocab.json"),
        tokenScoresJson: path.join(dir, "token_scores.json"),
        voiceEmbeddingCacheCapacity: 12
      },
      debug: false,
      numThreads: Math.max(2, Math.min(6, require("node:os").cpus().length - 1)),
      provider: "cpu"
    },
    maxNumSentences: 1
  });
  return tts;
}

parentPort.on("message", message => {
  const { id, type, payload } = message;
  try {
    if (type === "load-voice") {
      const wave = sherpa.readWave(payload.wavPath);
      if (!wave.samples || wave.samples.length < 1000) throw new Error("The WAV file appears to be empty or invalid.");
      voice = { samples: wave.samples, sampleRate: wave.sampleRate };
      parentPort.postMessage({ id, result: { ok: true, sampleRate: wave.sampleRate, duration: wave.samples.length / wave.sampleRate } });
      return;
    }
    if (type === "synthesize") {
      if (!voice) throw new Error("Load your reference WAV first.");
      const engine = ensureEngine();
      const generationConfig = new sherpa.GenerationConfig({
        speed: 1.0,
        referenceAudio: voice.samples,
        referenceSampleRate: voice.sampleRate,
        numSteps: 5,
        extra: { max_reference_audio_len: 12 }
      });
      const audio = engine.generate({ text: payload.text, generationConfig });
      const samples = new Float32Array(audio.samples);
      parentPort.postMessage({ id, result: { samples, sampleRate: audio.sampleRate } }, [samples.buffer]);
      return;
    }
    throw new Error("Unknown Pocket TTS worker command: " + type);
  } catch (error) {
    parentPort.postMessage({ id, error: error.message || String(error) });
  }
});