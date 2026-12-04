import { PocketTTS } from "pocket-tts-js";
let tts=null,voiceRef=null,voskModel=null,recognizer=null,browserRecognition=null,recognitionMode=null;
let mediaStream=null,audioContext=null,sourceNode=null,recognizerNode=null,silentGain=null;
let listening=false,speaking=false,browserPaused=false,inputPaused=false,playerUrl=null;
let modelLoadPromise=null,ttsLoadPromise=null,lastSpeechTiming=null;
const $=id=>document.getElementById(id);
const log=message=>{$("log").textContent+="\n"+message;$("log").scrollTop=$("log").scrollHeight};
const status=(id,message)=>$(id).textContent=message;
const badge=(id,message,ready=false)=>{$(id).textContent=message;$(id).classList.toggle("ready",ready)};
const clean=value=>String(value||"").trim().replace(/\s+/g," ");

function updateButtons(){
  $("voiceFile").disabled=!tts;
  $("cloneVoice").disabled=!tts||!$("voiceFile").files?.[0];
  $("loadVosk").disabled=!!modelLoadPromise||!!voskModel||!!browserRecognition;
  $("startMic").disabled=!(voskModel||browserRecognition)||listening;
  $("stopMic").disabled=!listening;
  $("speakText").disabled=!tts||!voiceRef||speaking||!clean($("transcript").value);
}

async function loadPocketTTS(){
  if(tts)return;
  if(ttsLoadPromise)return ttsLoadPromise;
  ttsLoadPromise=(async()=>{
    $("loadEngine").disabled=true;
    status("engineStatus","Loading Pocket TTS package and model…");
    try{
      const hardwareThreads=navigator.hardwareConcurrency||4;
      const isolated=window.crossOriginIsolated===true;
      const threadCap=8;
      tts=new PocketTTS({language:"english_2026-04",quantized:true,voiceCloning:true,cache:true,maxThreads:threadCap});
      log("Pocket TTS initialized · INT8 quantization · WASM SIMD · "+(isolated?Math.min(hardwareThreads,threadCap):1)+" effective WASM thread(s) · "+hardwareThreads+" hardware thread(s) detected · cross-origin isolated: "+(isolated?"yes":"no")+".");
      await tts.load(info=>{
        if(info?.type==="progress"&&info.total){
          const percent=Math.round(info.loaded/info.total*100);
          $("progressFill").style.width=percent+"%";
          status("engineStatus",(info.label||"Loading model")+" · "+percent+"%");
        }else if(info?.status)status("engineStatus",info.status);
      });
      badge("engineBadge","Ready",true);
      status("engineStatus","Pocket TTS model loaded. Choose a WAV voice sample, then start the microphone to enable live audio playback.");
      $("progressFill").style.width="100%";
      log("Pocket TTS model loaded successfully.");
    }catch(error){
      tts?.destroy?.();tts=null;
      badge("engineBadge","Load failed");
      status("engineStatus","Could not load Pocket TTS: "+(error.message||error));
      log("Pocket TTS load error: "+(error.stack||error));
    }finally{
      ttsLoadPromise=null;$("loadEngine").disabled=false;updateButtons();
    }
  })();
  return ttsLoadPromise;
}
$("loadEngine").addEventListener("click",loadPocketTTS);

$("voiceFile").addEventListener("change",()=>{
  const file=$("voiceFile").files?.[0];
  $("fileName").textContent=file?file.name+" · "+(file.size/1024).toFixed(1)+" KB":"No WAV selected";
  updateButtons();
});

