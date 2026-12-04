let ttsModule=null,tts=null,voiceRef=null,voskModel=null,recognizer=null,browserRecognition=null,recognitionMode=null,mediaStream=null,audioContext=null,sourceNode=null,recognizerNode=null,silentGain=null,listening=false,speaking=false,browserPaused=false,playerUrl=null,modelLoadPromise=null;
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
  $("speakText").disabled=!tts||!voiceRef||speaking;
}
async function loadPocketTTS(){
  $("loadEngine").disabled=true;status("engineStatus","Loading Pocket TTS package and model…");
  try{
    ttsModule=await import("pocket-tts-js");
    if(typeof ttsModule.PocketTTS!=="function")throw new Error("PocketTTS export is missing from pocket-tts-js.");
    tts=new ttsModule.PocketTTS({language:"english_2026-04",quantized:true,voiceCloning:true,cache:true,maxThreads:1});
    log("Pocket TTS initialized · INT8 quantization · WASM SIMD · single worker thread.");
    await tts.load(info=>{
      if(info?.type==="progress"&&info.total){
        const percent=Math.round(info.loaded/info.total*100);
        $("progressFill").style.width=percent+"%";
        status("engineStatus",(info.label||"Loading model")+" · "+percent+"%");
      }else if(info?.status)status("engineStatus",info.status);
    });
    badge("engineBadge","Ready",true);status("engineStatus","Pocket TTS model loaded. Choose a WAV voice sample.");
    $("progressFill").style.width="100%";log("Pocket TTS model loaded successfully.");
  }catch(error){
    tts?.destroy?.();tts=null;badge("engineBadge","Load failed");
    status("engineStatus","Could not load Pocket TTS: "+(error.message||error));
    log("Model load error: "+(error.stack||error));
  }finally{$("loadEngine").disabled=false;updateButtons();}
}
$("loadEngine").addEventListener("click",loadPocketTTS);
$("voiceFile").addEventListener("change",()=>{
  const file=$("voiceFile").files?.[0];
  $("fileName").textContent=file?file.name+" · "+(file.size/1024).toFixed(1)+" KB":"No WAV selected";
  $("cloneVoice").disabled=!tts||!file;
});
async function cloneWav(){
  const file=$("voiceFile").files?.[0];if(!file||!tts)return;
  $("cloneVoice").disabled=true;voiceRef=null;badge("voiceBadge","Cloning…");
  status("voiceStatus","Decoding WAV and creating the Pocket TTS voice reference…");
  let context;
  try{
    if(!/\.wav$/i.test(file.name)&&file.type!=="audio/wav"&&file.type!=="audio/x-wav")throw new Error("Please choose a WAV file.");
    context=new (window.AudioContext||window.webkitAudioContext)();
    const decoded=await context.decodeAudioData(await file.arrayBuffer());
    if(decoded.duration<1)throw new Error("The WAV must contain at least one second of audio.");
    const count=Math.min(decoded.length,Math.floor(5*decoded.sampleRate));
    let mono;
    if(decoded.numberOfChannels===1)mono=decoded.getChannelData(0).subarray(0,count);
    else{
      mono=new Float32Array(count);
      for(let c=0;c<decoded.numberOfChannels;c++){
        const channel=decoded.getChannelData(c),gain=1/decoded.numberOfChannels;
        for(let i=0;i<count;i++)mono[i]+=channel[i]*gain;
      }
    }
    const sampleRate=decoded.sampleRate;
    await context.close();context=null;
    voiceRef=await tts.cloneVoice(mono,{inputSampleRate:sampleRate,name:"voicechanger-wav-reference"});
    badge("voiceBadge","Voice cloned",true);
    status("voiceStatus","Voice clone ready · "+file.name+" · "+(count/sampleRate).toFixed(1)+" seconds used.");
    log("WAV voice clone created from "+file.name+" at "+sampleRate+" Hz.");
  }catch(error){
    voiceRef=null;badge("voiceBadge","Clone failed");status("voiceStatus","Voice cloning failed: "+(error.message||error));log("Clone error: "+(error.stack||error));
  }finally{if(context)try{await context.close()}catch{}updateButtons();}
}
$("cloneVoice").addEventListener("click",cloneWav);
function enableChromeDictation(){
  const SpeechRecognition=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!SpeechRecognition)throw new Error("Vosk is unavailable here and this browser does not support Chrome Speech Recognition. Open this page in Google Chrome.");
  browserRecognition=new SpeechRecognition();
  browserRecognition.lang="en-US";
  browserRecognition.continuous=true;
  browserRecognition.interimResults=true;
  browserRecognition.onresult=event=>{
    let interim="";
    for(let i=event.resultIndex;i<event.results.length;i++){
      const result=event.results[i],text=clean(result[0]?.transcript||"");
      if(result.isFinal&&text)onVoskFinal(text);
      else interim+=text+" ";
    }
    $("liveInterim").textContent=clean(interim)?("Hearing: "+clean(interim)):"";
  };
  browserRecognition.onerror=event=>{
    if(event.error!=="no-speech"&&event.error!=="aborted"){
      status("loopStatus","Chrome dictation error: "+event.error);
      log("Chrome Speech Recognition error: "+event.error);
    }
  };
  browserRecognition.onend=()=>{
    if(listening&&!speaking&&!browserPaused){
      try{browserRecognition.start()}catch(error){log("Dictation restart: "+error.message)}
    }
  };
  recognitionMode="chrome";
  badge("voskBadge","Chrome ready",true);
  status("voskStatus","Vosk is only available in the Windows app here. Chrome Speech Recognition is ready for browser dictation.");
  log("Using Chrome Speech Recognition for this browser session.");
}
async function loadVosk(){
  if(voskModel)return;
  if(modelLoadPromise)return modelLoadPromise;
  modelLoadPromise=(async()=>{
    $("loadVosk").disabled=true;badge("voskBadge","Setting up…");
    status("voskStatus","Checking the local Vosk model. First setup downloads about 40 MB…");
    try{
      const response=await fetch("/api/ensure-vosk-model",{method:"POST"});
      if(!response.ok){
        enableChromeDictation();
        return;
      }
      status("voskStatus","Model files ready. Starting Vosk WebAssembly worker…");
      if(!window.Vosk||typeof window.Vosk.createModel!=="function"){
        enableChromeDictation();
        return;
      }
      voskModel=await window.Vosk.createModel("/models/model.tar.gz");
      recognitionMode="vosk";
      recognizer=new voskModel.KaldiRecognizer();
      recognizer.on("result",message=>onVoskFinal(message?.result?.text||""));
      recognizer.on("partialresult",message=>{
        const partial=clean(message?.result?.partial||"");
        $("liveInterim").textContent=partial?("Hearing: "+partial):"";
      });
      badge("voskBadge","Ready",true);
      status("voskStatus","Vosk is loaded and ready. Dictation runs locally on this device.");
      log("Vosk model loaded successfully · WebAssembly worker ready.");
    }catch(error){
      voskModel?.terminate?.();voskModel=null;recognizer=null;
      badge("voskBadge","Load failed");
      status("voskStatus","Vosk setup failed: "+(error.message||error));
      log("Vosk error: "+(error.stack||error));
    }finally{modelLoadPromise=null;updateButtons();}
  })();
  return modelLoadPromise;
}
$("loadVosk").addEventListener("click",loadVosk);
async function onVoskFinal(rawText){
  const phrase=clean(rawText);if(!phrase)return;
  $("liveInterim").textContent="";
  $("transcript").value=clean($("transcript").value+" "+phrase);
  log("Vosk recognized: "+phrase);
  if(tts&&voiceRef&&!speaking){
    pauseAudioInput();
    try{await speak(phrase)}catch(error){log("Speech output error: "+error.message)}
    finally{resumeAudioInput();}
  }else{
    status("loopStatus","Dictation received. Load Pocket TTS and clone a WAV to hear the cloned voice.");
  }
}
async function startListening(){
  if(browserRecognition){
    try{
      listening=true;browserPaused=false;
      browserRecognition.start();
      badge("micBadge","Listening",true);
      status("loopStatus","Chrome Speech Recognition is listening. Speak naturally.");
      log("Chrome browser microphone dictation started.");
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
    audioContext=new (window.AudioContext||window.webkitAudioContext)({sampleRate:16000});
    await audioContext.resume();
    sourceNode=audioContext.createMediaStreamSource(mediaStream);
    recognizerNode=audioContext.createScriptProcessor(4096,1,1);
    silentGain=audioContext.createGain();silentGain.gain.value=0;
    recognizerNode.onaudioprocess=event=>{
      if(!listening||speaking||!recognizer)return;
      try{recognizer.acceptWaveform(event.inputBuffer)}catch(error){log("Vosk audio processing error: "+error.message)}
    };
    sourceNode.connect(recognizerNode);
    recognizerNode.connect(silentGain);
    silentGain.connect(audioContext.destination);
    listening=true;badge("micBadge","Listening",true);
    status("loopStatus","Vosk is listening offline. Speak naturally; recognized phrases appear below.");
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
  if(browserRecognition){browserPaused=true;try{browserRecognition.stop()}catch{}return;}
  try{sourceNode?.disconnect()}catch{}
}
function resumeAudioInput(){
  if(browserRecognition){
    if(listening){browserPaused=false;try{browserRecognition.start()}catch{}}
    return;
  }
  if(listening&&!speaking&&sourceNode&&recognizerNode)try{sourceNode.connect(recognizerNode)}catch{}
}
async function stopListening(){
  listening=false;browserPaused=true;
  if(browserRecognition)try{browserRecognition.stop()}catch{}
  try{sourceNode?.disconnect()}catch{}
  try{recognizerNode?.disconnect()}catch{}
  try{silentGain?.disconnect()}catch{}
  mediaStream?.getTracks().forEach(track=>track.stop());mediaStream=null;
  if(audioContext){try{await audioContext.close()}catch{}audioContext=null}
  sourceNode=null;recognizerNode=null;silentGain=null;
  $("liveInterim").textContent="";
  badge("micBadge","Stopped");status("loopStatus","Microphone listening stopped.");updateButtons();
}
$("startMic").addEventListener("click",startListening);
$("stopMic").addEventListener("click",stopListening);
async function speak(text){
  const sentence=clean(text);if(!sentence||!tts||!voiceRef||speaking)return;
  speaking=true;updateButtons();badge("micBadge","Generating voice",true);
  const started=performance.now(),chunks=[];let firstChunk=0;
  try{
    const metrics=await tts.generate(sentence,{voice:voiceRef,onChunk:audio=>{
      if(!audio?.length)return;
      if(!firstChunk)firstChunk=performance.now();
      chunks.push(new Float32Array(audio));
    }});
    const samples=chunks.reduce((n,chunk)=>n+chunk.length,0);
    if(!samples)throw new Error("Pocket TTS returned no audio.");
    const audio=new Float32Array(samples);let offset=0;
    for(const chunk of chunks){audio.set(chunk,offset);offset+=chunk.length;}
    const blob=wavBlob(audio,tts.sampleRate);
    if(playerUrl)URL.revokeObjectURL(playerUrl);
    playerUrl=URL.createObjectURL(blob);$("player").src=playerUrl;
    await $("player").play();
    const modelMs=Math.round((metrics.genTime||0)*1000);
    const firstMs=firstChunk?Math.round(firstChunk-started):Math.round(performance.now()-started);
    status("latencyStatus","First generated audio: "+firstMs+" ms · model synthesis: "+(modelMs||"n/a")+" ms · audio duration: "+(audio.length/tts.sampleRate).toFixed(2)+" s.");
    status("loopStatus","Pocket TTS generated the recognized phrase in your cloned voice.");
    log("Generated "+sentence.length+" characters · "+samples+" samples · "+modelMs+" ms model time.");
    await new Promise(resolve=>{$("player").onended=resolve;$("player").onerror=resolve;});
  }finally{
    speaking=false;updateButtons();
    if(listening){badge("micBadge","Listening",true);status("loopStatus","Vosk is listening offline. Speak naturally.");}
  }
}
function wavBlob(samples,sampleRate){
  const buffer=new ArrayBuffer(44+samples.length*2),view=new DataView(buffer);
  const write=(offset,value)=>{for(let i=0;i<value.length;i++)view.setUint8(offset+i,value.charCodeAt(i));};
  write(0,"RIFF");view.setUint32(4,36+samples.length*2,true);write(8,"WAVE");write(12,"fmt ");view.setUint32(16,16,true);
  view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,sampleRate,true);view.setUint32(28,sampleRate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);write(36,"data");view.setUint32(40,samples.length*2,true);
  for(let i=0;i<samples.length;i++){const v=Math.max(-1,Math.min(1,samples[i]));view.setInt16(44+i*2,v<0?v*32768:v*32767,true);}
  return new Blob([buffer],{type:"audio/wav"});
}
$("speakText").addEventListener("click",()=>speak($("transcript").value).catch(error=>{status("loopStatus","TTS failed: "+error.message);log(error.stack||error)}));
$("clearText").addEventListener("click",()=>{$("transcript").value="";});
window.addEventListener("beforeunload",()=>{stopListening();voskModel?.terminate?.();if(playerUrl)URL.revokeObjectURL(playerUrl);tts?.destroy?.();});
log("VoiceChanger initialized · Vosk offline dictation + Pocket TTS voice cloning.");
