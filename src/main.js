import { PocketTTS } from "pocket-tts-js";
import Typo from "typo-js";
let tts=null,voiceRef=null,speechRecognition=null;
let listening=false,speaking=false,playerUrl=null,microphoneStream=null;
let finalizedTranscript="";
let ttsLoadPromise=null,lastSpeechTiming=null,spellingDictionary=null,spellingLoadPromise=null;
let recognitionRestartTimer=null,recognitionQueue=Promise.resolve();
const $=id=>document.getElementById(id);
const log=message=>{$("log").textContent+="\n"+message;$("log").scrollTop=$("log").scrollHeight};
const status=(id,message)=>$(id).textContent=message;
const badge=(id,message,ready=false)=>{$(id).textContent=message;$(id).classList.toggle("ready",ready)};
const clean=value=>String(value||"").trim().replace(/\s+/g," ");

function updateButtons(){
  $("voiceFile").disabled=!tts;
  $("cloneVoice").disabled=!tts||!$("voiceFile").files?.[0];
  $("startMic").disabled=!(window.SpeechRecognition||window.webkitSpeechRecognition)||!(/Edg\//.test(navigator.userAgent))||listening;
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

const VOSK_MODEL_URL="https://fiddle-app.github.io/voice-models/vosk-model-small-en-us-0.15.tar.gz";
const SPELL_DICTIONARY_BASE="https://cdn.jsdelivr.net/npm/dictionary-en@4.0.0/";
async function loadSpellingDictionary(){
 if(spellingDictionary)return spellingDictionary;
 if(spellingLoadPromise)return spellingLoadPromise;
 spellingLoadPromise=(async()=>{
  const [affResponse,dicResponse]=await Promise.all([
   fetch(SPELL_DICTIONARY_BASE+"index.aff"),
   fetch(SPELL_DICTIONARY_BASE+"index.dic")
  ]);
  if(!affResponse.ok||!dicResponse.ok)throw new Error("Could not download the English spelling dictionary.");
  const [affData,wordsData]=await Promise.all([affResponse.text(),dicResponse.text()]);
  spellingDictionary=new Typo("en_US",affData,wordsData);
  if(!spellingDictionary.loaded)throw new Error("English spelling dictionary did not initialize.");
  log("Automatic spell correction ready · English Hunspell dictionary loaded.");
  status("correctionStatus","Automatic English spell correction is ready.");
  return spellingDictionary;
 })();
 try{return await spellingLoadPromise;}finally{spellingLoadPromise=null;}
}
function editDistance(a,b){
 const previous=Array.from({length:b.length+1},(_,i)=>i);
 for(let i=1;i<=a.length;i++){
  let diagonal=previous[0];previous[0]=i;
  for(let j=1;j<=b.length;j++){
   const above=previous[j],cost=a[i-1]===b[j-1]?0:1;
   previous[j]=Math.min(previous[j]+1,previous[j-1]+1,diagonal+cost);
   diagonal=above;
  }
 }
 return previous[b.length];
}
function preserveCase(source,target){
 if(source===source.toUpperCase())return target.toUpperCase();
 if(source[0]&&source[0]===source[0].toUpperCase())return target[0].toUpperCase()+target.slice(1);
 return target;
}
function autoCorrectText(text){
 const input=clean(text);
 if(!spellingDictionary)return input;
 return input.replace(/[A-Za-z]+(?:['’][A-Za-z]+)?/g,word=>{
  if(word.length<3||spellingDictionary.check(word))return word;
  if(word[0]===word[0].toUpperCase()&&word[0]!==word[0].toLowerCase())return word;
  const suggestions=spellingDictionary.suggest(word,5)||[];
  const suggestion=suggestions.find(candidate=>editDistance(word.toLowerCase(),candidate.toLowerCase())<=(word.length>=8?2:1));
  return suggestion?preserveCase(word,suggestion):word;
 });
}
function scoreRecognitionCandidate(candidate){
 const raw=clean(candidate.text);
 if(!raw)return -Infinity;
 const words=raw.match(/[A-Za-z]+(?:['’][A-Za-z]+)?/g)||[];
 let known=0,fixable=0,unfixable=0;
 for(const word of words){
  if(!spellingDictionary||spellingDictionary.check(word)){known++;continue;}
  const suggestions=spellingDictionary.suggest(word,3)||[];
  if(suggestions.some(item=>editDistance(word.toLowerCase(),item.toLowerCase())<=(word.length>=8?2:1)))fixable++;
  else unfixable++;
 }
 const confidence=Math.max(0.0001,Math.min(1,Number(candidate.confidence)||0.0001));
 return Math.log(confidence)*0.35+(known/Math.max(1,words.length))*0.9+(fixable/Math.max(1,words.length))*0.25-(unfixable/Math.max(1,words.length))*0.45;
}
function chooseRecognitionText(result){
 const alternatives=Array.isArray(result?.alternatives)?result.alternatives:[];
 if(!alternatives.length)return clean(result?.text||"");
 const candidates=alternatives.filter(item=>item&&typeof item.text==="string");
 if(result?.text&&!candidates.some(item=>clean(item.text)===clean(result.text)))candidates.push({text:result.text,confidence:result.confidence});
 if(!candidates.length)return clean(result?.text||"");
 candidates.sort((a,b)=>scoreRecognitionCandidate(b)-scoreRecognitionCandidate(a));
 const selected=candidates[0],original=clean(result?.text||"");
 if(clean(selected.text)!==original)log("Vosk alternative ranking selected: "+clean(selected.text)+" (instead of "+original+").");
 return clean(selected.text);
}
function formatFinalSpeech(text){
 let phrase=clean(text);
 if(!phrase)return "";
 phrase=phrase.charAt(0).toLocaleUpperCase("en-US")+phrase.slice(1);
 if(!/[.!?…]$/.test(phrase))phrase+=".";
 return phrase;
}

async function loadContextModel(){
 if(contextModel)return contextModel;
 if(contextModelPromise)return contextModelPromise;
 contextModelPromise=(async()=>{
  status("correctionStatus","Loading compact on-device language model (first use downloads about 45 MB)…");
  const fillMask=await pipeline("fill-mask","Xenova/albert-base-v2",{dtype:"q8",device:"wasm"});
  contextModel=fillMask;
  log("Context-aware language model ready · ALBERT fill-mask · quantized WASM · cached by the browser.");
  status("correctionStatus","Context-aware sentence correction is ready · on-device language model + Vosk alternatives.");
  return contextModel;
 })();
 try{return await contextModelPromise;}finally{contextModelPromise=null;}
}
function tokenSimilarity(a,b){
 const x=a.toLowerCase(),y=b.toLowerCase();
 return 1-editDistance(x,y)/Math.max(x.length,y.length,1);
}
async function contextCorrectText(text){
 const input=clean(text);
 if(!input)return input;
 let model;
 try{model=await loadContextModel();}catch(error){log("Context model unavailable; using spelling correction only: "+error.message);return autoCorrectText(input);}
 const words=input.match(/[A-Za-z]+(?:['’][A-Za-z]+)?|[^A-Za-z]+/g)||[];
 let changed=0;
 for(let i=0;i<words.length&&changed<4;i++){
  const word=words[i];
  if(!/^[A-Za-z]{3,}$/.test(word))continue;
  const left=words.slice(Math.max(0,i-5),i).join("").trim();
  const right=words.slice(i+1,Math.min(words.length,i+6)).join("").trim();
  const masked=(left+" [MASK] "+right).trim();
  try{
   const predictions=await model(masked,{top_k:20});
   const candidates=(Array.isArray(predictions)?predictions:[]).map(item=>({word:String(item.token_str||"").trim().replace(/^##/,""),score:Number(item.score)||0})).filter(item=>/^[A-Za-z]{3,}$/.test(item.word));
   const best=candidates.find(item=>tokenSimilarity(word,item.word)>=0.5&&item.word.toLowerCase()!==word.toLowerCase());
   const currentIsKnown=spellingDictionary?.check(word)??true;
   if(best&&best.score>=0.035&&(!currentIsKnown||best.score>=0.16)){
    const old=word;words[i]=preserveCase(old,best.word);changed++;
    log("Context correction: "+old+" → "+words[i]+" · model confidence "+best.score.toFixed(3));
   }
  }catch(error){log("Context correction skipped for '"+word+"': "+error.message);}
 }
 return autoCorrectText(words.join(""));
}

function renderInterimSpeech(rawPartial){
 const partial=autoCorrectText(clean(rawPartial));
 const combined=[finalizedTranscript,partial].filter(Boolean).join(finalizedTranscript&&partial?" ":"");
 $("transcript").value=combined;
 $("liveInterim").textContent=partial?"Listening · "+partial:"";
 updateButtons();
}
async function handleRecognizedPhrase(rawPhrase){
 const corrected=autoCorrectText(rawPhrase);
 if(!corrected)return;
 if(corrected!==rawPhrase)log("Automatic spelling correction: "+rawPhrase+" → "+corrected);
 const phrase=formatFinalSpeech(corrected);
 finalizedTranscript=[finalizedTranscript,phrase].filter(Boolean).join(finalizedTranscript?" ":"");
 $("transcript").value=finalizedTranscript;
 $("liveInterim").textContent="";
 updateButtons();
 if(tts&&voiceRef&&!speaking){
  try{await speak(phrase);}catch(error){status("loopStatus","Pocket TTS failed: "+error.message);log("Speech output error: "+(error.stack||error));}
 }
}
function edgeRecognitionConstructor(){
 return window.SpeechRecognition||window.webkitSpeechRecognition||null;
}
function startMicCapture(){
 const Recognition=edgeRecognitionConstructor();
 if(!Recognition)throw new Error("This browser does not support the Web Speech API. Open VoiceChanger in Microsoft Edge.");
 if(!/Edg\\//.test(navigator.userAgent))throw new Error("Please open VoiceChanger in Microsoft Edge. Chrome cannot use Edge's recognition engine.");
 speechRecognition=new Recognition();
 speechRecognition.lang="en-US";
 speechRecognition.continuous=true;
 speechRecognition.interimResults=true;
 speechRecognition.maxAlternatives=5;
 speechRecognition.onstart=()=>{
  badge("micBadge","Listening",true);
  badge("recognitionBadge","Edge ready",true);
  status("recognitionStatus","Microsoft Edge speech recognition is active.");
  status("loopStatus","Edge is listening. Speak naturally; interim words appear as you talk.");
  log("Microsoft Edge speech recognition started · en-US · continuous + interim results.");
 };
 speechRecognition.onresult=event=>{
  if(!listening||speaking)return;
  let interim="";
  const finals=[];
  for(let i=event.resultIndex;i<event.results.length;i++){
   const result=event.results[i];
   const best=result[0];
   if(!best?.transcript)continue;
   if(result.isFinal)finals.push(best.transcript);
   else interim+=best.transcript;
  }
  if(interim)renderInterimSpeech(interim);
  if(finals.length){
   $("liveInterim").textContent="";
   recognitionQueue=recognitionQueue.then(async()=>{
    for(const phrase of finals){
     if(!listening)return;
     await handleRecognizedPhrase(phrase);
    }
   }).catch(error=>log("Recognition phrase processing error: "+error.message));
  }
 };
 speechRecognition.onerror=event=>{
  log("Edge recognition event: "+event.error+(event.message?" · "+event.message:""));
  if(event.error==="not-allowed"||event.error==="service-not-allowed"){
   listening=false;
   badge("micBadge","Permission blocked");
   status("loopStatus","Edge speech recognition permission was denied. Allow microphone access for this site in Edge.");
   updateButtons();
  }else if(event.error==="audio-capture"){
   status("loopStatus","Edge could not access the microphone. Check the selected Windows input device.");
  }else if(event.error!=="no-speech"&&event.error!=="aborted"){
   status("loopStatus","Edge recognition issue: "+event.error+". It will try to restart automatically.");
  }
 };
 speechRecognition.onend=()=>{
  if(!listening)return;
  if(speaking)return;
  if(recognitionRestartTimer)clearTimeout(recognitionRestartTimer);
  recognitionRestartTimer=setTimeout(()=>{
   recognitionRestartTimer=null;
   if(!listening||speaking||!speechRecognition)return;
   try{speechRecognition.start();}catch(error){log("Edge recognition restart deferred: "+error.message);}
  },250);
 };
 try{speechRecognition.start();}
 catch(error){speechRecognition=null;throw error;}
 updateButtons();
}
function stopMicCapture(){
 if(recognitionRestartTimer){clearTimeout(recognitionRestartTimer);recognitionRestartTimer=null;}
 if(speechRecognition){
  const current=speechRecognition;speechRecognition=null;
  current.onresult=null;current.onerror=null;current.onend=null;current.onstart=null;
  try{current.stop();}catch{}
 }
}
async function startListening(){
 if(listening)return;
 const Recognition=edgeRecognitionConstructor();
 if(!Recognition)throw new Error("Speech recognition is not available in this browser.");
 if(!/Edg\\//.test(navigator.userAgent))throw new Error("Open this page in Microsoft Edge to use Edge speech recognition.");
 finalizedTranscript=clean($("transcript").value);
 listening=true;
 badge("micBadge","Starting…",true);
 badge("recognitionBadge","Starting");
 status("loopStatus","Starting Microsoft Edge speech recognition…");
 status("recognitionStatus","Edge handles speech recognition; no Vosk model download is needed.");
 status("correctionStatus","Automatic English spelling cleanup is enabled after Edge recognition.");
 updateButtons();
 try{
  await loadSpellingDictionary().catch(error=>log("Spelling dictionary unavailable; Edge transcript will be used as-is: "+error.message));
  if(!listening)return;
  startMicCapture();
 }catch(error){
  listening=false;stopMicCapture();
  badge("micBadge","Startup error");
  status("loopStatus","Could not start Edge recognition: "+error.message);
  log("Edge recognition startup error: "+error.name+": "+error.message);
  updateButtons();
 }
}
async function stopListening(){
 listening=false;stopMicCapture();
 $("liveInterim").textContent="";
 badge("micBadge","Stopped");
 status("loopStatus","Edge speech recognition stopped.");
 updateButtons();
}
function pauseAudioInput(){}
function resumeAudioInput(){}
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
      timingNote=" · Edge recognition does not provide word timestamps; original speech timing unavailable";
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
    if(listening){badge("micBadge","Listening",true);status("loopStatus","Vosk is listening locally.");}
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
$("clearText").addEventListener("click",()=>{finalizedTranscript="";$("transcript").value="";$("liveInterim").textContent="";lastSpeechTiming=null;updateButtons()});
window.addEventListener("beforeunload",()=>{
  listening=false;stopMicCapture();
  if(playerUrl)URL.revokeObjectURL(playerUrl);
  try{tts?.destroy?.()}catch{}
});
log("VoiceChanger ready · Microsoft Edge speech recognition + Pocket TTS voice cloning.");
