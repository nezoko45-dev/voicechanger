const API=window.pocketMorph.api;const $=id=>document.getElementById(id);let socket=null,busy=false,playQueue=[],playing=false;
async function request(path,options={}){const r=await fetch(API+path,options);const data=await r.json().catch(()=>({}));if(!r.ok)throw new Error(data.detail||"Request failed");return data}
function status(s){$("status").textContent=s}
async function init(){try{const h=await request("/health");const ds=await request("/devices");$("device").innerHTML=ds.map(d=>`<option value="${d.id}">${d.name.replaceAll("&","&amp;").replaceAll("<","&lt;")}</option>`).join("");$("mic").value=ds.length+" input device(s) found";status(h.dictation_model?"Pocket TTS and offline dictation ready.":"Pocket TTS ready; offline dictation model missing.");}catch(e){status(e.message)}}
$("upload").onclick=async()=>{const f=$("voice").files[0];if(!f)return status("Choose a WAV file first.");const form=new FormData();form.append("file",f);try{await request("/voice",{method:"POST",body:form});$("voiceStatus").textContent="Voice loaded: "+f.name;$("start").disabled=false;status("Cloned voice reference loaded. Ready to listen.");}catch(e){status(e.message)}};
async function playNext(){
 if(playing||playQueue.length===0)return;
 playing=true;
 const item=playQueue.shift(),p=$("player");
 try{
  p.pause();p.src=API+item.url;
  const out=$("output").value;
  if(out&&p.setSinkId)await p.setSinkId(out);
  p.onended=()=>{playing=false;$("transcript").textContent="";status("Listening for your next sentence…");playNext();};
  p.onerror=()=>{playing=false;status("Audio playback failed.");playNext();};
  await p.play();status("Speaking with your cloned voice…");
 }catch(err){playing=false;status("Playback error: "+err.message);playNext();}
}
function connect(){
 socket=new WebSocket(API.replace("http","ws")+"/events");
 socket.onmessage=async e=>{
  const m=JSON.parse(e.data);
  if(m.type==="transcript"){
   if(!playing)$("transcript").textContent=m.text;
   if(m.final){busy=true;status("Generating cloned speech…");}
  }
  if(m.type==="speech_ready"){playQueue.push(m);playNext();}
  if(m.type==="error"){status(m.message);busy=false;}
 };
 socket.onclose=()=>setTimeout(connect,1500);
}
$("start").onclick=async()=>{try{await request("/start",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({device:Number($("device").value)})});$("start").disabled=true;$("stop").disabled=false;status("Listening continuously. Speak a sentence.");}catch(e){status(e.message)}};
$("stop").onclick=async()=>{await request("/stop",{method:"POST"});$("start").disabled=false;$("stop").disabled=true;status("Stopped listening.");};
async function outputs(){if(!navigator.mediaDevices?.enumerateDevices)return;try{const temp=await navigator.mediaDevices.getUserMedia({audio:true});temp.getTracks().forEach(t=>t.stop());}catch{}const ds=await navigator.mediaDevices.enumerateDevices();$("output").innerHTML=ds.filter(d=>d.kind==="audiooutput").map(d=>`<option value="${d.deviceId}">${d.label||"Audio output"}</option>`).join("");}
connect();init();outputs();navigator.mediaDevices?.addEventListener?.("devicechange",outputs);
