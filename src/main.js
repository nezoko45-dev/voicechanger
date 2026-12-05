import { PocketTTS } from "pocket-tts-js";
let tts=null,voiceRef=null,browserRecognition=null;
let recognitionRestartTimer=null,recognitionRestartDelay=500;
let listening=false,speaking=false,browserPaused=false,playerUrl=null,microphoneStream=null,recognitionStartWatchdog=null;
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

function clearRecognitionStartWatchdog(){
  clearTimeout(recognitionStartWatchdog);
  recognitionStartWatchdog=null;
}
function armRecognitionStartWatchdog(){
  clearRecognitionStartWatchdog();
  recognitionStartWatchdog=setTimeout(()=>{
    if(!listening||browserPaused)return;
    log("ERROR: Chrome did not send an onstart event within 10 seconds.");
    microphoneStream?.getTracks?.().forEach(track=>track.stop());
    microphoneStream=null;
    listening=false;browserPaused=true;
    try{browserRecognition?.abort()}catch{}
    badge("micBadge","Start timed out");
    status("loopStatus","Chrome speech recognition did not finish starting. Check Chrome Site settings → Microphone → Allow, select your headset mic in Windows, then press Start microphone again.");
    updateButtons();
  },10000);
}
function startRecognitionNow(){
  if(!listening||browserPaused||!browserRecognition)return;
  try{
    browserRecognition.start();
    armRecognitionStartWatchdog();
    log("Google recognition start() requested.");
  }catch(error){
    log("Recognition start failed: "+error.name+" · "+error.message);
    const retryDelay=recognitionRestartDelay;
    recognitionRestartDelay=Math.min(4000,recognitionRestartDelay*2);
    scheduleRecognitionStart(Math.max(700,Math.min(2500,retryDelay)));
  }
}
function scheduleRecognitionStart(delay=350){
  if(!listening||browserPaused||speaking)return;
  clearTimeout(recognitionRestartTimer);
  recognitionRestartTimer=setTimeout(()=>{
    if(!listening||browserPaused||speaking||!browserRecognition)return;
    startRecognitionNow();
  },delay);
}
function verifyMicrophoneInBackground(){
  if(!navigator.mediaDevices?.getUserMedia){
    log("Browser getUserMedia API unavailable; Chrome speech service must request the microphone itself.");
    return;
  }
  navigator.mediaDevices.getUserMedia({audio:true}).then(stream=>{
    microphoneStream=stream;
    const track=stream.getAudioTracks()[0];
    const settings=track?.getSettings?.()||{};
    log("Microphone permission confirmed: "+(track?.label||"default input")+
      (settings.sampleRate?" · "+settings.sampleRate+" Hz":"")+".");
    if(!listening||browserPaused||!browserRecognition){
      stream.getTracks().forEach(t=>t.stop());microphoneStream=null;
    }
  }).catch(error=>{
    log("Microphone permission/device check failed: "+error.name+" · "+error.message);
    if(listening&&!browserPaused){
      status("loopStatus","Microphone check failed ("+error.name+"). Allow microphone access for this site in Chrome Site settings and check the Windows input device.");
    }
  });
}
function enableChromeDictation(){
  const SpeechRecognition=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!SpeechRecognition){
    badge("recognitionBadge","Unsupported");
    status("recognitionStatus","Chrome Speech Recognition is unavailable in this browser session. Use desktop Google Chrome.");
    log("SpeechRecognition API missing: window.SpeechRecognition and window.webkitSpeechRecognition are unavailable.");
    return;
  }
  browserRecognition=new SpeechRecognition();
  browserRecognition.lang="en-US";browserRecognition.continuous=true;browserRecognition.interimResults=true;browserRecognition.maxAlternatives=1;
  browserRecognition.onstart=()=>{
    clearRecognitionStartWatchdog();
    microphoneStream?.getTracks?.().forEach(track=>track.stop());
    microphoneStream=null;
    recognitionRestartDelay=500;
    badge("micBadge","Listening",true);
    status("loopStatus","Google Speech Recognition is listening. Speak naturally.");
    log("Google Speech Recognition session started.");
  };
  browserRecognition.onresult=event=>{
    let interim="";
    for(let i=event.resultIndex;i<event.results.length;i++){
      const result=event.results[i],phrase=clean(result[0]?.transcript||"");
      if(result.isFinal&&phrase){log("Final recognition result: "+phrase);void handleRecognizedPhrase(phrase);}
      else if(phrase){interim+=phrase+" ";log("Interim recognition result: "+phrase);}
    }
    $("liveInterim").textContent=clean(interim)?("Hearing: "+clean(interim)):"";
  };
  browserRecognition.onerror=event=>{
    clearRecognitionStartWatchdog();
    log("Google Speech Recognition error: "+event.error+(event.message?" · "+event.message:""));
    if(event.error==="not-allowed"||event.error==="service-not-allowed"){
      listening=false;browserPaused=true;clearTimeout(recognitionRestartTimer);
      badge("micBadge","Permission blocked");
      status("loopStatus","Chrome blocked speech recognition. Allow microphone access for this site in Chrome site settings, then press Start microphone.");
      updateButtons();
    }else if(event.error==="audio-capture"){
      listening=false;browserPaused=true;clearTimeout(recognitionRestartTimer);
      badge("micBadge","Microphone unavailable");
      status("loopStatus","Chrome could not access a microphone. Check your Windows input device and Chrome microphone permissions.");
      updateButtons();
    }else if(event.error==="network"){
      status("loopStatus","Google speech service connection failed. Check your internet connection; Chrome will retry automatically.");
    }else if(event.error==="no-speech"){
      log("No speech detected; automatic restart will follow.");
    }
  };
  browserRecognition.onend=()=>{
    clearRecognitionStartWatchdog();
    $("liveInterim").textContent="";
    if(!listening||browserPaused||speaking)return;
    const delay=recognitionRestartDelay;
    recognitionRestartDelay=Math.min(4000,recognitionRestartDelay*2);
    log("Recognition session ended; restarting in "+delay+" ms.");
    scheduleRecognitionStart(delay);
  };
  badge("recognitionBadge","Google ready",true);
  status("recognitionStatus","Chrome online speech recognition is ready. Press Start microphone and allow microphone access when prompted.");
  log("Google/Chrome Speech Recognition initialized · guarded automatic restart enabled.");
  updateButtons();
}
enableChromeDictation();