async function cloneWav(){
  const file=$("voiceFile").files?.[0];
  if(!file||!tts)return;
  $("cloneVoice").disabled=true;voiceRef=null;badge("voiceBadge","Cloning…");
  status("voiceStatus","Decoding WAV and creating the Pocket TTS voice reference…");
  let context;
  try{
    if(!/\.wav$/i.test(file.name)&&file.type!=="audio/wav"&&file.type!=="audio/x-wav")throw new Error("Please choose a WAV file.");
    context=new(window.AudioContext||window.webkitAudioContext)();
    const decoded=await context.decodeAudioData(await file.arrayBuffer());
    if(decoded.duration<1)throw new Error("The WAV must contain at least one second of audio.");
    const count=Math.min(decoded.length,Math.floor(5*decoded.sampleRate));
    const mono=new Float32Array(count);
    for(let c=0;c<decoded.numberOfChannels;c++){
      const channel=decoded.getChannelData(c),gain=1/decoded.numberOfChannels;
      for(let i=0;i<count;i++)mono[i]+=channel[i]*gain;
    }
    const sampleRate=decoded.sampleRate;
    await context.close();context=null;
    voiceRef=await tts.cloneVoice(mono,{inputSampleRate:sampleRate,name:"voicechanger-wav-reference"});
    badge("voiceBadge","Voice cloned",true);
    status("voiceStatus","Voice clone ready · "+file.name+" · "+(count/sampleRate).toFixed(1)+" seconds used.");
    log("WAV voice clone created from "+file.name+" at "+sampleRate+" Hz.");
  }catch(error){
    voiceRef=null;badge("voiceBadge","Clone failed");
    status("voiceStatus","Voice cloning failed: "+(error.message||error));
    log("Clone error: "+(error.stack||error));
  }finally{
    if(context)try{await context.close()}catch{}
    updateButtons();
  }
}
$("cloneVoice").addEventListener("click",cloneWav);

function enableChromeDictation(reason){
  const SpeechRecognition=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!SpeechRecognition)throw new Error("Vosk's local model service is unavailable and Chrome Speech Recognition is not supported. Open this page in desktop Google Chrome.");
  browserRecognition=new SpeechRecognition();
  browserRecognition.lang="en-US";
  browserRecognition.continuous=true;
  browserRecognition.interimResults=true;
  browserRecognition.maxAlternatives=1;
  browserRecognition.onresult=event=>{
    let interim="";
    for(let i=event.resultIndex;i<event.results.length;i++){
      const result=event.results[i],phrase=clean(result[0]?.transcript||"");
      if(result.isFinal&&phrase)handleRecognizedPhrase(phrase);
      else interim+=phrase+" ";
    }
    $("liveInterim").textContent=clean(interim)?("Hearing: "+clean(interim)):"";
  };
  browserRecognition.onerror=event=>{
    log("Chrome Speech Recognition error: "+event.error);
    if(event.error==="not-allowed"||event.error==="service-not-allowed"){
      listening=false;badge("micBadge","Permission blocked");
      status("loopStatus","Allow microphone access for this site in Chrome, then press Start microphone again.");
      updateButtons();
    }else if(event.error!=="no-speech"&&event.error!=="aborted"){
      status("loopStatus","Chrome dictation error: "+event.error);
    }
  };
  browserRecognition.onend=()=>{
    if(listening&&!speaking&&!browserPaused){
      try{browserRecognition.start()}catch(error){log("Chrome dictation restart: "+error.message)}
    }
  };
  recognitionMode="chrome";
  badge("voskBadge","Chrome fallback",true);
  status("voskStatus",reason||"Vosk's local service is only available in the Windows app. Chrome Speech Recognition is ready for this browser.");
  log("Browser fallback enabled: Chrome Speech Recognition.");
}

async function loadVosk(){
  if(voskModel||browserRecognition)return;
  if(modelLoadPromise)return modelLoadPromise;
  modelLoadPromise=(async()=>{
    $("loadVosk").disabled=true;
    badge("voskBadge","Setting up…");
    status("voskStatus","Preparing the browser-based Vosk model…");
    try{
      if(!window.Vosk||typeof window.Vosk.createModel!=="function")throw new Error("Vosk browser runtime was not found. Refresh the page and try again.");
      status("voskStatus","Downloading the English Vosk model (about 41 MB) if needed…");
      voskModel=await window.Vosk.createModel("https://fiddle-app.github.io/voice-models/vosk-model-small-en-us-0.15.tar.gz");
      recognizer=new voskModel.KaldiRecognizer(16000);
      recognizer.setWords?.(true);
      recognizer.on("result",message=>handleRecognizedPhrase(message?.result?.text||"",message?.result?.result||[]));
      recognizer.on("partialresult",message=>{
        const partial=clean(message?.result?.partial||"");
        $("liveInterim").textContent=partial?("Hearing: "+partial):"";
      });
      recognitionMode="vosk";
      badge("voskBadge","Vosk ready",true);
      status("voskStatus","Vosk is loaded. Recognition runs locally in this browser.");
      log("Vosk model loaded successfully · WebAssembly recognizer ready.");
    }catch(error){
      voskModel?.terminate?.();voskModel=null;recognizer=null;
      badge("voskBadge","Load failed");
      status("voskStatus","Vosk setup failed: "+(error.message||error));
      log("Vosk error: "+(error.stack||error));
    }
  })().finally(()=>{modelLoadPromise=null;updateButtons()});
  return modelLoadPromise;
}
$("loadVosk").addEventListener("click",loadVosk);

