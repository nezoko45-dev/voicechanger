import { createModel } from 'https://cdn.jsdelivr.net/npm/vosk-browser@0.0.8/+esm';

const $=id=>document.getElementById(id);
const MODEL_URL='https://fiddle-app.github.io/voice-models/vosk-model-small-en-us-0.15.tar.gz';
const MODEL_BYTES=41116628;
function setProgress(p){$('progress').style.width=Math.max(0,Math.min(100,p))+'%';}
async function downloadVoskWithProgress(){
  const response=await fetch(MODEL_URL,{cache:'force-cache'});
  if(!response.ok)throw new Error('Vosk download failed: HTTP '+response.status);
  if(!response.body)throw new Error('This browser cannot show download progress.');
  const total=Number(response.headers.get('content-length'))||MODEL_BYTES;
  const reader=response.body.getReader();const chunks=[];let loaded=0;
  while(true){const {done,value}=await reader.read();if(done)break;chunks.push(value);loaded+=value.byteLength;
    const pct=Math.min(100,loaded/total*100);setProgress(pct*0.18);
    detail('Downloading Vosk: '+(loaded/1048576).toFixed(1)+' / '+(total/1048576).toFixed(1)+' MB ('+pct.toFixed(0)+'%).');
  }
  return URL.createObjectURL(new Blob(chunks,{type:'application/gzip'}));
}
const worker=new Worker(new URL('./tts.worker.js',import.meta.url),{type:'module'});
let model=null,recognizer=null,stream=null,context=null,processor=null,source=null;
let ready=false,listening=false,busy=false,speakerReady=false,requestId=0;
function status(s,kind=''){ $('status').textContent=s;$('dot').className='dot '+kind; }
function detail(s){$('detail').textContent=s;}
function workerCall(type,data,transfer=[]){const id=++requestId;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Voice engine timed out')),900000);const handler=e=>{if(e.data.id!==id)return;clearTimeout(timer);worker.removeEventListener('message',handler);e.data.type==='error'?reject(new Error(e.data.message)):resolve(e.data);};worker.addEventListener('message',handler);worker.postMessage({id,type,data},transfer);});}
worker.addEventListener('message',e=>{if(e.data.type==='progress'){$('progress').style.width=Math.round((e.data.progress||0)*100)+'%';}});
$('load').onclick=async()=>{ $('load').disabled=true;try{status('Checking WebGPU…','busy');if(!navigator.gpu)throw new Error('WebGPU is unavailable. Try current Chrome/Edge and update your graphics driver.');const adapter=await navigator.gpu.requestAdapter();if(!adapter)throw new Error('Chrome could not access a WebGPU adapter.');status('Downloading Vosk model…','busy');setProgress(0);const modelBlobUrl=await downloadVoskWithProgress();status('Initializing Vosk…','busy');detail('Download complete. Loading Vosk into memory…');try{model=await createModel(modelBlobUrl);}finally{URL.revokeObjectURL(modelBlobUrl);}setProgress(20);status('Loading Chatterbox WebGPU model…','busy');detail('Loading Chatterbox ONNX weights. This can take a while on first launch.');await workerCall('load',{device:'webgpu'});ready=true;setProgress(100);status('Models loaded','ok');detail('Choose a reference WAV, then start listening.');$('start').disabled=false;}catch(e){status('Load failed');detail(e.message);$('load').disabled=false;console.error(e);}};
$('voice').onchange=async e=>{const file=e.target.files?.[0];if(!file)return;$('voiceName').textContent='Preparing '+file.name+'…';try{const array=await file.arrayBuffer();const ac=new AudioContext({sampleRate:24000});const decoded=await ac.decodeAudioData(array);const channel=decoded.getChannelData(0);const pcm=new Float32Array(channel);await ac.close();await workerCall('speaker',{audioData:pcm.buffer},[pcm.buffer]);speakerReady=true;$('voiceName').textContent='Voice ready: '+file.name;}catch(err){speakerReady=false;$('voiceName').textContent='Could not load WAV: '+err.message;}};
function newRecognizer(){if(recognizer){try{recognizer.remove()}catch{}}recognizer=new model.KaldiRecognizer();recognizer.on('result',m=>{const text=m.result?.text?.trim();if(text&&listening&&!busy)echo(text);});recognizer.on('error',m=>{console.warn('Vosk recognizer error',m);if(listening&&!busy)resetRecognizer();});}
async function echo(text){if(busy||!listening)return;busy=true;$('heard').textContent=text;$('spoken').textContent='Generating speech…';status('Generating voice…','busy');try{const result=await workerCall('generate',{text});const audio=new Float32Array(result.waveform);const playback=new AudioContext();const buffer=playback.createBuffer(1,audio.length,24000);buffer.copyToChannel(audio,0);const node=playback.createBufferSource();node.buffer=buffer;node.connect(playback.destination);await new Promise(resolve=>{node.onended=resolve;node.start();});await playback.close();$('spoken').textContent=text;}catch(e){$('spoken').textContent='Speech error: '+e.message;console.error(e);}finally{if(listening){resetRecognizer();busy=false;status('Listening…','ok');}}}
function resetRecognizer(){newRecognizer();}
async function start(){if(!ready||!speakerReady){detail('Load the models and choose a reference WAV first.');return;}try{stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});context=new AudioContext({sampleRate:16000});await context.resume();source=context.createMediaStreamSource(stream);processor=context.createScriptProcessor(4096,1,1);processor.onaudioprocess=e=>{if(listening&&!busy&&recognizer){try{recognizer.acceptWaveform(e.inputBuffer)}catch(err){console.warn(err);resetRecognizer();}}};source.connect(processor);processor.connect(context.destination);newRecognizer();listening=true;$('start').disabled=true;$('stop').disabled=false;status('Listening…','ok');detail('Speak a sentence, then pause. Recognition pauses while Chatterbox speaks.');}catch(e){status('Microphone unavailable');detail(e.message);stop();}}
function stop(){listening=false;busy=false;if(recognizer){try{recognizer.remove()}catch{}recognizer=null;}if(processor){processor.disconnect();processor.onaudioprocess=null;processor=null;}if(source){source.disconnect();source=null;}if(context){context.close().catch(()=>{});context=null;}if(stream){stream.getTracks().forEach(t=>t.stop());stream=null;}$('start').disabled=!ready;$('stop').disabled=true;status('Stopped');}
$('start').onclick=start;$('stop').onclick=stop;window.addEventListener('beforeunload',()=>{stop();model?.terminate();worker.terminate();});