async function handleRecognizedPhrase(rawText){
  const phrase=clean(rawText);
  if(!phrase)return;
  $("liveInterim").textContent="";
  $("transcript").value=clean($("transcript").value+" "+phrase);
  updateButtons();
  log("Google recognized: "+phrase);
  if(tts&&voiceRef&&!speaking){
    pauseAudioInput();
    try{await speak(phrase)}
    catch(error){log("Pocket TTS playback error: "+(error.stack||error));status("loopStatus","Speech output failed: "+error.message)}
    finally{resumeAudioInput()}
  }else{
    status("loopStatus","Dictation received. Load Pocket TTS and clone a WAV to hear the cloned voice.");
  }
}
function startListening(){
  if(listening||!browserRecognition)return;
  listening=true;browserPaused=false;recognitionRestartDelay=500;
  clearTimeout(recognitionRestartTimer);clearRecognitionStartWatchdog();
  badge("micBadge","Starting recognition…",true);
  status("loopStatus","Starting Chrome speech recognition and checking microphone permission…");
  updateButtons();
  // Both APIs are invoked synchronously in the click handler. Do not await
  // getUserMedia before SpeechRecognition.start(), or Chrome may lose the
  // transient user activation required by the speech service.
  try{
    browserRecognition.start();
    armRecognitionStartWatchdog();
    log("Google recognition start() called directly from the microphone button.");
    verifyMicrophoneInBackground();
  }catch(error){
    log("Initial recognition start failed: "+error.name+" · "+error.message);
    if(error.name==="NotAllowedError"){
      listening=false;browserPaused=true;clearRecognitionStartWatchdog();
      badge("micBadge","Permission blocked");
      status("loopStatus","Chrome denied speech recognition. Allow Microphone for this HTTPS site in Chrome Site settings, then reload.");
      updateButtons();return;
    }
    scheduleRecognitionStart(700);
    verifyMicrophoneInBackground();
  }
}
function pauseAudioInput(){
  if(browserPaused)return;
  browserPaused=true;clearTimeout(recognitionRestartTimer);
  try{browserRecognition?.stop()}catch(error){log("Recognition stop request: "+error.message)}
}
function resumeAudioInput(){
  if(!listening)return;
  browserPaused=false;
  scheduleRecognitionStart(500);
}
async function stopListening(){
  listening=false;browserPaused=true;clearTimeout(recognitionRestartTimer);clearRecognitionStartWatchdog();
  microphoneStream?.getTracks?.().forEach(track=>track.stop());microphoneStream=null;
  try{browserRecognition?.stop()}catch{}
  $("liveInterim").textContent="";
  badge("micBadge","Stopped");
  status("loopStatus","Google Speech Recognition stopped.");
  updateButtons();
}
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
  listening=false;browserPaused=true;try{browserRecognition?.abort()}catch{}
  clearTimeout(recognitionRestartTimer);clearRecognitionStartWatchdog();
  microphoneStream?.getTracks?.().forEach(track=>track.stop());microphoneStream=null;
  if(playerUrl)URL.revokeObjectURL(playerUrl);
  try{tts?.destroy?.()}catch{}
});
log("VoiceChanger ready · GitHub Pages build · Google/Chrome Speech Recognition + Pocket TTS voice cloning.");
