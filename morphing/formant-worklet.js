function perlin1D(x){
  const i=Math.floor(x),f=x-i,fade=f*f*f*(f*(f*6-15)+10);
  const hash=n=>{n=(n<<13)^n;return 1-(((n*(n*n*15731+789221)+1376312589)&0x7fffffff)/1073741824);};
  const a=hash(i)*f,b=hash(i+1)*(f-1);
  return Math.max(-1,Math.min(1,(a+(b-a)*fade)*1.65));
}

class FormantMorphProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.N=1024; this.H=256; this.mask=this.N-1;
    this.input=new Float32Array(this.N);
    this.outputRing=new Float32Array(this.N*4);
    this.normRing=new Float32Array(this.N*4);
    this.write=0; this.read=0; this.sinceFrame=0;
    this.frame=new Float32Array(this.N);
    this.re=new Float32Array(this.N); this.im=new Float32Array(this.N);
    this.window=new Float32Array(this.N);
    this.envelope=new Float32Array(this.N/2+1);
    this.gain=new Float32Array(this.N/2+1);
    this.formantRatio=1.18; this.mix=1;
    this.perlinEnabled=false; this.formantVariation=0.015; this.noiseRate=0.30;
    for(let i=0;i<this.N;i++) this.window[i]=0.5-0.5*Math.cos(2*Math.PI*i/(this.N-1));
    this.port.onmessage=e=>{
      const d=e.data||{};
      if(Number.isFinite(d.formantRatio)) this.formantRatio=Math.max(1,Math.min(1.4,d.formantRatio));
      if(Number.isFinite(d.mix)) this.mix=Math.max(0,Math.min(1,d.mix));
      if(typeof d.perlinEnabled==='boolean') this.perlinEnabled=d.perlinEnabled;
      if(Number.isFinite(d.formantVariation)) this.formantVariation=Math.max(0,Math.min(0.05,d.formantVariation));
      if(Number.isFinite(d.noiseRate)) this.noiseRate=Math.max(0.05,Math.min(1,d.noiseRate));
    };
  }
  fft(inv=false){
    const n=this.N;
    for(let i=1,j=0;i<n;i++){let bit=n>>1;for(;j&bit;bit>>=1)j^=bit;j^=bit;if(i<j){let t=this.re[i];this.re[i]=this.re[j];this.re[j]=t;t=this.im[i];this.im[i]=this.im[j];this.im[j]=t;}}
    for(let len=2;len<=n;len<<=1){
      const angle=(inv?2:-2)*Math.PI/len, wr0=Math.cos(angle),wi0=Math.sin(angle);
      for(let i=0;i<n;i+=len){let wr=1,wi=0;for(let j=0;j<len/2;j++){const u=i+j,v=u+len/2,tr=this.re[v]*wr-this.im[v]*wi,ti=this.re[v]*wi+this.im[v]*wr;this.re[v]=this.re[u]-tr;this.im[v]=this.im[u]-ti;this.re[u]+=tr;this.im[u]+=ti;const nw=wr*wr0-wi*wi0;wi=wr*wi0+wi*wr0;wr=nw;}}
    }
    if(inv)for(let i=0;i<n;i++){this.re[i]/=n;this.im[i]/=n;}
  }
  analyzeFrame(){
    const N=this.N,half=N/2;
    for(let i=0;i<N;i++){this.re[i]=this.frame[i]*this.window[i];this.im[i]=0;}
    this.fft(false);
    const mag=new Float32Array(half+1);
    for(let k=0;k<=half;k++)mag[k]=Math.hypot(this.re[k],this.im[k]);
    // Smooth the short-term spectrum to isolate its vocal-tract/formant envelope.
    for(let k=0;k<=half;k++){let sum=0,w=0;for(let d=-6;d<=6;d++){const q=k+d;if(q>=0&&q<=half){const ww=7-Math.abs(d);sum+=mag[q]*ww;w+=ww;}}this.envelope[k]=sum/(w||1);}
    const time=this.write/sampleRate;
    const wander=this.perlinEnabled?perlin1D(time*this.noiseRate+37.1)*this.formantVariation:0;
    const ratio=Math.max(1,Math.min(1.4,this.formantRatio+wander));
    for(let k=0;k<=half;k++){
      const source=k/ratio,lo=Math.floor(source),frac=source-lo;
      const a=this.envelope[Math.min(half,lo)],b=this.envelope[Math.min(half,lo+1)];
      const shifted=a+(b-a)*frac;
      // Clamp correction to avoid boosting noise or creating harsh spectral holes.
      this.gain[k]=Math.max(0.78,Math.min(1.28,(shifted+0.00002)/(this.envelope[k]+0.00002)));
    }
    for(let k=0;k<=half;k++){const g=1+(this.gain[k]-1)*this.mix;this.re[k]*=g;this.im[k]*=g;if(k>0&&k<half){this.re[N-k]*=g;this.im[N-k]*=g;}}
    this.fft(true);
    for(let i=0;i<N;i++){
      const pos=(this.read+i)&(this.outputRing.length-1);
      const w=this.window[i];
      this.outputRing[pos]+=this.re[i]*w;
      this.normRing[pos]+=w*w;
    }
    this.read=(this.read+this.H)&(this.outputRing.length-1);
  }
  process(inputs,outputs){
    const x=inputs[0]?.[0],y=outputs[0]?.[0];if(!y)return true;
    if(!x){y.fill(0);return true;}
    for(let i=0;i<y.length;i++){
      this.input[this.write&this.mask]=x[i]||0;
      this.frame[this.write&this.mask]=x[i]||0;
      this.write++;this.sinceFrame++;
      if(this.sinceFrame>=this.H&&this.write>=this.N){this.sinceFrame=0;const start=this.write-this.N;for(let j=0;j<this.N;j++)this.frame[j]=this.input[(start+j)&this.mask];this.analyzeFrame();}
      const idx=(this.write-this.N)&(this.outputRing.length-1);
      const norm=this.normRing[idx];
      y[i]=norm>1e-7?this.outputRing[idx]/norm:0;
      this.outputRing[idx]=0;this.normRing[idx]=0;
    }
    return true;
  }
}
registerProcessor('formant-morph',FormantMorphProcessor);
