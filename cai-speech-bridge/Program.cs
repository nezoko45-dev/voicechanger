using System.Threading.Tasks;
using System.Threading;
using System.Linq;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Runtime.InteropServices;
using System.Diagnostics;
using System.Windows.Forms;
using System.Windows.Automation;



internal static class Program
{
    private static Mutex? singleInstance;
    [STAThread]
    private static void Main()
    {
        singleInstance = new Mutex(true, @"Local\CAISpeechBridge_8788", out bool createdNew);
        if (!createdNew) { singleInstance.Dispose(); MessageBox.Show("The PocketWebTools Speech Bridge is already running. Use the existing bridge window and localhost page.", "Speech Bridge already running", MessageBoxButtons.OK, MessageBoxIcon.Information); return; }
        ApplicationConfiguration.Initialize();
        Application.Run(new BridgeForm());
        singleInstance.ReleaseMutex();
        singleInstance.Dispose();
    }
}

sealed class BridgeForm : Form {
 const string LocalPage = """
<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>PocketWebTools Voice Loop</title><style>body{font:16px system-ui;background:#101522;color:#f5f7ff;max-width:700px;margin:30px auto;padding:18px}section{background:#192236;padding:16px;border-radius:12px;margin:12px 0}button{padding:12px;margin:5px;border:0;border-radius:8px;background:#3155a5;color:white;font:inherit;cursor:pointer}textarea,pre{width:100%;box-sizing:border-box;background:#111827;color:white;padding:12px;border-radius:8px;border:1px solid #38445c}textarea{min-height:80px}pre{white-space:pre-wrap}</style></head><body><h1>🎙 PocketWebTools Voice Loop</h1><section><b>Local EXE connection</b><pre id="status">Connected to this EXE page.</pre></section><section><h2>Chrome live dictation</h2><button id="start">🎙 Start listening</button><button id="stop">Stop</button><pre id="mic">Idle</pre><pre id="last">Last phrase: —</pre><pre id="live">Speak to see live words…</pre></section><section><h2>Manual</h2><textarea id="txt" placeholder="Type a message"></textarea><button id="send">Generate speech</button><pre id="log">Ready</pre></section><script>
const $=x=>document.querySelector(x);async function api(p,b){let r=await fetch(p,{method:b?'POST':'GET',headers:b?{'Content-Type':'application/json'}:{},body:b?JSON.stringify(b):undefined});let j=await r.json();if(!r.ok||j.ok===false)throw Error(j.error||'Bridge error');return j}
const SR=window.SpeechRecognition||window.webkitSpeechRecognition;let rec=null,desired=false,recognitionRunning=false,restarting=false,finalBuffer='',flushTimer=0,interim='';
function flushPhrase(){clearTimeout(flushTimer);const phrase=finalBuffer.trim();finalBuffer='';interim='';$('#live').textContent='';if(!phrase)return;$('#last').textContent='Last phrase: '+phrase;$('#mic').textContent='Sending phrase to PocketWebTools…';api('/transcript',{text:phrase}).then(()=>{$('#mic').textContent='Waiting for AI audio to finish…'}).catch(e=>{$('#mic').textContent='Send failed: '+e.message;});}
function startRecognition(){if(!desired||!rec||recognitionRunning||restarting)return;try{restarting=true;rec.start();}catch(e){if(e.name!=='InvalidStateError')$('#mic').textContent='Chrome recognition start failed: '+e.message;}finally{setTimeout(()=>restarting=false,300);}}
if(SR){rec=new SR();rec.lang='en-US';rec.continuous=true;rec.interimResults=true;rec.maxAlternatives=1;
rec.onstart=()=>{recognitionRunning=true;$('#mic').textContent='Chrome recognition is listening';};
rec.onresult=e=>{let interimText='';for(let i=e.resultIndex;i<e.results.length;i++){const result=e.results[i],t=result[0].transcript;if(result.isFinal){finalBuffer+=(finalBuffer?' ':'')+t.trim();}else interimText+=t;}interim=interimText;$('#live').textContent=(finalBuffer+' '+interim).trim();const liveText=$('#live').textContent;if(liveText!==lastPartial){lastPartial=liveText;api('/dictation/partial',{text:liveText}).catch(()=>{});}if(finalBuffer.trim()){clearTimeout(flushTimer);flushTimer=setTimeout(flushPhrase,900);}};
rec.onerror=e=>{$('#mic').textContent='Chrome recognition: '+e.error;};
rec.onend=()=>{recognitionRunning=false;if(desired){setTimeout(syncRecognition,350);}};
}else{$('#mic').textContent='This Chrome build does not expose SpeechRecognition. Use current Google Chrome.';}
async function syncRecognition(){if(!desired)return;try{const state=await api('/listen/state');if(!state.listeningAllowed){if(recognitionRunning){try{rec.stop()}catch{}}$('#mic').textContent=state.waitingForAudio?'Paused during AI playback':'Recognition paused';return;}startRecognition();}catch(e){$('#mic').textContent='Bridge status error: '+e.message;}}
setInterval(syncRecognition,500);
async function send(t){if(!t.trim())return;try{await api('/transcript',{text:t});$('#txt').value='';$('#log').textContent='Sent: '+t}catch(e){$('#log').textContent=e.message}}
$('#send').onclick=()=>send($('#txt').value);$('#txt').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();send($('#txt').value)}};
$('#start').onclick=async()=>{try{if(!SR)throw Error('Chrome SpeechRecognition is unavailable.');desired=true;$('#mic').textContent='Starting Chrome speech recognition…';let j=await api('/listen/start',{});$('#mic').textContent=j.message||'Listening with Chrome';await syncRecognition();}catch(e){desired=false;$('#mic').textContent=e.message}};
$('#stop').onclick=async()=>{desired=false;clearTimeout(flushTimer);finalBuffer='';if(recognitionRunning){try{rec.stop()}catch{}}try{let j=await api('/listen/stop',{});$('#mic').textContent=j.message||'Stopped'}catch(e){$('#mic').textContent=e.message}};
</script></body></html>
""";

