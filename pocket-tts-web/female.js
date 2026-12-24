let moduleRef, tts, voiceRef, player, audioContext, destination, busy=false;
const $=id=>document.getElementById(id);
const log=m=>{$("log").textContent+="\n"+m;$("log").scrollTop=$("log").scrollHeight};
const status=(id,m)=>$(id).textContent=m;
const badge=(id,m,ready=false)=>{$(id).textContent=m;$(id).classList.toggle("ready",ready)};
function controls(){const ready=!!tts, cloned=ready&&!!voiceRef;$("voiceFile").disabled=!ready;$("clone").disabled=!ready||!$("voiceFile").files[0];$("text").disabled=!cloned;$("speak").disabled=!cloned||busy;$("stop").disabled=!busy;$("reset").disabled=!player}
async function loadEngine(){
 if(tts)return;
 $("load").disabled=true;
 try{
  status("engineStatus","Loading Pocket TTS browser module…");
  moduleRef=await import("https://cdn.jsdelivr.net/npm/pocket-tts-js@0.1.0/+esm");
  if(!moduleRef.PocketTTS||!moduleRef.StreamingPlayer)throw new Error("Pocket TTS or StreamingPlayer export was not found.");
  tts=new moduleRef.PocketTTS({language:"english_2026-04",quantized:true,voiceCloning:true,cache:true,maxThreads:4});
  await tts.load(p=>{if(p.total){const n=Math.round(p.loaded/p.total*100);$("progressBar").style.width=n+"%";$("progressPct").textContent=n+"%";status("progressLabel",p.label+(p.fromCache?" · cached":""))}else if(p.status)status("progressLabel",p.status)});
  badge("engineBadge","Pocket TTS ready",true);status("engineStatus","Engine ready. Upload a voice sample to clone.");log("Pocket TTS loaded. Cross-origin isolated: "+(crossOriginIsolated?"yes":"no")+" · threads capped at 4.");
 }catch(e){tts=null;badge("engineBadge","Load failed");status("engineStatus","Could not load Pocket TTS: "+e.message);log("Engine error: "+e.stack)}
 finally{$("load").disabled=false;controls()}
}
$("load").addEventListener("click",loadEngine);
$("voiceFile").addEventListener("change",()=>{const f=$("voiceFile").files[0];if(f)status("voiceStatus","Selected "+f.name+" ("+(f.size/1048576).toFixed(1)+" MB). Click Clone voice.");controls()});
async function clone(){
 const file=$("voiceFile").files[0];if(!file||!tts)return;
 $("clone").disabled=true;voiceRef=null;badge("voiceBadge","Cloning…");status("voiceStatus","Decoding and preparing "+file.name+"…");
 let ctx;
 try{
  ctx=new (window.AudioContext||window.webkitAudioContext)();
  const decoded=await ctx.decodeAudioData(await file.arrayBuffer());
  if(decoded.duration<1)throw new Error("Reference audio must contain at least one second of speech.");
  const count=Math.min(decoded.length,Math.floor(5*decoded.sampleRate));
  let mono;
  if(decoded.numberOfChannels===1)mono=decoded.getChannelData(0).slice(0,count);
  else{mono=new Float32Array(count);for(let c=0;c<decoded.numberOfChannels;c++){const ch=decoded.getChannelData(c);for(let i=0;i<count;i++)mono[i]+=ch[i]/decoded.numberOfChannels}}
  const rate=decoded.sampleRate;await ctx.close();ctx=null;
  status("voiceStatus","Cloning "+(count/rate).toFixed(1)+" seconds of reference audio…");
  voiceRef=await tts.cloneVoice(mono,{inputSampleRate:rate,name:"female-reference"});
  badge("voiceBadge","Voice cloned",true);status("voiceStatus","Voice reference ready from "+file.name+".");
  log("Voice cloned from "+file.name+" at "+rate+" Hz.");
 }catch(e){voiceRef=null;badge("voiceBadge","Clone failed");status("voiceStatus","Voice cloning failed: "+e.message);log("Clone error: "+e.stack)}
 finally{if(ctx&&ctx.state!=="closed")await ctx.close().catch(()=>{});controls()}
}
$("clone").addEventListener("click",clone);
async function setupPlayer(){
 if(player)return;
 audioContext=new (window.AudioContext||window.webkitAudioContext)({sampleRate:tts.sampleRate,latencyHint:"interactive"});
 await audioContext.resume();
 destination=audioContext.createMediaStreamDestination();
 player=new moduleRef.StreamingPlayer({sampleRate:tts.sampleRate,audioContext,primeSeconds:0.02,leadSeconds:0.025,onUnderrun:i=>{status("streamStatus","Buffer underrun detected ("+i.count+"). Let the stream buffer slightly longer.");log("Underrun "+i.count)}});
 await player.resume();
 player.analyser.disconnect();player.analyser.connect(destination);
 $("player").srcObject=destination.stream;
 await $("player").play();
 status("streamState","Player connected");
 log("One persistent StreamingPlayer initialized.");
 controls();
}
async function speak(){
 const text=$("text").value.trim();if(!text||!voiceRef||busy)return;
 busy=true;controls();badge("playBadge","Streaming",true);status("streamState","Receiving continuous audio");status("streamStatus","Generating the full text and streaming audio directly to the player…");status("metrics","");
 const started=performance.now();let first=0,chunks=0;
 try{
  await setupPlayer();await audioContext.resume();await player.resume();player.reset();
  const metrics=await tts.generate(text,{voice:voiceRef,onChunk:(audio,meta)=>{
   if(!audio?.length)return;
   if(!first){first=performance.now();status("streamStatus","Audio playback started; Pocket TTS is continuing to generate into the same stream.");log("First audio reached player in "+Math.round(first-started)+" ms.")}
   chunks++;player.play(audio,meta);
  }});
  if(!chunks)throw new Error("Pocket TTS returned no audio.");
  player.flush();
  const end=Number(player._nextStartTime)||audioContext.currentTime;
  const wait=Math.max(0,(end-audioContext.currentTime)*1000);
  if(wait)await new Promise(r=>setTimeout(r,wait+40));
  status("streamState","Stream complete");badge("playBadge","Complete",true);
  status("streamStatus","Finished. The complete generated passage played through one continuous player session.");
  status("metrics","First audio: "+Math.round(first-started)+" ms · Total: "+Math.round(performance.now()-started)+" ms · Audio: "+(metrics.audioDuration||0).toFixed(2)+" s · "+(metrics.rtfx||0).toFixed(2)+"× real time.");
  log("Completed one stream; "+chunks+" internal audio packets were joined by StreamingPlayer.");
 }catch(e){badge("playBadge","Error");status("streamState","Playback error");status("streamStatus","Streaming failed: "+e.message);log("Streaming error: "+e.stack)}
 finally{busy=false;controls()}
}
$("speak").addEventListener("click",speak);
$("stop").addEventListener("click",async()=>{if(tts)await tts.stop().catch(()=>{});if(player)player.stop();busy=false;badge("playBadge","Stopped");status("streamState","Stopped");status("streamStatus","Stream stopped.");controls()});
$("reset").addEventListener("click",()=>{if(player){player.stop();player.reset();badge("playBadge","Idle");status("streamState","Player reset");status("streamStatus","Player cleared. Ready for another full passage.")}});
window.addEventListener("pagehide",()=>{try{player?.stop();tts?.destroy();audioContext?.close()}catch{}});
