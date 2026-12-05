import { PocketTTS } from "pocket-tts-js";
let tts=null,voiceRef=null,browserRecognition=null;
let recognitionRestartTimer=null,recognitionRestartDelay=500;
let listening=false,speaking=false,browserPaused=false,inputPaused=false,playerUrl=null;
let ttsLoadPromise=null,lastSpeechTiming=null;
const $=id=>document.getElementById(id);
const log=message=>{$("log").textContent+="\n"+message;$("log").scrollTop=$("log").scrollHeight};
const status=(id,message)=>$(id).textContent=message;
const badge=(id,message,ready=false)=>{$(id).textContent=message;$(id).classList.toggle("ready",ready)};
const clean=value=>String(value||"").trim().replace(/\s+/g," ");

function updateButtons(){
  $("voiceFile").disabled=!tts;
  $("cloneVoice").disabled=!tts||!$("voiceFile").files?.[0];
  $("startMic").disabled=!browserRecognition||listening;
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

function enableChromeDictation(){
  const SpeechRecognition=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!SpeechRecognition){badge("recognitionBadge","Unsupported");status("recognitionStatus","Google/Chrome Speech Recognition is unavailable. Open this page in desktop Google Chrome.");log("Chrome Speech Recognition API is not available.");return;}
  browserRecognition=new SpeechRecognition();
  browserRecognition.lang="en-US";browserRecognition.continuous=true;browserRecognition.interimResults=true;browserRecognition.maxAlternatives=1;
  browserRecognition.onstart=()=>{recognitionRestartDelay=500;badge("micBadge","Listening",true);status("loopStatus","Google Speech Recognition is listening. Speak naturally.");log("Google Speech Recognition started.");};
  browserRecognition.onresult=event=>{let interim="";for(let i=event.resultIndex;i<event.results.length;i++){const result=event.results[i],phrase=clean(result[0]?.transcript||"");if(result.isFinal&&phrase)handleRecognizedPhrase(phrase);else interim+=phrase+" ";}$("liveInterim").textContent=clean(interim)?("Hearing: "+clean(interim)):"";};
  browserRecognition.onerror=event=>{log("Google Speech Recognition error: "+event.error);if(event.error==="not-allowed"||event.error==="service-not-allowed"||event.error==="audio-capture"){listening=false;browserPaused=true;badge("micBadge","Permission blocked");status("loopStatus","Recognition was blocked ("+event.error+"). Check Chrome microphone permissions, then press Start microphone.");updateButtons();}else if(event.error==="network"){status("loopStatus","Google recognition connection interrupted. Reconnecting automatically…");}else if(event.error==="no-speech"){log("No speech detected; automatic restart will follow.");}};
  browserRecognition.onend=()=>{if(!listening||speaking||browserPaused)return;const delay=recognitionRestartDelay;recognitionRestartDelay=Math.min(4000,recognitionRestartDelay*2);log("Recognition ended; restarting in "+delay+" ms.");clearTimeout(recognitionRestartTimer);recognitionRestartTimer=setTimeout(()=>{if(!listening||speaking||browserPaused)return;try{browserRecognition.start();}catch(error){log("Recognition restart attempt failed: "+error.message);recognitionRestartTimer=setTimeout(()=>{if(!listening||speaking||browserPaused)return;try{browserRecognition.start();}catch(retryError){log("Recognition retry failed: "+retryError.message);}},Math.min(4000,recognitionRestartDelay));}},delay);};
  badge("recognitionBadge","Google ready",true);status("recognitionStatus","Google/Chrome Speech Recognition is ready. It uses Chrome's online recognition service; no local dictation model is required.");log("Google/Chrome Speech Recognition initialized · automatic restart enabled.");updateButtons();
}
enableChromeDictation();

async function handleRecognizedPhrase(rawText){
  const phrase=clean(rawText);
  if(!phrase)return;
  $("liveInterim").textContent="";
  lastSpeechTiming=null;
  $("transcript").value=clean($("transcript").value+" "+phrase);
  updateButtons();
  log("Google recognized: "+phrase);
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
  if(listening||!browserRecognition)return;
  try{listening=true;browserPaused=false;clearTimeout(recognitionRestartTimer);browserRecognition.start();badge("micBadge","Starting…",true);status("loopStatus","Starting Google Speech Recognition…");updateButtons();}
  catch(error){listening=false;badge("micBadge","Start failed");status("loopStatus","Could not start Google dictation: "+error.message);log("Recognition start error: "+error.message);updateButtons();}
}

function pauseAudioInput(){if(inputPaused)return;inputPaused=true;if(browserRecognition){browserPaused=true;clearTimeout(recognitionRestartTimer);try{browserRecognition.stop()}catch{}}}
function resumeAudioInput(){if(!inputPaused)return;inputPaused=false;if(browserRecognition&&listening){browserPaused=false;clearTimeout(recognitionRestartTimer);try{browserRecognition.start()}catch(error){log("Google recognition resume: "+error.message)}}}
async function stopListening(){listening=false;browserPaused=true;inputPaused=false;clearTimeout(recognitionRestartTimer);if(browserRecognition)try{browserRecognition.stop()}catch{}$("liveInterim").textContent="";badge("micBadge","Stopped");status("loopStatus","Google Speech Recognition stopped.");updateButtons();}
$("startMic").addEventListener("click",startListening);
$("stopMic").addEventListener("click",stopListening);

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
      if(adjusted!==audio){audio=adjusted;timingNote=" · timing matched to microphone speech: "+timing.duration.toFixed(2)+" s ("+(ratio>=1?"slower ":"faster ")+Math.round(Math.abs(1-ratio)*100)+"%, pitch preserved)";}
      else timingNote=" · microphone speech duration "+timing.duration.toFixed(2)+" s; timing adjustment skipped to protect audio quality";
    }else{
      timingNote=" · Google recognition does not provide word timestamps; original speech timing unavailable";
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
    if(listening){badge("micBadge","Listening",true);status("loopStatus","Google Speech Recognition is listening.");}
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
  clearTimeout(recognitionRestartTimer);
  if(playerUrl)URL.revokeObjectURL(playerUrl);
  try{tts?.destroy?.()}catch{}
});
log("VoiceChanger ready · GitHub Pages build · Google/Chrome Speech Recognition + Pocket TTS voice cloning.");