async function handleRecognizedPhrase(rawText,wordTimings=[]){
  const phrase=clean(rawText);
  if(!phrase)return;
  $("liveInterim").textContent="";
  lastSpeechTiming=buildSpeechTiming(wordTimings);
  $("transcript").value=clean($("transcript").value+" "+phrase);
  updateButtons();
  log((recognitionMode==="vosk"?"Vosk":"Chrome")+" recognized: "+phrase);
  if(tts&&voiceRef&&!speaking){
    pauseAudioInput();
    try{await speak(phrase)}
    catch(error){log("Pocket TTS playback error: "+(error.stack||error));status("loopStatus","Speech output failed: "+error.message)}
    finally{resumeAudioInput()}
  }else{
    lastSpeechTiming=null;
    status("loopStatus","Dictation received. Load Pocket TTS and clone a WAV to hear the cloned voice.");
  }
}

async function startListening(){
  if(listening)return;
  if(browserRecognition){
    try{
      listening=true;browserPaused=false;
      browserRecognition.start();
      badge("micBadge","Starting…",true);
      status("loopStatus","Chrome Speech Recognition is starting. Speak naturally.");
      updateButtons();
    }catch(error){
      listening=false;badge("micBadge","Start failed");
      status("loopStatus","Could not start Chrome dictation: "+error.message);
      updateButtons();
    }
    return;
  }
  if(!voskModel||!recognizer)return;
  try{
    mediaStream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,channelCount:1},video:false});
    audioContext=new(window.AudioContext||window.webkitAudioContext)({sampleRate:16000});
    await audioContext.resume();
    sourceNode=audioContext.createMediaStreamSource(mediaStream);
    recognizerNode=audioContext.createScriptProcessor(4096,1,1);
    silentGain=audioContext.createGain();silentGain.gain.value=0;
    recognizerNode.onaudioprocess=event=>{
      if(!listening||speaking||!recognizer)return;
      try{recognizer.acceptWaveform(event.inputBuffer)}
      catch(error){log("Vosk audio processing error: "+error.message)}
    };
    sourceNode.connect(recognizerNode);recognizerNode.connect(silentGain);silentGain.connect(audioContext.destination);
    listening=true;badge("micBadge","Listening",true);
    status("loopStatus","Vosk is listening offline. Speak naturally; recognized phrases will appear below.");
    log("Microphone connected to Vosk · AudioContext "+audioContext.sampleRate+" Hz.");
    updateButtons();
  }catch(error){
    await stopListening();
    badge("micBadge","Start failed");
    status("loopStatus","Could not start microphone: "+(error.message||error));
    log("Microphone start error: "+(error.stack||error));
  }
}

