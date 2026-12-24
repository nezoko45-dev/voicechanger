function perlin1D(x){
  const i=Math.floor(x),f=x-i,fade=f*f*f*(f*(f*6-15)+10);
  const hash=n=>{n=(n<<13)^n;return 1-(((n*(n*n*15731+789221)+1376312589)&0x7fffffff)/1073741824);};
  const a=hash(i)*f,b=hash(i+1)*(f-1);
  return Math.max(-1,Math.min(1,(a+(b-a)*fade)*1.65));
}

class RealtimePSOLAProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.delaySamples = 2048;
    this.ringSize = 32768;
    this.mask = this.ringSize - 1;
    this.inputRing = new Float32Array(this.ringSize);
    this.delayRing = new Float32Array(this.ringSize);
    this.ola = new Float32Array(this.ringSize);
    this.weights = new Float32Array(this.ringSize);
    this.writeIndex = 0;
    this.period = sampleRate / 140;
    this.correlation = new Float32Array(346);
    this.confidence = 0;
    this.smoothedVoicing = 0;
    this.lastMark = -1;
    this.previousSample = 0;
    this.outputMix = 0;
    this.synthesisCenter = NaN;
    this.pitchSemitones = 2;
    this.perlinEnabled = false;
    this.pitchVariation = 0.25;
    this.noiseRate = 0.30;
    this.enabled = true;
    this.markQueue = new Float64Array(64);
    this.periodQueue = new Float32Array(64);
    this.queueRead = 0;
    this.queueWrite = 0;
    this.port.onmessage = event => {
      const data = event.data || {};
      if (Number.isFinite(data.pitchSemitones)) {
        this.pitchSemitones = Math.max(-4, Math.min(12, data.pitchSemitones));
      }
      if (typeof data.enabled === 'boolean') this.enabled = data.enabled;
      if (typeof data.perlinEnabled === 'boolean') this.perlinEnabled = data.perlinEnabled;
      if (Number.isFinite(data.pitchVariation)) this.pitchVariation = Math.max(0, Math.min(0.8, data.pitchVariation));
      if (Number.isFinite(data.noiseRate)) this.noiseRate = Math.max(0.05, Math.min(1, data.noiseRate));
    };
  }

  estimatePeriod() {
    const end = this.writeIndex;
    const count = 512;
    let bestLag = 0;
    let best = -1;
    let energy = 0;
    for (let i = 0; i < count; i++) {
      const x = this.inputRing[(end - (count - i) * 2) & this.mask];
      energy += x * x;
    }
    if (energy / (count / 2) < 0.000012) {
      this.confidence *= 0.7;
      return;
    }
    for (let lag = 69; lag <= 343; lag++) {
      let cross = 0, a2 = 0, b2 = 0;
      for (let i = lag; i < count; i++) {
        const a = this.inputRing[(end - (count - i) * 2) & this.mask];
        const b = this.inputRing[(end - (count - i + lag) * 2) & this.mask];
        cross += a * b;
        a2 += a * a;
        b2 += b * b;
      }
      const score = cross / (Math.sqrt(a2 * b2) + 1e-12);
      this.correlation[lag] = score;
      if (score > best) { best = score; bestLag = lag; }
    }
    if (best > 0.35 && bestLag > 0) {
      const threshold = Math.max(0.38, best * 0.82);
      for (let lag = 70; lag < 343; lag++) {
        const score = this.correlation[lag];
        if (score >= threshold && score >= this.correlation[lag - 1] && score >= this.correlation[lag + 1]) {
          bestLag = lag;
          break;
        }
      }
      const estimate = Math.max(sampleRate / 350, Math.min(sampleRate / 70, bestLag * 2));
      this.period = this.period * 0.72 + estimate * 0.28;
      this.confidence = Math.min(1, Math.max(0, (best - 0.30) / 0.55));
    } else {
      this.confidence *= 0.82;
    }
  }

  enqueueMark(mark) {
    const next = (this.queueWrite + 1) & 63;
    if (next === this.queueRead) this.queueRead = (this.queueRead + 1) & 63;
    this.markQueue[this.queueWrite] = mark;
    this.periodQueue[this.queueWrite] = this.period;
    this.queueWrite = next;
  }

  scheduleGrain(mark, period) {
    if (!this.enabled || this.confidence < 0.40) return;
    const half = Math.max(40, Math.min(700, Math.round(period)));
    const time = mark / sampleRate;
    const wander = this.perlinEnabled ? perlin1D(time * this.noiseRate) * this.pitchVariation : 0;
    const ratio = Math.pow(2, (this.pitchSemitones + wander) / 12);
    if (!Number.isFinite(this.synthesisCenter)) {
      this.synthesisCenter = mark;
    } else {
      this.synthesisCenter += period / ratio;
    }
    const center = Math.round(this.synthesisCenter);
    for (let offset = -half; offset <= half; offset++) {
      const sourceIndex = (mark + offset) & this.mask;
      const targetIndex = (center + offset) & this.mask;
      const phase = offset / half;
      const window = 0.5 + 0.5 * Math.cos(Math.PI * phase);
      this.ola[targetIndex] += this.inputRing[sourceIndex] * window;
      this.weights[targetIndex] += window;
    }
  }

  process(inputs, outputs) {
    const input = inputs[0] && inputs[0][0];
    const output = outputs[0] && outputs[0][0];
    if (!output) return true;
    if (!input) { output.fill(0); return true; }

    for (let i = 0; i < output.length; i++) {
      const x = input[i] || 0;
      const n = this.writeIndex++;
      const writeSlot = n & this.mask;
      this.inputRing[writeSlot] = x;
      this.delayRing[writeSlot] = x;

      if ((n & 255) === 0) this.estimatePeriod();

      const crossing = this.previousSample <= 0 && x > 0;
      const distance = this.lastMark < 0 ? Infinity : n - this.lastMark;
      if (this.confidence >= 0.30) {
        if (this.lastMark < 0 && crossing) {
          this.lastMark = n;
          this.enqueueMark(n);
        } else if (crossing && distance >= this.period * 0.68 && distance <= this.period * 1.34) {
          this.lastMark = n;
          this.enqueueMark(n);
        } else if (distance > this.period * 1.34) {
          this.lastMark = n;
          this.enqueueMark(n);
        }
      } else {
        this.lastMark = -1;
        this.synthesisCenter = NaN;
        this.queueRead = this.queueWrite;
      }
      this.previousSample = x;

      while (this.queueRead !== this.queueWrite) {
        const mark = this.markQueue[this.queueRead];
        const period = this.periodQueue[this.queueRead];
        if (n < mark + period) break;
        this.scheduleGrain(mark, period);
        this.queueRead = (this.queueRead + 1) & 63;
      }

      const readIndex = n - this.delaySamples;
      if (readIndex >= 0) {
        const slot = readIndex & this.mask;
        const weight = this.weights[slot];
        const dry = this.delayRing[slot];
        const synthesized = weight > 0.00001 ? this.ola[slot] / weight : dry;
        // Keep consonants, breaths, and brief pitch-tracker dropouts audible.
        // Fade between the PSOLA grains and latency-matched dry audio instead
        // of outputting digital silence whenever no grain covers a sample.
        const targetMix = this.enabled && this.confidence >= 0.30 && weight > 0.002 ? 1 : 0;
        const mixSmoothing = 1 - Math.exp(-1 / (sampleRate * 0.002));
        this.outputMix += (targetMix - this.outputMix) * mixSmoothing;
        output[i] = dry * (1 - this.outputMix) + synthesized * this.outputMix;
        this.ola[slot] = 0;
        this.weights[slot] = 0;
      } else {
        output[i] = 0;
      }
    }
    return true;
  }
}

registerProcessor('realtime-psola', RealtimePSOLAProcessor);
