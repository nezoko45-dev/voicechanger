import { pipeline } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.0.0-next.2';

const MODEL_ID = 'onnx-community/KittenTTS-Nano-v0.8-ONNX';
let tts = null;

function reportProgress(p = {}) {
  const raw = Number(p.progress);
  const fraction = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw > 1 ? raw / 100 : raw)) : null;
  self.postMessage({
    type: 'progress',
    progress: fraction,
    stage: p.status === 'progress' || p.status === 'progress_total' ? 'Downloading Kitten Nano' : p.status === 'done' ? 'File downloaded; preparing Kitten Nano' : 'Loading Kitten Nano',
    file: p.file || p.name || ''
  });
}

self.onmessage = async (e) => {
  const { id, type, data } = e.data;
  try {
    if (type === 'load') {
      self.postMessage({ type: 'stage', stage: 'Loading Kitten TTS Nano (15M parameters)…' });
      tts = await pipeline('text-to-speech', MODEL_ID, {
        progress_callback: reportProgress,
        device: 'wasm'
      });
      self.postMessage({ id, type: 'complete', sampleRate: 24000 });
    } else if (type === 'generate') {
      if (!tts) throw new Error('Kitten Nano is not loaded');
      const result = await tts(data.text);
      const audio = result.audio instanceof Float32Array ? result.audio : new Float32Array(result.audio);
      const buffer = audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength);
      self.postMessage({ id, type: 'complete', waveform: buffer, sampleRate: result.sampling_rate || 24000 }, [buffer]);
    } else {
      throw new Error('Unknown request: ' + type);
    }
  } catch (err) {
    self.postMessage({ id, type: 'error', message: err.message || String(err), stack: err.stack });
  }
};