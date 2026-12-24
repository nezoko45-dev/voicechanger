function perlin1D(x){
  const i=Math.floor(x),f=x-i,fade=f*f*f*(f*(f*6-15)+10);
  const hash=n=>{n=(n<<13)^n;return 1-(((n*(n*n*15731+789221)+1376312589)&0x7fffffff)/1073741824);};
  const a=hash(i)*f,b=hash(i+1)*(f-1);
  return Math.max(-1,Math.min(1,(a+(b-a)*fade)*1.65));
}

class PhaseVocoderProcessor extends AudioWorkletProcessor {
  constructor(){
    super();
    this.N=2048; this.H=256; this.half=this.N/2;
    this.inputRing=new Float32Array(this.N*4);
    this.outputRing=new Float32Array(this.N*8);
    this.normRing=new Float32Array(this.N*8);
    this.window=new Float32Array(this.N);
    this.re=new Float32Array(this.N); this.im=new Float32Array(this.N);
    this.prevPhase=new Float32Array(this.half+1);
    this.synthPhase=new Float64Array(this.half+1);
    this.mag=new Float32Array(this.half+1);
    this.analysisPhase=new Float32Array(this.half+1);
    this.peakOf=new Int16Array(this.half+1);
    this.inputSpectrumRe=new Float32Array(this.N); this.inputSpectrumIm=new Float32Array(this.N);
    this.phaseInitialized=false;
    this.instFreq=new Float32Array(this.half+1);
    this.write=0; this.sinceFrame=0;
    this.pitchSemitones=8.009; this.pitchVariation=0.25;
    this.noiseRate=0.30; this.perlinEnabled=true;
    this.enabled=true;
    for(let i=0;i<this.N;i++) this.window[i]=0.5-0.5*Math.cos(2*Math.PI*i/(this.N-1));
    this.port.onmessage=e=>{
      const d=e.data||{};
      if(Number.isFinite(d.pitchSemitones)) this.pitchSemitones=Math.max(-4,Math.min(12,d.pitchSemitones));
      if(Number.isFinite(d.pitchVariation)) this.pitchVariation=Math.max(0,Math.min(.8,d.pitchVariation));
      if(Number.isFinite(d.noiseRate)) this.noiseRate=Math.max(.05,Math.min(1,d.noiseRate));
      if(typeof d.perlinEnabled==='boolean') this.perlinEnabled=d.perlinEnabled;
      if(typeof d.enabled==='boolean') this.enabled=d.enabled;
    };
  }
  fft(inv=false){
    const n=this.N;
    for(let i=1,j=0;i<n;i++){
      let bit=n>>1; for(;j&bit;bit>>=1)j^=bit; j^=bit;
      if(i<j){let t=this.re[i];this.re[i]=this.re[j];this.re[j]=t;t=this.im[i];this.im[i]=this.im[j];this.im[j]=t;}
    }
    for(let len=2;len<=n;len<<=1){
      const angle=(inv?2:-2)*Math.PI/len,wr0=Math.cos(angle),wi0=Math.sin(angle);
      for(let i=0;i<n;i+=len){
        let wr=1,wi=0;
        for(let j=0;j<len/2;j++){
          const u=i+j,v=u+len/2,tr=this.re[v]*wr-this.im[v]*wi,ti=this.re[v]*wi+this.im[v]*wr;
          this.re[v]=this.re[u]-tr;this.im[v]=this.im[u]-ti;this.re[u]+=tr;this.im[u]+=ti;
          const nw=wr*wr0-wi*wi0;wi=wr*wi0+wi*wr0;wr=nw;
        }
      }
    }
    if(inv)for(let i=0;i<n;i++){this.re[i]/=n;this.im[i]/=n;}
  }
  processFrame(){
    const N=this.N,H=this.H,half=this.half,start=this.write-N;
    for(let i=0;i<N;i++){this.re[i]=this.inputRing[(start+i)&(this.inputRing.length-1)]*this.window[i];this.im[i]=0;}
    this.fft(false);
    const time=this.write/sampleRate;
    const wander=this.perlinEnabled?perlin1D(time*this.noiseRate)*this.pitchVariation:0;
    const ratio=Math.pow(2,(this.pitchSemitones+wander)/12);
    this.mag.fill(0);this.instFreq.fill(0);
    const twoPi=2*Math.PI;
    for(let k=0;k<=half;k++){
      const phase=Math.atan2(this.im[k],this.re[k]);
      const expected=twoPi*k*H/N;
      let delta=phase-this.prevPhase[k]-expected;
      delta-=twoPi*Math.round(delta/twoPi);
      this.prevPhase[k]=phase;
      const omega=twoPi*k/N+delta/H;
      this.instFreq[k]=omega*ratio;
      this.mag[k]=Math.hypot(this.re[k],this.im[k]);
      this.analysisPhase[k]=phase;
    }
    // Assign each bin to its nearest local spectral peak. Phase locking keeps
    // neighboring harmonics coherent instead of giving every bin an unrelated phase.
    for(let k=0;k<=half;k++){
      let peak=k;
      if(k>0&&k<half){
        let left=k,right=k;
        while(left>1&&this.mag[left-1]>this.mag[left])left--;
        while(right<half-1&&this.mag[right+1]>this.mag[right])right++;
        peak=this.mag[left]>=this.mag[right]?left:right;
      }
      this.peakOf[k]=peak;
    }
    this.re.fill(0);this.im.fill(0);
    for(let k=0;k<=half;k++){
      const outBin=k*ratio;
      if(outBin>half-1)continue;
      const mag=this.mag[k];
      if(mag<1e-9)continue;
      const peak=this.peakOf[k];
      const peakPhase=this.phaseInitialized?this.synthPhase[peak]+this.instFreq[peak]*H:this.analysisPhase[peak];
      if(k===peak)this.synthPhase[k]=peakPhase;
      let relative=this.analysisPhase[k]-this.analysisPhase[peak];
      relative-=twoPi*Math.round(relative/twoPi);
      const phase=peakPhase+relative;
      const lo=Math.floor(outBin),frac=outBin-lo;
      const c=Math.cos(phase)*mag,s=Math.sin(phase)*mag;
      const a=1-frac,b=frac;
      this.re[lo]+=c*a;this.im[lo]+=s*a;
      if(lo+1<=half){this.re[lo+1]+=c*b;this.im[lo+1]+=s*b;}
    }
    // Restore Hermitian symmetry so the inverse FFT produces real audio.
    for(let k=1;k<half;k++){this.re[N-k]=this.re[k];this.im[N-k]=-this.im[k];}
    this.im[0]=0;this.im[half]=0;
    this.phaseInitialized=true;
    this.fft(true);
    const ringMask=this.outputRing.length-1;
    const frameStart=(this.write-N)&ringMask;
    for(let i=0;i<N;i++){
      const p=(frameStart+i)&ringMask,w=this.window[i];
      this.outputRing[p]+=this.re[i]*w;
      this.normRing[p]+=w*w;
    }
  }
  process(inputs,outputs){
    const x=inputs[0]?.[0],y=outputs[0]?.[0];if(!y)return true;
    if(!x){y.fill(0);return true;}
    for(let i=0;i<y.length;i++){
      const v=x[i]||0,p=this.write&(this.inputRing.length-1);
      this.inputRing[p]=v;this.write++;this.sinceFrame++;
      if(this.sinceFrame>=this.H&&this.write>=this.N){
        this.sinceFrame=0;
        this.processFrame();
      }
      const outIndex=(this.write-this.N)&(this.outputRing.length-1);
      const norm=this.normRing[outIndex];
      const processed=norm>1e-7?this.outputRing[outIndex]/norm:0;
      y[i]=this.enabled?processed:v;
      this.outputRing[outIndex]=0;this.normRing[outIndex]=0;
    }
    return true;
  }
}
registerProcessor('phase-vocoder-pitch',PhaseVocoderProcessor);