function pauseAudioInput(){
  if(inputPaused)return;
  inputPaused=true;
  if(browserRecognition){browserPaused=true;try{browserRecognition.stop()}catch{}return;}
  try{sourceNode?.disconnect()}catch{}
}
function resumeAudioInput(){
  if(!inputPaused)return;
  inputPaused=false;
  if(browserRecognition){
    if(listening){browserPaused=false;try{browserRecognition.start()}catch(error){log("Chrome resume: "+error.message)}}
    return;
  }
  if(listening&&!speaking&&sourceNode&&recognizerNode)try{sourceNode.connect(recognizerNode)}catch{}
}
async function stopListening(){
  listening=false;browserPaused=true;inputPaused=false;
  if(browserRecognition)try{browserRecognition.stop()}catch{}
  try{sourceNode?.disconnect()}catch{}
  try{recognizerNode?.disconnect()}catch{}
  try{silentGain?.disconnect()}catch{}
  mediaStream?.getTracks().forEach(track=>track.stop());mediaStream=null;
  if(audioContext){try{await audioContext.close()}catch{}audioContext=null}
  sourceNode=null;recognizerNode=null;silentGain=null;
  $("liveInterim").textContent="";
  badge("micBadge","Stopped");
  status("loopStatus","Microphone listening stopped.");
  updateButtons();
}
$("startMic").addEventListener("click",startListening);
$("stopMic").addEventListener("click",stopListening);

function buildSpeechTiming(words){
  if(!Array.isArray(words)||words.length===0)return null;
  const valid=words.filter(word=>Number.isFinite(word?.start)&&Number.isFinite(word?.end)&&word.end>word.start);
  if(!valid.length)return null;
  const first=valid[0],last=valid[valid.length-1];
  const duration=last.end-first.start;
  if(!Number.isFinite(duration)||duration<0.25||duration>30)return null;
  const gaps=[];
  for(let i=1;i<valid.length;i++){
    const gap=valid[i].start-valid[i-1].end;
    if(gap>0.12)gaps.push(gap);
  }
  return {duration,gaps,wordCount:valid.length};
}

function stretchAudioWsola(input,targetLength,sampleRate){
  if(!input?.length||!targetLength||Math.abs(targetLength-input.length)<sampleRate*0.025)return input;
  const factor=targetLength/input.length;
  if(factor<0.62||factor>1.55)return input;
  const windowSize=Math.max(256,Math.round(sampleRate*0.04));
  const overlap=Math.floor(windowSize/2);
  const hop=windowSize-overlap;
  const search=Math.max(16,Math.round(sampleRate*0.008));
  const output=new Float32Array(targetLength);
  const firstCount=Math.min(windowSize,input.length,targetLength);
  output.set(input.subarray(0,firstCount));
  let outPos=hop;
  let expectedSource=hop/factor;
  while(outPos<targetLength){
    const maxSource=Math.max(0,input.length-windowSize);
    const center=Math.max(0,Math.min(maxSource,Math.round(expectedSource)));
    const from=Math.max(0,center-search),to=Math.min(maxSource,center+search);
    let best=center,bestScore=-Infinity;
    for(let candidate=from;candidate<=to;candidate+=8){
      let dot=0,a2=0,b2=0;
      const count=Math.min(overlap,targetLength-outPos,input.length-candidate);
      for(let i=0;i<count;i++){
        const a=output[outPos+i],b=input[candidate+i];
        dot+=a*b;a2+=a*a;b2+=b*b;
      }
      const score=dot/Math.sqrt((a2+1e-9)*(b2+1e-9));
      if(score>bestScore){bestScore=score;best=candidate;}
    }
    const available=Math.min(windowSize,targetLength-outPos,input.length-best);
    const fadeCount=Math.min(overlap,available);
    for(let i=0;i<fadeCount;i++){
      const mix=(i+1)/(fadeCount+1);
      output[outPos+i]=output[outPos+i]*(1-mix)+input[best+i]*mix;
    }
    for(let i=fadeCount;i<available;i++)output[outPos+i]=input[best+i];
    outPos+=hop;
    expectedSource+=hop/factor;
  }
  return output;
}

