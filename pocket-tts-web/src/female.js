import { PocketTTS, StreamingPlayer, chunksToWavBlob } from "pocket-tts-js";
let tts=null,voiceRef=null,player=null,audioContext=null,busy=false,recognition=null,micWanted=false,paused=false,buffer="",flushTimer=null,lastFinalIndex=0;
const $=id=>document.getElementById(id),log=m=>{$("log").textContent+="\n"+m;$("log").scrollTop=$("log").scrollHeight},status=(id,m)=>$(id).textContent=m,badge=(id,m,ready=false)=>{$(id).textContent=m;$(id).classList.toggle("ready",ready)};
function controls(){const ready=!!tts,cloned=ready&&!!voiceRef;$("voiceFile").disabled=!ready;$("clone").disabled=!ready||!$("voiceFile").files[0]||busy;$("startMic").disabled=!cloned||micWanted||busy;$("stopMic").disabled=!micWanted;$("stop").disabled=!busy&&!micWanted;$("reset").disabled=!player||busy}
async function loadEngine(){if(tts)return;$("load").disabled=true;status("engineStatus","Loading Pocket TTS and its bundled local worker…");try{tts=new PocketTTS({language:"english_2026-04",quantized:true,voiceCloning:true,cache:true,maxThreads:4});await tts.load(p=>{if(p.total){const n=Math.round(p.loaded/p.total*100);$("progressBar").style.width=n+"%";$("progressPct").textContent=n+"%";status("progressLabel",p.label+(p.fromCache?" · cached":""))}else if(p.status)status("progressLabel",p.status)});badge("engineBadge","Pocket TTS ready",true);status("engineStatus","Engine ready. Upload a voice sample to clone.");log("Pocket TTS loaded. Cross-origin isolated: "+(crossOriginIsolated?"yes":"no"))}catch(e){tts?.destroy();tts=null;badge("engineBadge","Load failed");status("engineStatus","Could not load Pocket TTS: "+e.message);log("Engine error: "+(e.stack||e))}finally{$("load").disabled=false;controls()}}
$("load").addEventListener("click",loadEngine);
$("voiceFile").addEventListener("change",()=>{const f=$("voiceFile").files[0];if(f)status("voiceStatus","Selected "+f.name+" ("+(f.size/1048576).toFixed(1)+" MB). Click Clone voice.");controls()});
async function clone(){const file=$("voiceFile").files[0];if(!file||!tts||busy)return;busy=true;controls();voiceRef=null;badge("voiceBadge","Cloning…");status("voiceStatus","Decoding "+file.name+"…");let ctx=null;try{ctx=new(window.AudioContext||window.webkitAudioContext)();const decoded=await ctx.decodeAudioData(await file.arrayBuffer());if(decoded.duration<1)throw new Error("Reference audio must contain at least one second of speech.");const count=Math.min(decoded.length,Math.floor(5*decoded.sampleRate));let mono;if(decoded.numberOfChannels===1)mono=decoded.getChannelData(0).slice(0,count);else{mono=new Float32Array(count);for(let c=0;c<decoded.numberOfChannels;c++){const ch=decoded.getChannelData(c);for(let i=0;i<count;i++)mono[i]+=ch[i]/decoded.numberOfChannels}}const rate=decoded.sampleRate;await ctx.close();ctx=null;status("voiceStatus","Cloning "+(count/rate).toFixed(1)+" seconds of reference audio…");voiceRef=await tts.cloneVoice(mono,{inputSampleRate:rate,name:"female-reference"});badge("voiceBadge","Voice cloned",true);status("voiceStatus","Voice reference ready from "+file.name+".");log("Cloned "+file.name+" ("+rate+" Hz input).")}catch(e){voiceRef=null;badge("voiceBadge","Clone failed");status("voiceStatus","Voice cloning failed: "+e.message);log("Clone error: "+(e.stack||e))}finally{if(ctx&&ctx.state!=="closed")await ctx.close().catch(()=>{});busy=false;controls()}}
$("clone").addEventListener("click",clone);
async function setupPlayer(){if(!player){player=new StreamingPlayer({sampleRate:tts.sampleRate,primeSeconds:.18,leadSeconds:.05,onUnderrun:i=>{status("streamStatus","Audio scheduling gap detected ("+i.count+").");log("StreamingPlayer underrun: "+i.gapSeconds.toFixed(3)+"s")}});await player.resume();audioContext=player.audioContext;if(!player.analyser)throw new Error("StreamingPlayer did not initialize its audio output.");log("StreamingPlayer connected directly to browser audio output at "+audioContext.sampleRate+" Hz.")}else await player.resume()}
async function speakText(text){text=(text||"").trim();if(!text||busy||!tts||!voiceRef)return;busy=true;controls();badge("playBadge","Speaking",true);status("streamState","Speaking recognized sentence");status("streamStatus","Generating one complete recognized sentence…");status("metrics","");const started=performance.now();let first=0;const chunks=[];let playbackUrl=null;try{await setupPlayer();await audioContext.resume();await player.resume();player.reset();const metrics=await tts.generate(text,{voice:voiceRef,onChunk:(pcm,meta)=>{if(!pcm?.length)return;chunks.push(pcm.slice());if(!first){first=performance.now();status("streamStatus","Receiving cloned voice audio…")}player.play(pcm,meta)}});player.flush();const remaining=Math.max(0,(player._nextStartTime-audioContext.currentTime)*1000);if(remaining)await new Promise(r=>setTimeout(r,remaining+100));if(!chunks.length)throw new Error("Pocket TTS generated no audio chunks. Check the voice clone and diagnostics.");const audio=$("audioPlayer");const wav=chunksToWavBlob(chunks,tts.sampleRate);playbackUrl=URL.createObjectURL(wav);if(audio.dataset.objectUrl)URL.revokeObjectURL(audio.dataset.objectUrl);audio.dataset.objectUrl=playbackUrl;audio.srcObject=null;audio.src=playbackUrl;audio.load();try{await audio.play()}catch(e){status("streamStatus","Audio generated. Press Play in the audio player to hear it: "+e.message)}badge("playBadge","Complete",true);status("streamState","Sentence complete");status("streamStatus","Generated "+chunks.length+" audio chunks. Use the audio player controls to replay or seek.");status("metrics","First audio: "+(first?Math.round(first-started):"—")+" ms · Generation: "+Math.round(metrics.genTime)+" ms · Audio: "+metrics.audioDuration.toFixed(2)+" s");$("text").value=""}catch(e){badge("playBadge","Error");status("streamState","Playback error");status("streamStatus","Streaming failed: "+e.message);log("Streaming error: "+(e.stack||e))}finally{busy=false;controls();if(micWanted){paused=false;restartRecognition()}}}
let voskModel=null,voskRecognizer=null,micStream=null,micContext=null,micSource=null,micProcessor=null,micMute=null,voskLoading=null;
async function ensureVosk(sampleRate){
 if(voskRecognizer)return true;
 if(!window.Vosk){throw new Error("Vosk library did not load. Refresh the page and check the network connection.");}
 if(!voskLoading){
  status("micStatus","Downloading the Vosk English speech model (first use only)…");
  badge("micBadge","Loading Vosk");
  voskLoading=(async()=>{
   voskModel=await window.Vosk.createModel("https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz");
   voskModel.setLogLevel?.(-1);
   voskRecognizer=new voskModel.KaldiRecognizer(sampleRate);
   voskRecognizer.on("result",message=>{
    const words=(message.result?.text||"").trim();
    if(!words||!micWanted||paused||busy)return;
    buffer+=(buffer?" ":"")+words;
    $("text").value=buffer;
    if(flushTimer)clearTimeout(flushTimer);
    flushTimer=setTimeout(flushSentence,950);
   });
   voskRecognizer.on("partialresult",message=>{
    const partial=(message.result?.partial||"").trim();
    if(partial&&micWanted&&!paused&&!busy)status("micStatus","Vosk hearing: "+partial);
   });
   log("Vosk English model loaded in its Web Worker.");
  })().catch(error=>{voskLoading=null;throw error});
 }
 await voskLoading;
 return true;
}
async function startVoskMic(){
 if(micStream&&micProcessor){paused=false;status("micStatus","Vosk is listening to your microphone…");badge("micBadge","Listening",true);return}
 micStream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true,channelCount:1,sampleRate:16000},video:false});
 micContext=new(window.AudioContext||window.webkitAudioContext)({sampleRate:16000});
 await micContext.resume();
 if(micContext.sampleRate!==16000)throw new Error("Browser audio is running at "+micContext.sampleRate+" Hz; Vosk needs 16000 Hz input. Try Chrome again after closing other audio apps.");
 await ensureVosk(micContext.sampleRate);
 micSource=micContext.createMediaStreamSource(micStream);
 micProcessor=micContext.createScriptProcessor(4096,1,1);
 micMute=micContext.createGain();micMute.gain.value=0;
 micProcessor.onaudioprocess=event=>{
  if(!micWanted||paused||busy||!voskRecognizer)return;
  try{voskRecognizer.acceptWaveform(event.inputBuffer)}catch(error){status("micStatus","Vosk audio error: "+error.message);log("Vosk acceptWaveform error: "+(error.stack||error))}
 };
 micSource.connect(micProcessor);micProcessor.connect(micMute);micMute.connect(micContext.destination);
 paused=false;status("micStatus","Vosk is listening to your microphone…");badge("micBadge","Listening",true);
 log("Vosk recognizer and microphone both configured at "+micContext.sampleRate+" Hz.");
}
function restartRecognition(){
 if(!micWanted||busy)return;
 paused=false;
 if(micStream&&micProcessor){status("micStatus","Vosk listening again…");badge("micBadge","Listening",true);return}
 startVoskMic().catch(error=>{micWanted=false;badge("micBadge","Microphone error");status("micStatus","Could not start Vosk microphone: "+error.message);log("Vosk microphone error: "+(error.stack||error));controls()});
}
function stopVoskMic(){
 try{micProcessor?.disconnect()}catch{}try{micSource?.disconnect()}catch{}try{micMute?.disconnect()}catch{}
 micProcessor=null;micSource=null;micMute=null;
 micStream?.getTracks().forEach(track=>track.stop());micStream=null;
 if(micContext&&micContext.state!=="closed")micContext.close().catch(()=>{});
 micContext=null;
}
function flushSentence(){if(flushTimer){clearTimeout(flushTimer);flushTimer=null}const sentence=buffer.trim();buffer="";if(!sentence)return;$("text").value=sentence;paused=true;speakText(sentence)}
$("startMic").addEventListener("click",async()=>{if(!voiceRef)return;micWanted=true;paused=false;buffer="";$("text").value="";status("micStatus","Loading Vosk and starting microphone…");badge("micBadge","Starting");controls();try{await setupPlayer();await audioContext.resume();await startVoskMic()}catch(e){micWanted=false;stopVoskMic();badge("micBadge","Start failed");status("micStatus","Vosk startup failed: "+e.message);log("Vosk startup error: "+(e.stack||e))}controls()});
$("stopMic").addEventListener("click",()=>{micWanted=false;paused=false;if(flushTimer)clearTimeout(flushTimer);flushTimer=null;buffer="";stopVoskMic();badge("micBadge","Microphone off");status("micStatus","Microphone stopped.");controls()});
$("stop").addEventListener("click",async()=>{micWanted=false;paused=false;if(flushTimer)clearTimeout(flushTimer);flushTimer=null;if(recognitionRetryTimer)clearTimeout(recognitionRetryTimer);recognitionRetryTimer=null;buffer="";stopVoskMic();if(tts)await tts.stop().catch(()=>{});player?.stop();busy=false;badge("playBadge","Stopped");badge("micBadge","Microphone off");status("streamState","Stopped");status("streamStatus","Speech stopped.");controls()});
$("reset").addEventListener("click",()=>{if(player){player.reset();badge("playBadge","Idle");status("streamState","Player reset");status("streamStatus","Player cleared.")}});
window.addEventListener("pagehide",()=>{try{stopVoskMic();voskRecognizer?.remove();voskModel?.terminate();player?.destroy();tts?.destroy();audioContext?.close();if($("audioPlayer").dataset.objectUrl)URL.revokeObjectURL($("audioPlayer").dataset.objectUrl)}catch{}});
controls();
