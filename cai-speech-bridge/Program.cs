using System.Threading.Tasks;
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
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        Application.Run(new BridgeForm());
    }
}

sealed class BridgeForm : Form {
 const string LocalPage = """
<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>PocketWebTools Voice Loop</title><style>body{font:16px system-ui;background:#101522;color:#f5f7ff;max-width:700px;margin:30px auto;padding:18px}section{background:#192236;padding:16px;border-radius:12px;margin:12px 0}button{padding:12px;margin:5px;border:0;border-radius:8px;background:#3155a5;color:white;font:inherit;cursor:pointer}textarea,pre{width:100%;box-sizing:border-box;background:#111827;color:white;padding:12px;border-radius:8px;border:1px solid #38445c}textarea{min-height:80px}pre{white-space:pre-wrap}</style></head><body><h1>🎙 PocketWebTools Voice Loop</h1><section><b>Local EXE connection</b><pre id="status">Connected to this EXE page.</pre></section><section><h2>Dictation</h2><button id="start">🎙 Start listening</button><button id="stop">Stop</button><pre id="mic">Idle</pre><pre id="last">Last phrase: —</pre></section><section><h2>Manual</h2><textarea id="txt" placeholder="Type a message"></textarea><button id="send">Generate speech</button><button id="voice">Play CAI voice</button><pre id="log">Ready</pre></section><script>
const $=x=>document.querySelector(x);async function api(p,b){let r=await fetch(p,{method:b?'POST':'GET',headers:b?{'Content-Type':'application/json'}:{},body:b?JSON.stringify(b):undefined});let j=await r.json();if(!r.ok||j.ok===false)throw Error(j.error||'Bridge error');return j}
async function send(t){if(!t.trim())return;try{await api('/transcript',{text:t});$('#txt').value='';$('#log').textContent='Sent: '+t}catch(e){$('#log').textContent=e.message}}
$('#send').onclick=()=>send($('#txt').value);$('#txt').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();send($('#txt').value)}};
$('#voice').onclick=async()=>{try{$('#log').textContent=(await api('/voice/toggle',{})).result}catch(e){$('#log').textContent=e.message}};
$('#start').onclick=async()=>{try{$('#mic').textContent='Starting offline engine…';let j=await api('/listen/start',{});$('#mic').textContent=j.message||'Listening offline'}catch(e){$('#mic').textContent=e.message}};
$('#stop').onclick=async()=>{try{let j=await api('/listen/stop',{});$('#mic').textContent=j.message||'Stopped'}catch(e){$('#mic').textContent=e.message}};
</script></body></html>
""";