async function speak(text){
  const sentence=clean(text);
  if(!sentence||!tts||!voiceRef||speaking)return;
  const shouldResume=listening&&!inputPaused;
  if(shouldResume)pauseAudioInput();
  speaking=true;updateButtons();badge("micBadge","Generating voice",true);
  const started=performance.now(),chunks=[];
  const timing=lastSpeechTiming;lastSpeechTiming=null;
  let firstChunk=0;
  try{
    const metrics=await tts.generate(sentence,{voice:voiceRef,onChunk:audio=>{
      if(!audio?.length)return;
      if(!firstChunk)firstChunk=performance.now();
      chunks.push(new Float32Array(audio));
    }});
    const samples=chunks.reduce((total,chunk)=>total+chunk.length,0);
    if(!samples)throw new Error("Pocket TTS returned no audio chunks.");
    if(!Number.isFinite(tts.sampleRate)||tts.sampleRate<=0)throw new Error("Pocket TTS did not report a valid audio sample rate.");
    let audio=new Float32Array(samples);let offset=0;
    for(const chunk of chunks){audio.set(chunk,offset);offset+=chunk.length;}
    let timingNote="";
    if(timing){
      const targetSamples=Math.round(timing.duration*tts.sampleRate);
      const originalDuration=audio.length/tts.sampleRate;
      const ratio=timing.duration/originalDuration;
      const adjusted=stretchAudioWsola(audio,targetSamples,tts.sampleRate);
      if(adjusted!==audio){audio=adjusted;timingNote=" · timing matched to Vosk audio: "+timing.duration.toFixed(2)+" s ("+(ratio>=1?"slower ":"faster ")+Math.round(Math.abs(1-ratio)*100)+"%, pitch preserved)";}
      else timingNote=" · Vosk speech duration "+timing.duration.toFixed(2)+" s; timing adjustment skipped to protect audio quality";
    }else{
      timingNote=recognitionMode==="chrome"?" · Chrome dictation does not expose word timestamps; original timing unavailable":" · no Vosk word timestamps available";
    }
    if(playerUrl)URL.revokeObjectURL(playerUrl);
    playerUrl=URL.createObjectURL(wavBlob(audio,tts.sampleRate));
    $("player").src=playerUrl;
    await $("player").play();
    const modelMs=Math.round((metrics?.genTime||0)*1000);
    const firstMs=firstChunk?Math.round(firstChunk-started):Math.round(performance.now()-started);
    status("latencyStatus","First audio generated: "+firstMs+" ms · model synthesis: "+(modelMs||"n/a")+" ms · phrase duration: "+(audio.length/tts.sampleRate).toFixed(2)+" s"+timingNote+".");
    status("loopStatus","Complete phrase generated and playing through the audio player.");
    log("Pocket TTS generated complete phrase · "+samples+" samples · "+modelMs+" ms model time.");
  }finally{
    speaking=false;updateButtons();
    if(shouldResume)resumeAudioInput();
    if(listening){badge("micBadge","Listening",true);status("loopStatus",recognitionMode==="vosk"?"Vosk is listening offline.":"Chrome Speech Recognition is listening.");}
    else badge("micBadge","Stopped");
  }
}
function wavBlob(samples,sampleRate){
  const buffer=new ArrayBuffer(44+samples.length*2),view=new DataView(buffer);
  const write=(offset,value)=>{for(let i=0;i<value.length;i++)view.setUint8(offset+i,value.charCodeAt(i))};
  write(0,"RIFF");view.setUint32(4,36+samples.length*2,true);write(8,"WAVE");write(12,"fmt ");view.setUint32(16,16,true);
  view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,sampleRate,true);view.setUint32(28,sampleRate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);write(36,"data");view.setUint32(40,samples.length*2,true);
  for(let i=0;i<samples.length;i++){const value=Math.max(-1,Math.min(1,samples[i]));view.setInt16(44+i*2,value<0?value*32768:value*32767,true)}
  return new Blob([buffer],{type:"audio/wav"});
}
$("speakText").addEventListener("click",()=>speak($("transcript").value).catch(error=>{
  status("loopStatus","Pocket TTS failed: "+error.message);log("Speech output error: "+(error.stack||error));
}));
$("clearText").addEventListener("click",()=>{$("transcript").value="";lastSpeechTiming=null;updateButtons()});
window.addEventListener("beforeunload",()=>{
  listening=false;try{browserRecognition?.abort()}catch{}
  try{mediaStream?.getTracks().forEach(track=>track.stop())}catch{}
  try{audioContext?.close()}catch{}
  try{voskModel?.terminate?.()}catch{}
  if(playerUrl)URL.revokeObjectURL(playerUrl);
  try{tts?.destroy?.()}catch{}
});
log("VoiceChanger ready · GitHub Pages build · browser Vosk dictation + Pocket TTS voice cloning.");