 const string ControlsUrl="http://127.0.0.1:8788/";
 const string PocketTtsUrl="https://pocketweb.tools/voice-cloning";
 HttpListener listener=new(); CancellationTokenSource stop=new(); OfflineSpeech offline=new();
 bool audioWasPlaying=false,audioMonitorBusy=false,waitingForAudio=false,autoListen=false,ttsSubmitted=false,caiBackgroundStateLogged=false,speechDetected=false; volatile bool pocketTtsBusy=false; DateTime lastAudioAt=DateTime.MinValue, waitingSince=DateTime.MinValue,ttsSubmittedAt=DateTime.MinValue; System.Windows.Forms.Timer audioTimer=new(){Interval=650}, minimizeTimer=new(){Interval=2000}, recognitionWatchdog=new(){Interval=1000}; bool recoveryBusy=false;
 TextBox log=new(){Multiline=true,Dock=DockStyle.Fill,ReadOnly=true,ScrollBars=ScrollBars.Vertical};
 TextBox transcript=new(){Multiline=true,Dock=DockStyle.Fill,ReadOnly=true,ScrollBars=ScrollBars.Vertical,Font=new System.Drawing.Font("Segoe UI",14)};
 Panel transcriptPanel=new(){Dock=DockStyle.Top,Height=135,Padding=new Padding(8)};
 Label transcriptLabel=new(){Text="LIVE CHROME DICTATION",Dock=DockStyle.Top,Height=25,TextAlign=System.Drawing.ContentAlignment.MiddleLeft};
 public BridgeForm(){Text="PocketWebTools Speech Bridge";Width=620;Height=440;transcriptPanel.Controls.Add(transcript);transcriptPanel.Controls.Add(transcriptLabel);Controls.Add(log);Controls.Add(transcriptPanel);offline.Status+=Write;offline.SpeechStarted+=()=>{try{BeginInvoke(new Action(()=>{speechDetected=true;ShowBridgeWindowForDictation();transcript.Text="Listening…";}));}catch{}};offline.PartialTranscript+=t=>{try{BeginInvoke(new Action(()=>{if(!IsDisposed)transcript.Text=t;}));}catch{}};offline.SpeechEnded+=()=>{Write("Speech pause detected; waiting for Vosk final phrase.");};offline.Phrase+=t=>{Write("Offline phrase: "+t);try{BeginInvoke(new Action(async()=>{transcript.Text=t;speechDetected=false;pocketTtsBusy=true;Write("Final transcript displayed in EXE; restoring Chrome and sending the text to PocketWebTools.");ShowChromeForPhrase();try{await SendAndEnableVoice(t);}catch(Exception e){Write("TTS submit error: "+e.Message);}finally{pocketTtsBusy=false;}}));}catch(Exception e){Write("TTS submit error: "+e.Message);}};Shown+=async(_,_)=>{try{listener.Prefixes.Add("http://127.0.0.1:8788/");listener.Start();Write("Localhost bridge ready at 127.0.0.1:8788 — waiting for Start listening.");while(!stop.IsCancellationRequested){var c=await listener.GetContextAsync();_=Task.Run(()=>HandleRequest(c));}}catch(Exception e){Write("STARTUP ERROR: "+e.Message);}};FormClosing+=(_,_)=>{stop.Cancel();listener.Close();offline.Dispose();audioTimer.Stop();audioTimer.Dispose();minimizeTimer.Stop();minimizeTimer.Dispose();recognitionWatchdog.Stop();recognitionWatchdog.Dispose();};}
 async Task EnsureDebugChrome(){using var http=new HttpClient();Process? chromeProcess=null;try{using var r=await http.GetAsync("http://127.0.0.1:9222/json/version");if(r.IsSuccessStatusCode){Write("Chrome debugging port 9222 already active.");await EnsureControlPage(http);await EnsurePocketTtsPage(http);IntPtr existing=FindChrome();if(existing!=IntPtr.Zero){ShowWindow(existing,SW_RESTORE);CenterChromeWindow(existing);Write("Existing debug Chrome restored and centered for startup.");}else Write("Debug port is active, but its Chrome window could not be located.");return;}}catch{} string? chrome=FindChromePath();if(chrome==null)throw new Exception("Chrome executable not found.");string profile=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"CAISpeechBridge","ChromeDebugProfile");Directory.CreateDirectory(profile);chromeProcess=Process.Start(new ProcessStartInfo(chrome){UseShellExecute=false,WindowStyle=ProcessWindowStyle.Normal,Arguments="--remote-debugging-port=9222 --remote-allow-origins=* --user-data-dir=\""+profile+"\" --no-first-run --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --autoplay-policy=no-user-gesture-required --new-window https://pocketweb.tools/voice-cloning http://127.0.0.1:8788/"});Write("Started dedicated Chrome debug process; waiting for its window and debugging port.");for(int i=0;i<40;i++){try{using var r=await http.GetAsync("http://127.0.0.1:9222/json/version");if(r.IsSuccessStatusCode){IntPtr chromeWindow=IntPtr.Zero;if(chromeProcess!=null){for(int w=0;w<20&&chromeWindow==IntPtr.Zero;w++){chromeProcess.Refresh();chromeWindow=chromeProcess.MainWindowHandle;if(chromeWindow==IntPtr.Zero)await Task.Delay(100);}}if(chromeWindow==IntPtr.Zero)chromeWindow=FindChrome();if(chromeWindow!=IntPtr.Zero){ShowWindow(chromeWindow,SW_RESTORE);CenterChromeWindow(chromeWindow);Write("Debug Chrome is now visible and centered; 2-second minimize timer will handle hiding it.");}else Write("Chrome debug port is ready, but the window handle is not available yet.");await EnsureControlPage(http);await EnsurePocketTtsPage(http);return;}}catch{}await Task.Delay(500);}throw new Exception("Chrome debug startup timed out.");}
 async Task EnsureControlPage(HttpClient http){using var tabs=JsonDocument.Parse(await http.GetStringAsync("http://127.0.0.1:9222/json/list"));foreach(var t in tabs.RootElement.EnumerateArray()){if(t.TryGetProperty("url",out var u)&&u.GetString()?.StartsWith(ControlsUrl,StringComparison.OrdinalIgnoreCase)==true){Write("Local controls already open in debug Chrome.");return;}}using var opened=await http.PutAsync("http://127.0.0.1:9222/json/new?"+Uri.EscapeDataString(ControlsUrl),new StringContent(""));if(!opened.IsSuccessStatusCode)throw new Exception("Could not open local controls: "+opened.StatusCode);Write("Opened local controls in SAME debug Chrome.");}
 async Task EnsurePocketTtsPage(HttpClient http){using var tabs=JsonDocument.Parse(await http.GetStringAsync("http://127.0.0.1:9222/json/list"));foreach(var t in tabs.RootElement.EnumerateArray()){if(t.TryGetProperty("url",out var u)&&u.GetString()?.StartsWith(PocketTtsUrl,StringComparison.OrdinalIgnoreCase)==true){Write("PocketWebTools Voice Cloning tab is ready.");return;}}using var opened=await http.PutAsync("http://127.0.0.1:9222/json/new?"+Uri.EscapeDataString(PocketTtsUrl),new StringContent(""));if(!opened.IsSuccessStatusCode)throw new Exception("Could not open PocketWebTools Voice Cloning: "+opened.StatusCode);Write("Opened PocketWebTools Voice Cloning in debug Chrome.");}
 readonly string logPath=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"CAISpeechBridge","bridge.log");
 void Write(string s){
  if(IsDisposed)return;
  string line=DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ")+s+Environment.NewLine;
  try{Directory.CreateDirectory(Path.GetDirectoryName(logPath)!);File.AppendAllText(logPath,line,Encoding.UTF8);}catch{}
  try{if(IsHandleCreated)BeginInvoke(()=>{if(!IsDisposed)log.AppendText(line);});}catch{}
 }
 async Task HandleRequest(HttpListenerContext c){var r=c.Response;string origin=c.Request.Headers["Origin"]??"";if(origin=="http://127.0.0.1:8788"||origin=="https://nezoko45-dev.github.io"){r.Headers["Access-Control-Allow-Origin"]=origin;r.Headers["Vary"]="Origin";}r.Headers["Access-Control-Allow-Methods"]="GET, POST, OPTIONS";r.Headers["Access-Control-Allow-Headers"]="Content-Type";r.Headers["Access-Control-Allow-Private-Network"]="true";
 try{if(c.Request.HttpMethod=="OPTIONS"){r.StatusCode=204;return;}object data;string path=c.Request.Url?.AbsolutePath??"/";
 if(path=="/"||path=="/index.html"){r.ContentType="text/html; charset=utf-8";byte[] page=Encoding.UTF8.GetBytes(LocalPage);r.ContentLength64=page.Length;await r.OutputStream.WriteAsync(page);return;}
 if(path=="/status")data=new{ok=true,message="CAI-Bridge ready"}; 
 else if(path=="/listen/start"){autoListen=true;if(!audioTimer.Enabled){await EnsureDebugChrome();audioTimer.Tick+=async(_,__)=>await MonitorPocketTtsAudio();audioTimer.Start();}if(!minimizeTimer.Enabled){minimizeTimer.Tick+=(_,__)=>{if(!pocketTtsBusy&&!speechDetected)MinimizeChromeNoActivate();};minimizeTimer.Start();}data=new{ok=true,message="Listening with Chrome speech recognition"};} 
 else if(path=="/listen/stop"){autoListen=false;speechDetected=false;data=new{ok=true,message="Chrome speech recognition stopped"};}
 else if(path=="/listen/state")data=new{ok=true,listeningAllowed=autoListen&&!waitingForAudio&&!pocketTtsBusy,waitingForAudio=waitingForAudio};
 else if(path=="/dictation/partial"){using var sr=new StreamReader(c.Request.InputStream);var j=JsonDocument.Parse(await sr.ReadToEndAsync());string live=j.RootElement.GetProperty("text").GetString()??"";if(IsHandleCreated)BeginInvoke(new Action(()=>{if(!IsDisposed)transcript.Text=live;}));data=new{ok=true};}
 else if(path=="/transcript"){using var sr=new StreamReader(c.Request.InputStream);var j=JsonDocument.Parse(await sr.ReadToEndAsync());string text=j.RootElement.GetProperty("text").GetString()??"";await SendAndEnableVoice(text);Write("Transcript sent; voice enabled for CAI reply: "+text);data=new{ok=true,result="ENTER_SENT_VOICE_ON"};}
 else{r.StatusCode=404;data=new{ok=false,error="Not found"};}
 r.ContentType="application/json";byte[] b=Encoding.UTF8.GetBytes(JsonSerializer.Serialize(data));r.ContentLength64=b.Length;await r.OutputStream.WriteAsync(b);
 }catch(Exception e){r.StatusCode=500;byte[] b=Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new{ok=false,error=e.Message}));r.ContentLength64=b.Length;await r.OutputStream.WriteAsync(b);}finally{r.Close();}}
 async Task KeepVoskLoopAlive(){
  if(!autoListen||waitingForAudio||pocketTtsBusy||speechDetected||recoveryBusy)return;
  recoveryBusy=true;
  try{
   if(!offline.IsListening){
    Write("Vosk watchdog: microphone capture stopped; restarting the offline microphone.");
    await offline.StartAsync();
   }else if(!offline.IsRecognitionEnabled){
    Write("Vosk watchdog: recognition was left paused outside AI playback; resetting the recognizer for the next phrase.");
    offline.ResumeRecognition();
   }
  }catch(Exception e){Write("Vosk automatic recovery failed: "+e.Message);}
  finally{recoveryBusy=false;}
 }
 async Task SendAndEnableVoice(string text){if(string.IsNullOrWhiteSpace(text))return;Write("Speech detected and phrase finalized; sending it to PocketWebTools automatically. Recognition will resume after AI playback; no button press is needed.");waitingForAudio=true;waitingSince=DateTime.UtcNow;ttsSubmitted=true;ttsSubmittedAt=DateTime.MinValue;audioWasPlaying=false;lastAudioAt=DateTime.MinValue;Write("Sending recognized phrase to PocketWebTools TTS.");try{await GeneratePocketTtsSpeech(text);ttsSubmittedAt=DateTime.UtcNow;Write("Generate speech completed; microphone capture remains active during playback.");}catch(Exception ex){waitingForAudio=false;ttsSubmitted=false;Write("TTS generation failed; re-enabling recognition without restarting microphone: "+ex.Message);await ResumeMicrophone();throw;}}
 async Task ResumeMicrophone(){
  if(!autoListen)return;
  waitingForAudio=false;ttsSubmitted=false;audioWasPlaying=false;
  ttsSubmittedAt=DateTime.MinValue;lastAudioAt=DateTime.MinValue;
  pocketTtsBusy=false;
  Write("PocketWebTools playback complete — Chrome SpeechRecognition can resume listening automatically.");
 }
 async Task MonitorPocketTtsAudio(){
  if(audioMonitorBusy)return;audioMonitorBusy=true;
  try{
   if(!waitingForAudio)return;
   using var http=new HttpClient();using var tabs=JsonDocument.Parse(await http.GetStringAsync("http://127.0.0.1:9222/json/list"));
   string? wsUrl=null;
   foreach(var t in tabs.RootElement.EnumerateArray())if(t.TryGetProperty("type",out var ty)&&ty.GetString()=="page"&&t.TryGetProperty("url",out var u)&&u.GetString()?.StartsWith(PocketTtsUrl,StringComparison.OrdinalIgnoreCase)==true){wsUrl=t.GetProperty("webSocketDebuggerUrl").GetString();break;}
   if(wsUrl==null){if(ttsSubmittedAt!=DateTime.MinValue&&(DateTime.UtcNow-ttsSubmittedAt).TotalSeconds>30){Write("PocketWebTools tab unavailable; recovering microphone.");waitingForAudio=false;ttsSubmitted=false;await ResumeMicrophone();}return;}
   using var ws=new ClientWebSocket();using var cts=new CancellationTokenSource(TimeSpan.FromSeconds(5));await ws.ConnectAsync(new Uri(wsUrl),cts.Token);
   string expression="(()=>{const a=window.__pocketBridgeGeneratedAudio;if(!a)return JSON.stringify({state:'WAITING_FOR_GENERATED_AUDIO'});const started=!!window.__pocketBridgeAudioStarted;const ended=!!window.__pocketBridgeAudioEnded||a.ended||((Number.isFinite(a.duration)&&a.duration>0)&&a.currentTime>=a.duration-0.15);return JSON.stringify({state:ended?'ENDED':!a.paused?'PLAYING':started?'PAUSED_AFTER_PLAY':'READY',paused:a.paused,ended,started,time:a.currentTime||0,duration:Number.isFinite(a.duration)?a.duration:0});})()";
   string command=JsonSerializer.Serialize(new{id=1,method="Runtime.evaluate",@params=new{expression,returnByValue=true}});
   await ws.SendAsync(Encoding.UTF8.GetBytes(command),WebSocketMessageType.Text,true,cts.Token);
   using var response=await ReceiveCdpResponse(ws,1);
   string raw=response.RootElement.GetProperty("result").GetProperty("result").GetProperty("value").GetString()??"{\"state\":\"WAITING\"}";
   using var stateDoc=JsonDocument.Parse(raw);var root=stateDoc.RootElement;string state=root.GetProperty("state").GetString()??"WAITING";
   if(state=="PLAYING"){audioWasPlaying=true;lastAudioAt=DateTime.UtcNow;}
   else if(state=="ENDED"||(state=="PAUSED_AFTER_PLAY"&&audioWasPlaying&&(DateTime.UtcNow-lastAudioAt).TotalMilliseconds>1600)){audioWasPlaying=false;waitingForAudio=false;ttsSubmitted=false;Write("PocketWebTools playback ended — microphone resuming.");await ResumeMicrophone();}
   else if(ttsSubmitted&&ttsSubmittedAt!=DateTime.MinValue&&(DateTime.UtcNow-ttsSubmittedAt).TotalSeconds>18&&!audioWasPlaying){waitingForAudio=false;ttsSubmitted=false;Write("PocketWebTools audio did not start within 18 seconds; recovering microphone.");await ResumeMicrophone();}
  }catch(Exception e){Write("PocketWebTools audio monitor: "+e.Message);if(ttsSubmitted&&ttsSubmittedAt!=DateTime.MinValue&&(DateTime.UtcNow-ttsSubmittedAt).TotalSeconds>30){waitingForAudio=false;ttsSubmitted=false;await ResumeMicrophone();}}finally{audioMonitorBusy=false;}
 }
 async Task KeepCaiPageActiveCDP(string wsUrl){
  try{
   using var ws=new ClientWebSocket();
   using var cts=new CancellationTokenSource(TimeSpan.FromSeconds(5));
   await ws.ConnectAsync(new Uri(wsUrl),cts.Token);
   int id=1;
   string lifecycle=JsonSerializer.Serialize(new{id,method="Page.setWebLifecycleState",@params=new{state="active"}});
   await ws.SendAsync(Encoding.UTF8.GetBytes(lifecycle),WebSocketMessageType.Text,true,cts.Token);
   using(var ack=await ReceiveCdpResponse(ws,id)){}
   id++;
   string focus=JsonSerializer.Serialize(new{id,method="Emulation.setFocusEmulationEnabled",@params=new{enabled=true}});
   await ws.SendAsync(Encoding.UTF8.GetBytes(focus),WebSocketMessageType.Text,true,cts.Token);
   using(var ack=await ReceiveCdpResponse(ws,id)){}
   id++;
   string expression="(()=>{if(!window.__caiBridgeBackgroundPatch){window.__caiBridgeBackgroundPatch=true;try{Object.defineProperty(Document.prototype,'visibilityState',{configurable:true,get:()=> 'visible'});Object.defineProperty(Document.prototype,'hidden',{configurable:true,get:()=>false});Object.defineProperty(Document.prototype,'hasFocus',{configurable:true,value:()=>true});}catch(e){}window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'));}return 'PAGE_ACTIVE visibility='+document.visibilityState+' hidden='+document.hidden+' focus='+document.hasFocus()})()";
   string msg=JsonSerializer.Serialize(new{id,method="Runtime.evaluate",@params=new{expression,returnByValue=true}});
   await ws.SendAsync(Encoding.UTF8.GetBytes(msg),WebSocketMessageType.Text,true,cts.Token);
   using var result=await ReceiveCdpResponse(ws,id);
   string status=result.RootElement.GetProperty("result").GetProperty("result").GetProperty("value").GetString()??"PAGE_ACTIVE";
   if(!caiBackgroundStateLogged){Write("Character.AI background page kept active without bringing Chrome forward: "+status);caiBackgroundStateLogged=true;}
  }catch(Exception e){
   if(!caiBackgroundStateLogged){Write("Could not emulate active CAI background page: "+e.Message);caiBackgroundStateLogged=true;}
  }
 }
 async Task GeneratePocketTtsSpeech(string text){
  pocketTtsBusy=true;
  try{
  using var http=new HttpClient();using var tabs=JsonDocument.Parse(await http.GetStringAsync("http://127.0.0.1:9222/json/list"));
  string? wsUrl=null;
  foreach(var t in tabs.RootElement.EnumerateArray())if(t.TryGetProperty("type",out var ty)&&ty.GetString()=="page"&&t.TryGetProperty("url",out var u)&&u.GetString()?.StartsWith(PocketTtsUrl,StringComparison.OrdinalIgnoreCase)==true){wsUrl=t.GetProperty("webSocketDebuggerUrl").GetString();break;}
  if(wsUrl==null)throw new Exception("PocketWebTools Voice Cloning tab not found in debug Chrome.");
  IntPtr previousForeground=GetForegroundWindow(),chromeWindow=FindChrome();bool activated=false;
  try{
   if(chromeWindow!=IntPtr.Zero){ShowWindow(chromeWindow,SW_RESTORE);SetForegroundWindow(chromeWindow);activated=true;await Task.Delay(180);CenterChromeWindow(chromeWindow);}
   using var ws=new ClientWebSocket();using var cts=new CancellationTokenSource(TimeSpan.FromSeconds(130));await ws.ConnectAsync(new Uri(wsUrl),cts.Token);
   string bring=JsonSerializer.Serialize(new{id=1,method="Page.bringToFront",@params=new Dictionary<string,object>()});
   await ws.SendAsync(Encoding.UTF8.GetBytes(bring),WebSocketMessageType.Text,true,cts.Token);using(var ack=await ReceiveCdpResponse(ws,1)){}
   string encoded=JsonSerializer.Serialize(text);
   string expression="(async()=>{const visible=e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e);return r.width>0&&r.height>0&&c.display!=='none'&&c.visibility!=='hidden'&&!e.disabled};const field=[...document.querySelectorAll('textarea')].find(e=>visible(e)&&/type or paste the text you want spoken in the cloned voice/i.test(e.getAttribute('placeholder')||''));if(!field)return JSON.stringify({ok:false,error:'POCKET_TTS_TEXTAREA_NOT_FOUND'});const consent=[...document.querySelectorAll('input[type=checkbox]')].find(c=>{const l=c.closest('label')||document.querySelector('label[for=\\\"'+c.id+'\\\"]');return /own this voice|permission to clone/i.test((l?.innerText||l?.textContent||c.parentElement?.innerText||''))});if(!consent||!consent.checked)return JSON.stringify({ok:false,error:'VOICE_CLONING_CONSENT_REQUIRED'});field.focus();const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')?.set;if(setter)setter.call(field,"+encoded+");else field.value="+encoded+";field.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:"+encoded+"}));field.dispatchEvent(new Event('change',{bubbles:true}));const player=[...document.querySelectorAll('audio,video')].slice(-1)[0];const previousSrc=player?(player.currentSrc||player.src||''):'';const button=[...document.querySelectorAll('button,[role=button]')].find(b=>visible(b)&&/^generate speech$/i.test((b.innerText||b.textContent||'').trim()));if(!button)return JSON.stringify({ok:false,error:'POCKET_TTS_GENERATE_BUTTON_NOT_FOUND'});button.click();const deadline=Date.now()+120000;let generated=null;while(Date.now()<deadline){await new Promise(r=>setTimeout(r,400));const players=[...document.querySelectorAll('audio,video')];const candidate=players.slice(-1)[0];if(candidate){const src=candidate.currentSrc||candidate.src||'';if(src&&src!==previousSrc&&candidate.readyState>=2){generated=candidate;break;}}}if(!generated)return JSON.stringify({ok:false,error:'GENERATED_AUDIO_NOT_READY_TEXT_KEPT'});generated.scrollIntoView({block:'center'});window.__pocketBridgeAudioStarted=false;window.__pocketBridgeAudioEnded=false;generated.addEventListener('playing',()=>{window.__pocketBridgeAudioStarted=true;},{once:true});generated.addEventListener('ended',()=>{window.__pocketBridgeAudioEnded=true;},{once:true});window.__pocketBridgeGeneratedAudio=generated;try{await generated.play();}catch(playError){return JSON.stringify({ok:false,error:'GENERATED_AUDIO_PLAY_FAILED_TEXT_KEPT',detail:String(playError)});}if(generated.paused)return JSON.stringify({ok:false,error:'GENERATED_AUDIO_STILL_PAUSED_TEXT_KEPT'});const clearSetter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')?.set;if(clearSetter)clearSetter.call(field,'');else field.value='';field.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'deleteContent'}));field.dispatchEvent(new Event('change',{bubbles:true}));return JSON.stringify({ok:true,clicked:'Generate speech',audioReady:true,cleared:true})})()";
   string eval=JsonSerializer.Serialize(new{id=2,method="Runtime.evaluate",@params=new{expression,returnByValue=true,awaitPromise=true}});
   await ws.SendAsync(Encoding.UTF8.GetBytes(eval),WebSocketMessageType.Text,true,cts.Token);using var found=await ReceiveCdpResponse(ws,2);
   string raw=found.RootElement.GetProperty("result").GetProperty("result").GetProperty("value").GetString()??"{}";
   using var info=JsonDocument.Parse(raw);var root=info.RootElement;
   if(!root.GetProperty("ok").GetBoolean())throw new Exception(root.GetProperty("error").GetString()+" "+raw);
   Write("PocketWebTools generated result was explicitly played; text field cleared afterward.");
  }finally{if(activated){try{await Task.Delay(2000);if(chromeWindow!=IntPtr.Zero)ShowWindow(chromeWindow,SW_SHOWMINNOACTIVE);if(previousForeground!=IntPtr.Zero&&previousForeground!=chromeWindow&&IsWindow(previousForeground))SetForegroundWindow(previousForeground);Write("PocketWebTools foreground pulse finished; Chrome minimized and previous foreground window restored.");}catch(Exception e){Write("Could not restore previous foreground window after TTS generation: "+e.Message);}}pocketTtsBusy=false;}
  }finally{pocketTtsBusy=false;}
 }
 string TryClickCaiSpeechButton(){
  try{
   IntPtr hwnd=FindChrome();
   if(hwnd==IntPtr.Zero)return "UIA_CHROME_WINDOW_NOT_FOUND";
   var root=AutomationElement.FromHandle(hwnd);
   var buttons=root.FindAll(TreeScope.Descendants,new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button));
   var dump=new List<string>();
   var candidates=new List<(AutomationElement Element,double Y,string Description)>();
   for(int i=0;i<buttons.Count;i++){
    AutomationElement b=buttons[i];
    try{
     var c=b.Current;
     string name=c.Name??"", aid=c.AutomationId??"", cls=c.ClassName??"", help=c.HelpText??"";
     bool invoke=b.TryGetCurrentPattern(InvokePattern.Pattern,out object _);
     bool toggle=b.TryGetCurrentPattern(TogglePattern.Pattern,out object _);
     bool selected=b.TryGetCurrentPattern(SelectionItemPattern.Pattern,out object _);
     var r=c.BoundingRectangle;
     string item=$"#{i} Name='{name}' AutomationId='{aid}' Class='{cls}' Help='{help}' Enabled={c.IsEnabled} Offscreen={c.IsOffscreen} Rect=({r.X:0},{r.Y:0},{r.Width:0},{r.Height:0}) Invoke={invoke} Toggle={toggle} Select={selected}";
     if(dump.Count<100)dump.Add(item);
     // Only the per-message playback control is valid. Never match "Toggle Character Voice".
     if(c.IsEnabled&&invoke&&string.Equals(name,"Play voice",StringComparison.OrdinalIgnoreCase)&&r.Width>0&&r.Height>0)
      candidates.Add((b,r.Y,item));
    }catch(Exception ex){if(dump.Count<100)dump.Add($"#{i} PROPERTY_ERROR={ex.Message}");}
   }
   string report="UIA_BUTTON_DUMP count="+buttons.Count+" || "+string.Join(" || ",dump);
   if(candidates.Count>0){
    // Character.AI lays out newer replies lower in the chat. Pick the lowest visible Play voice button.
    var chosen=candidates.OrderByDescending(x=>x.Y).First();
    ((InvokePattern)chosen.Element.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
    return "UIA_CLICKED_LATEST_PLAY_VOICE "+chosen.Description+" candidates="+candidates.Count+" || "+report;
   }
   return "UIA_PLAY_VOICE_NOT_FOUND "+report;
  }catch(Exception e){return "UIA_ERROR "+e.Message;}
 }
 async Task PasteAndEnter(string text){
 using var http=new HttpClient();using var targets=JsonDocument.Parse(await http.GetStringAsync("http://127.0.0.1:9222/json/list"));
 string? targetId=null;foreach(var t in targets.RootElement.EnumerateArray()){if(t.TryGetProperty("type",out var ty)&&ty.GetString()=="page"&&t.TryGetProperty("url",out var u)&&u.GetString()?.Contains("character.ai",StringComparison.OrdinalIgnoreCase)==true){targetId=t.GetProperty("id").GetString();break;}}
 if(targetId==null)throw new Exception("No PocketWebTools TTS tab in debug Chrome. Launch the bridge Chrome first.");
 // Do not activate the Character.AI tab; CDP injection must not steal foreground focus.
 MinimizeChromeNoActivate();
 await SendTextAndEnterCDP(targetId,text);
}
 void ShowBridgeWindowForDictation(){
  if(!autoListen)return;
  if(WindowState==FormWindowState.Minimized)ShowWindow(Handle,SW_SHOWNOACTIVATE);
  Write("Vosk speech detected — showing live transcript in the bridge EXE; Chrome stays minimized until the phrase is final.");
 }
 void ShowChromeForPhrase(){
  IntPtr hwnd=FindChrome();
  if(hwnd==IntPtr.Zero){Write("FINAL TRANSCRIPT READY, BUT CHROME WINDOW NOT FOUND. Check that the dedicated debug Chrome is still open.");return;}
  bool restored=ShowWindow(hwnd,SW_RESTORE);
  CenterChromeWindow(hwnd);
  Write("Final transcript ready — Chrome restore requested (window="+hwnd+", restore="+restored+").");
 }
 void CenterChromeWindow(IntPtr hwnd){if(hwnd==IntPtr.Zero)return;var area=Screen.FromHandle(hwnd).WorkingArea;GetWindowRect(hwnd,out RECT r);int width=Math.Max(640,r.Right-r.Left),height=Math.Max(480,r.Bottom-r.Top);int x=area.Left+(area.Width-width)/2,y=area.Top+(area.Height-height)/2;SetWindowPos(hwnd,IntPtr.Zero,x,y,width,height,SWP_NOZORDER|SWP_NOACTIVATE);}
 [StructLayout(LayoutKind.Sequential)] struct RECT{public int Left,Top,Right,Bottom;}
 const uint SWP_NOZORDER=0x0004,SWP_NOACTIVATE=0x0010;
 [DllImport("user32.dll")]static extern bool GetWindowRect(IntPtr hwnd,out RECT rect);
 [DllImport("user32.dll")]static extern bool SetWindowPos(IntPtr hwnd,IntPtr insertAfter,int x,int y,int cx,int cy,uint flags);
 const int SW_SHOWMINNOACTIVE=7, SW_SHOWNOACTIVATE=4;
 void MinimizeChromeNoActivate(){IntPtr hwnd=FindChrome();if(hwnd!=IntPtr.Zero){ShowWindow(hwnd,SW_SHOWMINNOACTIVE);Write("Kept debug Chrome minimized without activation.");}}
 [DllImport("user32.dll")]static extern bool ShowWindow(IntPtr h,int nCmdShow);
 const int SW_RESTORE=9;
 [DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")]static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")]static extern bool IsWindow(IntPtr h);
 async Task SendTextAndEnterCDP(string targetId,string text){using var ws=new ClientWebSocket();using var http=new HttpClient();using var targets=JsonDocument.Parse(await http.GetStringAsync("http://127.0.0.1:9222/json/list"));string? url=null;foreach(var t in targets.RootElement.EnumerateArray())if(t.TryGetProperty("id",out var id)&&id.GetString()==targetId){url=t.GetProperty("webSocketDebuggerUrl").GetString();break;}if(url==null)throw new Exception("PocketWebTools debug websocket unavailable");using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(12));await ws.ConnectAsync(new Uri(url),timeout.Token);Write("CDP connected to Character.AI tab; injecting transcript.");string encoded=JsonSerializer.Serialize(text);string expr="(()=>{const sel='textarea,[contenteditable=true],[contenteditable=plaintext-only],[role=textbox],[data-lexical-editor=true],[data-slate-editor=true],.tiptap,input[type=text],input:not([type])';const es=[...document.querySelectorAll(sel)].filter(e=>e.getClientRects().length&&!e.disabled&&e.getAttribute('aria-hidden')!=='true');const score=e=>{const a=((e.getAttribute('placeholder')||'')+' '+(e.getAttribute('aria-label')||'')+' '+(e.getAttribute('data-placeholder')||'')+' '+(e.getAttribute('name')||'')).toLowerCase();let n=0;if(/message|chat|reply|type|say something/.test(a))n+=100;if(e.matches('[contenteditable=true],[contenteditable=plaintext-only],[role=textbox],textarea'))n+=20;if(e.matches('input'))n-=40;if(/search|filter|email|password/.test(a))n-=200;const r=e.getBoundingClientRect();return n+Math.min(r.width,1000)/1000+Math.min(r.height,300)/300};const e=es.sort((a,b)=>score(b)-score(a))[0];if(!e){const seen=[...document.querySelectorAll('textarea,input,[contenteditable],[role=textbox]')].filter(x=>x.getClientRects().length).map(x=>x.tagName+'#'+(x.id||'')+'.'+String(x.className||'').slice(0,70)+' placeholder='+(x.getAttribute('placeholder')||x.getAttribute('aria-label')||'')).slice(0,8).join(' | ');return 'COMPOSER_NOT_FOUND url='+location.href+' visible='+seen}e.focus();if(e.isContentEditable||e.getAttribute('role')==='textbox'||e.matches('[data-lexical-editor=true],[data-slate-editor=true],.tiptap')){e.textContent="+encoded+";}else{const p=Object.getPrototypeOf(e),d=Object.getOwnPropertyDescriptor(p,'value');if(d&&d.set)d.set.call(e,"+encoded+");else e.value="+encoded+";}e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:"+encoded+"}));e.dispatchEvent(new Event('change',{bubbles:true}));const form=e.closest('form');e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:13,which:13,bubbles:true}));e.dispatchEvent(new KeyboardEvent('keyup',{key:'Enter',code:'Enter',keyCode:13,which:13,bubbles:true}));return 'TEXT_INJECTED_ENTER_DISPATCHED '+e.tagName+' '+(e.getAttribute('placeholder')||e.getAttribute('aria-label')||e.getAttribute('role')||'editor')})()";var msg=JsonSerializer.Serialize(new{id=1,method="Runtime.evaluate",@params=new{expression=expr,returnByValue=true}});await ws.SendAsync(Encoding.UTF8.GetBytes(msg),WebSocketMessageType.Text,true,timeout.Token);using var result=await ReceiveCdpResponse(ws,1);string status=result.RootElement.GetProperty("result").GetProperty("result").GetProperty("value").GetString()??"NO_VALUE";Write(status);if(status.StartsWith("COMPOSER_NOT_FOUND"))throw new Exception(status);}
 void FocusCaiComposer(string targetId){using var ws=new ClientWebSocket();using var http=new HttpClient();using var targets=JsonDocument.Parse(http.GetStringAsync("http://127.0.0.1:9222/json/list").GetAwaiter().GetResult());string? url=null;foreach(var t in targets.RootElement.EnumerateArray())if(t.TryGetProperty("id",out var id)&&id.GetString()==targetId){url=t.GetProperty("webSocketDebuggerUrl").GetString();break;}if(url==null)throw new Exception("PocketWebTools debug websocket unavailable");ws.ConnectAsync(new Uri(url),CancellationToken.None).GetAwaiter().GetResult();string expr="(()=>{const es=[...document.querySelectorAll('textarea,[contenteditable=true]')].filter(e=>e.getClientRects().length&&!e.disabled);const e=es.sort((a,b)=>b.getBoundingClientRect().height-a.getBoundingClientRect().height)[0];if(!e)return 'COMPOSER_NOT_FOUND';e.focus();e.click();return 'COMPOSER_FOCUSED '+e.tagName})()";var msg=JsonSerializer.Serialize(new{id=1,method="Runtime.evaluate",@params=new{expression=expr,returnByValue=true}});ws.SendAsync(Encoding.UTF8.GetBytes(msg),WebSocketMessageType.Text,true,CancellationToken.None).GetAwaiter().GetResult();using var result=ReceiveCdpResponseSync(ws,1);string status=result.RootElement.GetProperty("result").GetProperty("result").GetProperty("value").GetString()??"NO_VALUE";if(status=="COMPOSER_NOT_FOUND")throw new Exception("CAI message composer not found; open a chat first.");Write(status);}
 static async Task<string> ToggleVoiceCDP(){using var http=new HttpClient();var targets=JsonDocument.Parse(await http.GetStringAsync("http://127.0.0.1:9222/json/list"));string? wsUrl=null;foreach(var t in targets.RootElement.EnumerateArray()){if(t.TryGetProperty("type",out var type)&&type.GetString()=="page"&&t.TryGetProperty("url",out var u)&&u.GetString()?.Contains("character.ai",StringComparison.OrdinalIgnoreCase)==true){wsUrl=t.GetProperty("webSocketDebuggerUrl").GetString();break;}}if(wsUrl==null)return "NO_CAI_CHROME_DEBUG_TARGET (launch Chrome with --remote-debugging-port=9222)";
 using var ws=new ClientWebSocket();await ws.ConnectAsync(new Uri(wsUrl),CancellationToken.None);string expr="(()=>{const d='M8 4v16M4 10v4m8-6v8m4-10v12m4-8v4',p=[...document.querySelectorAll('path')].find(x=>(x.getAttribute('d')||'').replace(/[\\s,]/g,'')===d.replace(/[\\s,]/g,''));if(!p)return 'SVG_PATH_NOT_FOUND';const b=p.closest('button,[role=button]');(b||p).click();return 'CLICKED waveform; button='+!!b})()";
 var msg=JsonSerializer.Serialize(new{ id=1,method="Runtime.evaluate", @params=new{expression=expr,returnByValue=true}});await ws.SendAsync(Encoding.UTF8.GetBytes(msg),WebSocketMessageType.Text,true,CancellationToken.None);using var parsed=await ReceiveCdpResponse(ws,1);return parsed.RootElement.GetProperty("result").GetProperty("result").GetProperty("value").GetString()??"CDP_NO_VALUE";}
 static async Task<JsonDocument> ReceiveCdpResponse(ClientWebSocket ws,int expectedId){while(true){using var ms=new MemoryStream();WebSocketReceiveResult rr;do{byte[] chunk=new byte[8192];rr=await ws.ReceiveAsync(new ArraySegment<byte>(chunk),CancellationToken.None);if(rr.MessageType==WebSocketMessageType.Close)throw new Exception("Chrome closed the debugging connection.");ms.Write(chunk,0,rr.Count);}while(!rr.EndOfMessage);var doc=JsonDocument.Parse(ms.ToArray());if(!doc.RootElement.TryGetProperty("id",out var responseId)||responseId.GetInt32()!=expectedId){doc.Dispose();continue;}if(doc.RootElement.TryGetProperty("error",out var error)){string detail=error.ToString();doc.Dispose();throw new Exception("Chrome DevTools command failed: "+detail);}return doc;}}
 static JsonDocument ReceiveCdpResponseSync(ClientWebSocket ws,int expectedId)=>ReceiveCdpResponse(ws,expectedId).GetAwaiter().GetResult();
 static string? FindChromePath(){string[] paths={Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"Google\\Chrome\\Application\\chrome.exe"),Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),"Google\\Chrome\\Application\\chrome.exe"),Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Google\\Chrome\\Application\\chrome.exe")};return paths.FirstOrDefault(File.Exists);}
 static IntPtr FindChrome(){IntPtr found=IntPtr.Zero;EnumWindows((h,_)=>{if(IsWindowVisible(h)){var s=new StringBuilder(512);GetWindowText(h,s,s.Capacity);if(s.ToString().Contains("PocketWebTools",StringComparison.OrdinalIgnoreCase)||s.ToString().Contains("Text to Speech",StringComparison.OrdinalIgnoreCase)){found=h;return false;}}return true;},IntPtr.Zero);return found;}
 [DllImport("user32.dll")]static extern bool EnumWindows(EnumProc cb,IntPtr p);delegate bool EnumProc(IntPtr h,IntPtr p);
 [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetWindowText(IntPtr h,StringBuilder s,int n);


}