 const string ControlsUrl="http://127.0.0.1:8788/";
 const string PocketTtsUrl="https://stag.pocketweb.tools/text-to-speech";
 HttpListener listener=new(); CancellationTokenSource stop=new(); OfflineSpeech offline=new();
 bool audioWasPlaying=false,audioMonitorBusy=false,waitingForAudio=false,autoListen=false,ttsSubmitted=false; DateTime lastAudioAt=DateTime.MinValue, waitingSince=DateTime.MinValue,ttsSubmittedAt=DateTime.MinValue; System.Windows.Forms.Timer audioTimer=new(){Interval=650};
 TextBox log=new(){Multiline=true,Dock=DockStyle.Fill,ReadOnly=true,ScrollBars=ScrollBars.Vertical};
 public BridgeForm(){Text="PocketWebTools Speech Bridge";Width=520;Height=360;Controls.Add(log);offline.Status+=Write;offline.Phrase+=t=>{Write("Offline phrase: "+t);try{BeginInvoke(new Action(async()=>{try{await SendAndEnableVoice(t);}catch(Exception e){Write("TTS submit error: "+e.Message);}}));}catch(Exception e){Write("TTS submit error: "+e.Message);}};Shown+=async(_,_)=>{try{await EnsureDebugChrome();audioTimer.Tick+=async(_,__)=>await MonitorPocketTtsAudio();audioTimer.Start();listener.Prefixes.Add("http://127.0.0.1:8788/");listener.Start();Write("PocketWebTools bridge online at 127.0.0.1:8788 — local controls ready.");while(!stop.IsCancellationRequested){var c=await listener.GetContextAsync();_=Task.Run(()=>Handle(c));}}catch(Exception e){Write("STARTUP ERROR: "+e.Message);}};FormClosing+=(_,_)=>{stop.Cancel();listener.Close();offline.Dispose();audioTimer.Stop();audioTimer.Dispose();};}
 async Task EnsureDebugChrome(){using var http=new HttpClient();try{using var r=await http.GetAsync("http://127.0.0.1:9222/json/version");if(r.IsSuccessStatusCode){Write("Chrome debugging port 9222 already active.");MinimizeChromeNoActivate();await EnsureControlPage(http);await EnsurePocketTtsPage(http);return;}}catch{} string? chrome=FindChromePath();if(chrome==null)throw new Exception("Chrome executable not found.");string profile=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"CAISpeechBridge","ChromeDebugProfile");Directory.CreateDirectory(profile);var chromeProcess=Process.Start(new ProcessStartInfo(chrome){UseShellExecute=false,WindowStyle=ProcessWindowStyle.Minimized,Arguments="--remote-debugging-port=9222 --remote-allow-origins=* --user-data-dir=\""+profile+"\" --no-first-run --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --autoplay-policy=no-user-gesture-required --new-window https://stag.pocketweb.tools/text-to-speech http://127.0.0.1:8788/"});Write("Started dedicated Chrome debug process minimized; applying SW_SHOWMINNOACTIVE.");for(int i=0;i<40;i++){try{using var r=await http.GetAsync("http://127.0.0.1:9222/json/version");if(r.IsSuccessStatusCode){if(chromeProcess!=null){for(int w=0;w<20&&chromeProcess.MainWindowHandle==IntPtr.Zero;w++){await Task.Delay(100);chromeProcess.Refresh();}IntPtr chromeWindow=chromeProcess.MainWindowHandle;if(chromeWindow!=IntPtr.Zero){ShowWindow(chromeWindow,SW_SHOWMINNOACTIVE);Write("Chrome minimized without activation (SW_SHOWMINNOACTIVE).");}else Write("Chrome debug ready; main window handle not available yet.");}await EnsureControlPage(http);await EnsurePocketTtsPage(http);return;}}catch{}await Task.Delay(500);}throw new Exception("Chrome debug startup timed out.");}
 async Task EnsureControlPage(HttpClient http){using var tabs=JsonDocument.Parse(await http.GetStringAsync("http://127.0.0.1:9222/json/list"));foreach(var t in tabs.RootElement.EnumerateArray()){if(t.TryGetProperty("url",out var u)&&u.GetString()?.StartsWith(ControlsUrl,StringComparison.OrdinalIgnoreCase)==true){Write("Local controls already open in debug Chrome.");return;}}using var opened=await http.PutAsync("http://127.0.0.1:9222/json/new?"+Uri.EscapeDataString(ControlsUrl),new StringContent(""));if(!opened.IsSuccessStatusCode)throw new Exception("Could not open local controls: "+opened.StatusCode);Write("Opened local controls in SAME debug Chrome.");}
 async Task EnsurePocketTtsPage(HttpClient http){using var tabs=JsonDocument.Parse(await http.GetStringAsync("http://127.0.0.1:9222/json/list"));foreach(var t in tabs.RootElement.EnumerateArray()){if(t.TryGetProperty("url",out var u)&&u.GetString()?.StartsWith(PocketTtsUrl,StringComparison.OrdinalIgnoreCase)==true){Write("PocketWebTools TTS tab is ready.");return;}}using var opened=await http.PutAsync("http://127.0.0.1:9222/json/new?"+Uri.EscapeDataString(PocketTtsUrl),new StringContent(""));if(!opened.IsSuccessStatusCode)throw new Exception("Could not open PocketWebTools TTS: "+opened.StatusCode);Write("Opened PocketWebTools Text to Speech in debug Chrome.");}
 readonly string logPath=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"CAISpeechBridge","bridge.log");
 void Write(string s){
  if(IsDisposed)return;
  string line=DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ")+s+Environment.NewLine;
  try{Directory.CreateDirectory(Path.GetDirectoryName(logPath)!);File.AppendAllText(logPath,line,Encoding.UTF8);}catch{}
  try{if(IsHandleCreated)BeginInvoke(()=>{if(!IsDisposed)log.AppendText(line);});}catch{}
 }
 async Task Handle(HttpListenerContext c){var r=c.Response;string origin=c.Request.Headers["Origin"]??"";if(origin=="http://127.0.0.1:8788"||origin=="https://nezoko45-dev.github.io"){r.Headers["Access-Control-Allow-Origin"]=origin;r.Headers["Vary"]="Origin";}r.Headers["Access-Control-Allow-Methods"]="GET, POST, OPTIONS";r.Headers["Access-Control-Allow-Headers"]="Content-Type";r.Headers["Access-Control-Allow-Private-Network"]="true";
 try{if(c.Request.HttpMethod=="OPTIONS"){r.StatusCode=204;return;}object data;string path=c.Request.Url?.AbsolutePath??"/";
 if(path=="/"||path=="/index.html"){r.ContentType="text/html; charset=utf-8";byte[] page=Encoding.UTF8.GetBytes(LocalPage);r.ContentLength64=page.Length;await r.OutputStream.WriteAsync(page);return;}
 if(path=="/status")data=new{ok=true,message="CAI-Bridge ready"}; 
 else if(path=="/listen/start"){autoListen=true;await offline.StartAsync();data=new{ok=true,message="Listening offline — Vosk (continuous mode)"};} 
 else if(path=="/listen/stop"){autoListen=false;offline.Stop();data=new{ok=true,message="Offline dictation stopped"};}
 else if(path=="/voice/on"){string result=await SetVoice(true);data=new{ok=result.StartsWith("VOICE"),result};Write(result);}
 else if(path=="/voice/off"){string result=await SetVoice(false);data=new{ok=result.StartsWith("VOICE"),result};Write(result);}
 else if(path=="/voice/toggle"){string result=await SetVoice(!voiceEnabled);data=new{ok=result.StartsWith("VOICE"),result};Write(result);}
 else if(path=="/transcript"){using var sr=new StreamReader(c.Request.InputStream);var j=JsonDocument.Parse(await sr.ReadToEndAsync());string text=j.RootElement.GetProperty("text").GetString()??"";await SendAndEnableVoice(text);Write("Transcript sent; voice enabled for CAI reply: "+text);data=new{ok=true,result="ENTER_SENT_VOICE_ON"};}
 else{r.StatusCode=404;data=new{ok=false,error="Not found"};}
 r.ContentType="application/json";byte[] b=Encoding.UTF8.GetBytes(JsonSerializer.Serialize(data));r.ContentLength64=b.Length;await r.OutputStream.WriteAsync(b);
 }catch(Exception e){r.StatusCode=500;byte[] b=Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new{ok=false,error=e.Message}));r.ContentLength64=b.Length;await r.OutputStream.WriteAsync(b);}finally{r.Close();}}
 async Task SendAndEnableVoice(string text){if(string.IsNullOrWhiteSpace(text))return;Write("Phrase handler entered; stopping microphone.");offline.Stop();waitingForAudio=true;waitingSince=DateTime.UtcNow;ttsSubmitted=false;audioWasPlaying=false;Write("Sending recognized phrase to PocketWebTools TTS.");await GeneratePocketTtsSpeech(text);ttsSubmitted=true;ttsSubmittedAt=DateTime.UtcNow;Write("Generate speech clicked and text field cleared; waiting for generated audio.");}
 async Task ResumeMicrophone(){try{if(autoListen&&!offline.IsListening){await offline.StartAsync();Write("Continuous dictation resumed — ready for the next sentence.");}}catch(Exception e){Write("Could not resume microphone: "+e.Message);}}
 async Task MonitorCaiAudio(){if(audioMonitorBusy)return;audioMonitorBusy=true;try{using var http=new HttpClient();using var tabs=JsonDocument.Parse(await http.GetStringAsync("http://127.0.0.1:9222/json/list"));string? wsUrl=null;foreach(var t in tabs.RootElement.EnumerateArray()){if(t.TryGetProperty("type",out var ty)&&ty.GetString()=="page"&&t.TryGetProperty("url",out var u)&&u.GetString()?.Contains("character.ai",StringComparison.OrdinalIgnoreCase)==true){wsUrl=t.GetProperty("webSocketDebuggerUrl").GetString();break;}}if(wsUrl==null)return;
 await KeepCaiPageActiveCDP(wsUrl);
 if(waitingForAudio&&!speechButtonClicked&&(DateTime.UtcNow-waitingSince).TotalMilliseconds>1800&&(DateTime.UtcNow-lastSpeechScan).TotalMilliseconds>1200){lastSpeechScan=DateTime.UtcNow;string ui=await TryClickCaiSpeechButtonCDP(wsUrl);if(ui.StartsWith("CDP_CLICKED")){speechButtonClicked=true;speechButtonClickedAt=DateTime.UtcNow;Write("Character.AI speech play pressed with Windows UI Automation: "+ui);}else if(!speechButtonLogged){speechButtonLogged=true;Write("Speech button not found yet; UI Automation reports: "+ui);}}
 using var ws=new ClientWebSocket();await ws.ConnectAsync(new Uri(wsUrl),CancellationToken.None);string expr="(()=>[...document.querySelectorAll('audio,video')].some(a=>!a.paused&&!a.ended&&a.currentTime>0)?'PLAYING':'IDLE')()";var msg=JsonSerializer.Serialize(new{id=1,method="Runtime.evaluate",@params=new{expression=expr,returnByValue=true}});await ws.SendAsync(Encoding.UTF8.GetBytes(msg),WebSocketMessageType.Text,true,CancellationToken.None);using var p=await ReceiveCdpResponse(ws,1);string state=p.RootElement.GetProperty("result").GetProperty("result").GetProperty("value").GetString()??"IDLE";
 if(state=="PLAYING"){audioWasPlaying=true;waitingForAudio=true;lastAudioAt=DateTime.UtcNow;}
 else if(audioWasPlaying&&(DateTime.UtcNow-lastAudioAt).TotalMilliseconds>1800){audioWasPlaying=false;waitingForAudio=false;Write("AI audio finished — microphone will resume for the next sentence.");await ResumeMicrophone();}
 else if(waitingForAudio&&!audioWasPlaying&&speechButtonClicked&&speechButtonClickedAt!=DateTime.MinValue&&(DateTime.UtcNow-speechButtonClickedAt).TotalSeconds>12){waitingForAudio=false;Write("Speech button was pressed but Chrome exposed no active audio element; safety timeout returning to continuous listening.");await ResumeMicrophone();}
 else if(waitingForAudio&&!audioWasPlaying&&!speechButtonClicked&&(DateTime.UtcNow-waitingSince).TotalSeconds>45){waitingForAudio=false;Write("Character.AI speech button did not become available within 45 seconds; returning to continuous listening so the mic cannot remain stuck.");await ResumeMicrophone();}
 }catch(Exception e){Write("Audio monitor: "+e.Message);}finally{audioMonitorBusy=false;}}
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
 async Task<string> TryClickCaiSpeechButtonCDP(string wsUrl){
  IntPtr previousForeground=GetForegroundWindow();
  IntPtr chromeWindow=FindChrome();
  bool temporarilyActivated=false;
  try{
   using var clickWs=new ClientWebSocket();
   using var cts=new CancellationTokenSource(TimeSpan.FromSeconds(8));
   if(chromeWindow!=IntPtr.Zero){
    ShowWindow(chromeWindow,SW_RESTORE);
    SetForegroundWindow(chromeWindow);
    temporarilyActivated=true;
    await Task.Delay(180);
   }
   await clickWs.ConnectAsync(new Uri(wsUrl),cts.Token);
   // Select the CAI tab, briefly activate Chrome so the browser grants foreground audio activation,
   // then send a real mouse click to the bottom-most Play voice control.
   string bring=JsonSerializer.Serialize(new{id=1,method="Page.bringToFront",@params=new{}});
   await clickWs.SendAsync(Encoding.UTF8.GetBytes(bring),WebSocketMessageType.Text,true,cts.Token);
   using(var bringAck=await ReceiveCdpResponse(clickWs,1)){}
   string expression="(()=>{"+
    "const label=e=>(e.getAttribute('aria-label')||e.getAttribute('title')||e.innerText||e.textContent||'').trim().replace(/\\s+/g,' ');"+
    "const candidates=[...document.querySelectorAll('button,[role=button]')].filter(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return /^play voice$/i.test(label(e))&&!e.disabled&&e.getAttribute('aria-disabled')!=='true'&&e.getAttribute('aria-hidden')!=='true'&&s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0&&r.right>0&&r.left<innerWidth&&r.bottom>0&&r.top<innerHeight;});"+
    "if(!candidates.length)return JSON.stringify({ok:false,reason:'NO_VISIBLE_PLAY_VOICE',viewport:innerWidth+'x'+innerHeight});"+
    "const ranked=candidates.map((e,index)=>({e,index,r:e.getBoundingClientRect()})).sort((a,b)=>b.r.bottom-a.r.bottom||b.r.y-a.r.y||b.index-a.index);"+
    "const x=Math.round(ranked[0].r.left+ranked[0].r.width/2),y=Math.round(ranked[0].r.top+ranked[0].r.height/2);"+
    "return JSON.stringify({ok:true,x,y,count:candidates.length,index:ranked[0].index,label:label(ranked[0].e),top:Math.round(ranked[0].r.top),bottom:Math.round(ranked[0].r.bottom)});"+
   "})()";
   string msg=JsonSerializer.Serialize(new{id=2,method="Runtime.evaluate",@params=new{expression,returnByValue=true}});
   await clickWs.SendAsync(Encoding.UTF8.GetBytes(msg),WebSocketMessageType.Text,true,cts.Token);
   using var result=await ReceiveCdpResponse(clickWs,2);
   string raw=result.RootElement.GetProperty("result").GetProperty("result").GetProperty("value").GetString()??"";
   using var info=JsonDocument.Parse(raw);
   var root=info.RootElement;
   if(!root.GetProperty("ok").GetBoolean())return "CDP_MULTIBEAM_"+root.GetProperty("reason").GetString()+" viewport="+root.GetProperty("viewport").GetString();
   int x=root.GetProperty("x").GetInt32(),y=root.GetProperty("y").GetInt32();
   string detail="bottommost candidates="+root.GetProperty("count").GetInt32()+" index="+root.GetProperty("index").GetInt32()+" rectY="+root.GetProperty("top").GetInt32()+".."+root.GetProperty("bottom").GetInt32();
   int id=3;
   foreach(var phase in new[]{"mouseMoved","mousePressed","mouseReleased"}){
    object parameters=phase=="mousePressed"||phase=="mouseReleased"
      ?new{x,y,button="left",clickCount=1}
      :new{x,y};
    string command=JsonSerializer.Serialize(new{id,method="Input.dispatchMouseEvent",@params=new{type=phase,x,y,button=phase=="mouseMoved"?"none":"left",clickCount=1}});
    await clickWs.SendAsync(Encoding.UTF8.GetBytes(command),WebSocketMessageType.Text,true,cts.Token);
    using var ack=await ReceiveCdpResponse(clickWs,id);
    id++;
   }
   // Keep Chrome in the foreground for one full second so Character.AI can start voice playback.
   await Task.Delay(1000);
   return "CDP_CLICKED FOREGROUND_PULSE_BOTTOMMOST "+detail+" click="+x+","+y;
  }catch(Exception e){return "CDP_MULTIBEAM_ERROR "+e.Message;}
  finally{
   if(temporarilyActivated){
    try{
     if(chromeWindow!=IntPtr.Zero)ShowWindow(chromeWindow,SW_SHOWMINNOACTIVE);
     if(previousForeground!=IntPtr.Zero&&previousForeground!=chromeWindow&&IsWindow(previousForeground))SetForegroundWindow(previousForeground);
     Write("Chrome foreground voice pulse finished; minimized Chrome and restored previous foreground window for VRChat mouse capture.");
    }catch(Exception e){Write("Could not restore previous foreground window after voice pulse: "+e.Message);}
   }
  }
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
 const int SW_SHOWMINNOACTIVE=7;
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
 static IntPtr FindChrome(){IntPtr found=IntPtr.Zero;EnumWindows((h,_)=>{if(IsWindowVisible(h)){var s=new StringBuilder(512);GetWindowText(h,s,s.Capacity);if(s.ToString().Contains("Character.AI",StringComparison.OrdinalIgnoreCase)||s.ToString().Contains("c.ai",StringComparison.OrdinalIgnoreCase)){found=h;return false;}}return true;},IntPtr.Zero);return found;}
 [DllImport("user32.dll")]static extern bool EnumWindows(EnumProc cb,IntPtr p);delegate bool EnumProc(IntPtr h,IntPtr p);
 [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetWindowText(IntPtr h,StringBuilder s,int n);


}