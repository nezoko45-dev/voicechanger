let ttsModule=null,tts=null,voiceRef=null,recognition=null,listening=false,speaking=false,playerUrl=null;
const $=id=>document.getElementById(id);
const log=message=>{$("log").textContent+="\n"+message;$("log").scrollTop=$("log").scrollHeight};
const status=(id,message)=>$(id).textContent=message;
const badge=(id,message,ready=false)=>{$(id).textContent=message;$(id).classList.toggle("ready",ready)};
const clean=value=>String(value||"").trim().replace(/\s+/g," ");
function updateButtons(){
  $("voiceFile").disabled=!tts;
  $("cloneVoice").disabled=!tts||!$("voiceFile").files?.[0];
  $("startMic").disabled=listening;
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
    const ref=await tts.cloneVoice(mono,{inputSampleRate:sampleRate,name:"voicechanger-wav-reference"});
    voiceRef=ref;badge("voiceBadge","Voice cloned",true);
    status("voiceStatus","Voice clone ready · "+file.name+" · "+(count/sampleRate).toFixed(1)+" seconds used.");
    log("WAV voice clone created from "+file.name+" at "+sampleRate+" Hz.");
  }catch(error){
    voiceRef=null;badge("voiceBadge","Clone failed");status("voiceStatus","Voice cloning failed: "+(error.message||error));log("Clone error: "+(error.stack||error));
  }finally{if(context)try{await context.close()}catch{}updateButtons();}
}
$("cloneVoice").addEventListener("click",cloneWav);
function getRecognition(){
  const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!Recognition)throw new Error("SpeechRecognition API is not available in this Chrome session. Check chrome://settings/content/microphone and use the HTTPS GitHub Pages address.");
  if(!recognition){
    recognition=new Recognition();
    recognition.lang="en-US";
    recognition.continuous=true;
    recognition.interimResults=true;
    recognition.maxAlternatives=1;
    recognition.onstart=()=>{
      badge("micBadge","Listening",true);
      status("loopStatus","Chrome speech recognition is active. Speak now; live partial words appear below.");
      log("SpeechRecognition onstart fired.");
    };
    recognition.onaudiostart=()=>log("Chrome audio capture started.");
    recognition.onsoundstart=()=>log("Microphone sound detected by Chrome.");
    recognition.onspeechstart=()=>log("Speech detected by Chrome.");
    recognition.onresult=async event=>{
      if(!listening||speaking)return;
      let interim="";
      const finals=[];
      for(let i=event.resultIndex;i<event.results.length;i++){
        const phrase=clean(event.results[i][0]?.transcript);
        if(!phrase)continue;
        if(event.results[i].isFinal)finals.push(phrase);else interim=phrase;
      }
      $("liveInterim").textContent=interim?("Hearing: "+interim):"";
      for(const phrase of finals){
        $("liveInterim").textContent="";
        $("transcript").value=clean($("transcript").value+" "+phrase);
        log("Recognized final: "+phrase);
        if(tts&&voiceRef){
          try{recognition.stop();await speak(phrase);}
          catch(error){log("Speech output error: "+error.message);}
        }else{
          status("loopStatus","Dictation received. Load Pocket TTS and clone a WAV when you want cloned-voice playback.");
        }
      }
    };
    recognition.onerror=event=>{
      log("Chrome Speech Recognition error: "+event.error);
      const messages={
        "no-speech":"Chrome started listening but did not detect speech. Check the selected input microphone and speak for 2–3 seconds.",
        "audio-capture":"Chrome cannot access an audio input. Check Windows microphone privacy and Chrome's selected microphone.",
        "not-allowed":"Microphone permission was denied. Allow microphone access for this site in Chrome's address-bar site settings.",
        "service-not-allowed":"Chrome's speech service is blocked for this page or browser profile.",
        "network":"Chrome's online speech-recognition service could not connect. This is not a microphone-permission error.",
        "language-not-supported":"Chrome does not support the selected recognition language."
      };
      status("loopStatus",messages[event.error]||("Speech recognition error: "+event.error));
      if(["not-allowed","service-not-allowed","audio-capture","network","language-not-supported"].includes(event.error)){
        listening=false;badge("micBadge","Recognition error");updateButtons();
      }
    };
    recognition.onend=()=>{
      $("liveInterim").textContent="";
      log("SpeechRecognition onend fired.");
      if(listening&&!speaking){
        badge("micBadge","Reconnecting…");
        setTimeout(()=>{
          if(!listening||speaking)return;
          try{recognition.start();log("Recognition restart requested.");}
          catch(error){log("Recognition restart failed: "+error.message);status("loopStatus","Could not restart Chrome recognition: "+error.message);}
        },350);
      }else if(!listening)badge("micBadge","Stopped");
    };
  }
  return recognition;
}
function startListening(){
  try{
    const rec=getRecognition();
    if(listening)return;
    listening=true;updateButtons();
    badge("micBadge","Starting…");
    status("loopStatus","Starting Chrome speech recognition. Accept the microphone prompt if Chrome shows one.");
    // Start directly inside the click handler; do not await getUserMedia first,
    // which can lose the browser's transient user activation.
    rec.start();
    log("SpeechRecognition.start() called directly from the microphone button.");
  }catch(error){
    listening=false;badge("micBadge","Start failed");
    status("loopStatus","Could not start Chrome speech recognition: "+error.message);
    log("Recognition start error: "+(error.stack||error));
    updateButtons();
  }
}
function stopListening(){
  listening=false;try{recognition?.stop()}catch{}badge("micBadge","Stopped");status("loopStatus","Microphone listening stopped.");updateButtons();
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
    status("latencyStatus","First generated audio: "+firstMs+" ms · model synthesis: "+(modelMs||"n/a")+" ms · audio duration: "+(audio.length/tts.sampleRate).toFixed(2)+" s. 1 ms is the requested scheduling target, not a physically guaranteed model runtime.");
    status("loopStatus","Pocket TTS generated the recognized phrase in your cloned voice.");
    log("Generated "+sentence.length+" characters · "+samples+" samples · "+modelMs+" ms model time.");
    await new Promise(resolve=>{$("player").onended=resolve;$("player").onerror=resolve;});
  }finally{
    speaking=false;updateButtons();
    if(listening){badge("micBadge","Listening",true);try{recognition.start()}catch{}}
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
window.addEventListener("beforeunload",()=>{stopListening();if(playerUrl)URL.revokeObjectURL(playerUrl);tts?.destroy?.();});
log("New clean VoiceChanger interface initialized. No Vosk dependency.");
