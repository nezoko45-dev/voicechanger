using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Windows.Forms;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        Application.Run(new ControllerForm());
    }
}

internal sealed class ControllerForm : Form
{
    private const int Port = 8788;
    private const int CdpPort = 9223;
    private const int IdleIntervalMs = 5000;
    private readonly HttpListener _server = new();
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(5) };
    private readonly TextBox _log = new() { Multiline = true, ReadOnly = true, Dock = DockStyle.Fill, ScrollBars = ScrollBars.Vertical };
    private readonly SemaphoreSlim _messageLock = new(1, 1);
    private readonly SemaphoreSlim _chromeLaunchLock = new(1, 1);
    private readonly CancellationTokenSource _shutdown = new();
    private readonly string _profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CAI-Message-Controller", "ChromeProfile");
    private bool _busy;
    private volatile bool _replyMonitoring;
    private bool _autoVoice = true;
    private DateTime _lastActivity = DateTime.UtcNow;
    private bool _voiceParity;
    private bool _voiceInitialized;

    public ControllerForm()
    {
        Text = "Character.AI Message Controller";
        Width = 650; Height = 390;
        Controls.Add(_log);
        Shown += async (_, _) =>
        {
            try
            {
                _server.Prefixes.Add($"http://127.0.0.1:{Port}/");
                _server.Start();
                Log($"Local bridge ready at http://127.0.0.1:{Port}");
                Log("Starting Chrome automation service.");
                _ = Task.Run(ServerLoop);
                Log("Automatic idle voice cycling enabled (5-second interval; paused during generation).");
                _ = Task.Run(VoiceLoop);
                await EnsureChromeAsync();
            }
            catch (Exception ex) { Log("Startup: " + ex.Message); }
        };
        FormClosing += (_, _) =>
        {
            _shutdown.Cancel();
            try { _server.Close(); } catch { }
            _http.Dispose();
        };
    }

    private void Log(string message)
    {
        string line = DateTime.Now.ToString("HH:mm:ss") + "  " + message + Environment.NewLine;
        try
        {
            if (IsHandleCreated && !IsDisposed)
                BeginInvoke(new Action(() => { if (!IsDisposed) _log.AppendText(line); }));
        }
        catch { }
    }

    private async Task ServerLoop()
    {
        while (!_shutdown.IsCancellationRequested && _server.IsListening)
        {
            HttpListenerContext context;
            try { context = await _server.GetContextAsync(); }
            catch { break; }
            _ = Task.Run(() => HandleAsync(context));
        }
    }

    private async Task HandleAsync(HttpListenerContext context)
    {
        var req = context.Request;
        var res = context.Response;
        string origin = req.Headers["Origin"] ?? "";
        bool allowed = origin == "https://nezoko45-dev.github.io" ||
                       origin == "http://localhost:8000" ||
                       origin == "http://127.0.0.1:8000";
        if (allowed)
        {
            res.Headers["Access-Control-Allow-Origin"] = origin;
            res.Headers["Vary"] = "Origin";
        }
        res.Headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
        res.Headers["Access-Control-Allow-Headers"] = "Content-Type";
        res.Headers["Access-Control-Allow-Private-Network"] = "true";
        res.Headers["Cache-Control"] = "no-store";
        try
        {
            if (req.HttpMethod == "OPTIONS") { res.StatusCode = 204; return; }
            object result;
            string path = req.Url?.AbsolutePath ?? "/";
            if (path == "/status")
                result = new { ok = true, message = "CAI Bridge is running.", busy = _busy, autoVoice = _autoVoice };
            else if (path == "/open")
            {
                await EnsureChromeAsync();
                result = new { ok = true, message = "Character.AI is open in the controller Chrome profile." };
            }
            else if (path == "/message" || path == "/transcript")
            {
                using var doc = await JsonDocument.ParseAsync(req.InputStream);
                string text = doc.RootElement.TryGetProperty("text", out var value) ? value.GetString() ?? "" : "";
                if (string.IsNullOrWhiteSpace(text)) throw new InvalidOperationException("Message is empty.");
                if (text.Length > 12000) throw new InvalidOperationException("Message is too long (12,000 character limit).");
                await _messageLock.WaitAsync();
                try
                {
                    _busy = true;
                    _lastActivity = DateTime.UtcNow;
                    await EnsureVoiceOnAsync();
                    _voiceParity = true;
                    _voiceInitialized = true;
                    string baseline = await SendMessageAsync(text);
                    _replyMonitoring = true;
                    _ = Task.Run(() => MonitorReplyAsync(baseline));
                    _lastActivity = DateTime.UtcNow;
                    Log("Pasted and submitted message (" + text.Length + " characters). Reply monitoring continues in background.");
                    result = new { ok = true, message = "Message pasted and sent. Reply monitoring continues in the background; the main Voice toggle will be clicked when the reply finishes." };
                }
                finally { _busy = false; _lastActivity = DateTime.UtcNow; _messageLock.Release(); }
            }
            else if (path == "/voice/toggle")
            {
                _busy = true;
                try { string label = await ToggleVoiceAsync(); _lastActivity = DateTime.UtcNow; result = new { ok = true, message = "Clicked Character.AI voice control: " + label }; }
                finally { _busy = false; _lastActivity = DateTime.UtcNow; }
            }
            else if (path == "/voice/auto")
            {
                using var doc = await JsonDocument.ParseAsync(req.InputStream);
                _autoVoice = doc.RootElement.TryGetProperty("enabled", out var value) && value.GetBoolean();
                _lastActivity = DateTime.UtcNow;
                Log("Automatic voice cycling " + (_autoVoice ? "enabled." : "disabled."));
                result = new { ok = true, message = "Automatic voice cycling " + (_autoVoice ? "enabled." : "disabled.") };
            }
            else
            {
                res.StatusCode = 404;
                result = new { ok = false, error = "Unknown endpoint: " + path };
            }
            res.ContentType = "application/json; charset=utf-8";
            byte[] bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(result));
            res.ContentLength64 = bytes.Length;
            await res.OutputStream.WriteAsync(bytes);
        }
        catch (Exception ex)
        {
            res.StatusCode = 500;
            byte[] bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { ok = false, error = ex.Message }));
            res.ContentType = "application/json; charset=utf-8";
            res.ContentLength64 = bytes.Length;
            try { await res.OutputStream.WriteAsync(bytes); } catch { }
            Log("Request error: " + ex.Message);
        }
        finally { try { res.Close(); } catch { } }
    }

    private async Task VoiceLoop()
    {
        while (!_shutdown.IsCancellationRequested)
        {
            try
            {
                await Task.Delay(250, _shutdown.Token);
                if (!_autoVoice || _busy || _replyMonitoring || (DateTime.UtcNow - _lastActivity).TotalMilliseconds < IdleIntervalMs)
                    continue;
                if (!await _messageLock.WaitAsync(0)) continue;
                try
                {
                    if (!_autoVoice || _busy || _replyMonitoring || (DateTime.UtcNow - _lastActivity).TotalMilliseconds < IdleIntervalMs) continue;
                    if (!await IsCharacterIdleAsync()) continue;
                    _busy = true;
                    if (!_voiceInitialized)
                    {
                        await EnsureVoiceOnAsync();
                        _voiceParity = true;
                        _voiceInitialized = true;
                        _lastActivity = DateTime.UtcNow;
                        Log("Idle voice cycle initialized: Voice ON. Next idle toggle in 5 seconds.");
                        continue;
                    }
                    string label = await ToggleVoiceAsync();
                    _voiceParity = !_voiceParity;
                    _lastActivity = DateTime.UtcNow;
                    Log("Idle voice cycle toggled " + (_voiceParity ? "ON" : "OFF") + " (" + label + ").");
                }
                catch (Exception ex) { _lastActivity = DateTime.UtcNow; Log("Idle voice toggle: " + ex.Message); }
                finally { _busy = false; _messageLock.Release(); }
            }
            catch (OperationCanceledException) { break; }
        }
    }

    private async Task<string> SendMessageAsync(string message)
    {
        await EnsureChromeAsync();
        // Do not gate message submission on Character.AI's unreliable Voice state metadata.
        // The main Voice toggle is user-controlled and is deliberately left untouched.
        bool enterAttempted = false;
        string? preSendTranscript = null;
        return await WithCdpAsync<string>(async (ws, token) =>
        {
            if (enterAttempted)
            {
                string recoveredTranscript = await EvaluateAsync(ws, "(() => document.querySelector('main')?.innerText || document.body.innerText || '')()", token);
                if (preSendTranscript != null && recoveredTranscript != preSendTranscript && recoveredTranscript.Contains(message, StringComparison.Ordinal))
                {
                    Log("Chrome reconnected; confirmed the message was already sent, so it was not submitted twice.");
                    return recoveredTranscript;
                }
                throw new InvalidOperationException("Chrome reconnected after message submission, but the transcript could not confirm whether it was sent. The message was NOT submitted again to avoid duplicates. Check the chat before retrying.");
            }
            preSendTranscript = await EvaluateAsync(ws, "(() => document.querySelector('main')?.innerText || document.body.innerText || '')()", token);
            string expression = """
                (() => {
                  const exact=document.querySelector('#chat-input-textarea');
                  const visible=e=>{if(!e||e.disabled)return false;const r=e.getBoundingClientRect();return r.width>0&&r.height>0;};
                  const wanted = [...document.querySelectorAll('textarea,[contenteditable="true"],[role="textbox"]')]
                    .filter(e => { const r=e.getBoundingClientRect(); return r.width>0 && r.height>0 && !e.disabled; })
                    .map(e => ({e, hint: ((e.getAttribute('placeholder')||'')+' '+(e.getAttribute('aria-label')||'')+' '+(e.getAttribute('data-placeholder')||'')).toLowerCase()}))
                    .sort((a,b) => ((/message|chat|say something/.test(b.hint)?10:0) - (/message|chat|say something/.test(a.hint)?10:0)) || (b.e.getBoundingClientRect().width-a.e.getBoundingClientRect().width));
                  const e=visible(exact)?exact:(wanted.length?wanted[0].e:null);
                  if (!e) return 'NO_INPUT';
                  e.focus();
                  const text=__TEXT__;
                  if (e.isContentEditable || e.getAttribute('contenteditable')==='true') {
                    e.innerText=text;
                  } else {
                    const proto=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
                    const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;
                    if(setter) setter.call(e,text); else e.value=text;
                  }
                  e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:text}));
                  e.dispatchEvent(new Event('change',{bubbles:true}));
                  return 'READY';
                })()
                """.Replace("__TEXT__", JsonSerializer.Serialize(message));
            string status = await EvaluateAsync(ws, expression, token);
            if (status != "READY") throw new InvalidOperationException("Could not find the Character.AI message box. Open a chat first.");
            enterAttempted = true;
            await SendCdpAsync(ws, "Input.dispatchKeyEvent", new { type = "keyDown", key = "Enter", code = "Enter", windowsVirtualKeyCode = 13 }, token);
            await SendCdpAsync(ws, "Input.dispatchKeyEvent", new { type = "keyUp", key = "Enter", code = "Enter", windowsVirtualKeyCode = 13 }, token);
            await Task.Delay(500, token);
            string baseline = await EvaluateAsync(ws, "(() => document.querySelector('main')?.innerText || document.body.innerText || '')()", token);
            return baseline;
        }, retryOnDisconnect: true);
    }

    private async Task MonitorReplyAsync(string baseline)
    {
        try
        {
            await Task.Delay(700, _shutdown.Token);
            await WithCdpAsync<bool>((ws, token) => WaitForReplyAndToggleVoiceAsync(ws, baseline, token));
        }
        catch (OperationCanceledException) { }
        catch (Exception ex) { Log("Background reply monitor: " + ex.Message); }
        finally
        {
            _replyMonitoring = false;
            _lastActivity = DateTime.UtcNow;
        }
    }

    private async Task<bool> WaitForReplyAndToggleVoiceAsync(ClientWebSocket ws, string baseline, CancellationToken token)
    {
        // Character.AI layouts do not consistently expose a "Stop generating" button.
        // Instead, wait for the chat transcript to change after the user's message,
        // then wait until the transcript has remained stable before toggling Voice.
        DateTime started = DateTime.UtcNow;
        DateTime lastChange = DateTime.MinValue;
        string previous = baseline;
        bool sawReplyActivity = false;
        // Voice is verified/enabled once immediately before submitting the user's message.
        // Character.AI can temporarily change or hide the Voice control while generating,
        // so repeatedly re-detecting it here creates false UNKNOWN errors every few seconds.
        // Do not inspect or click the control during generation; leave it untouched.
        while ((DateTime.UtcNow - started).TotalSeconds < 100)
        {
            token.ThrowIfCancellationRequested();
            string current = await EvaluateAsync(ws, "(() => document.querySelector('main')?.innerText || document.body.innerText || '')()", token);
            if (!string.Equals(current, previous, StringComparison.Ordinal))
            {
                previous = current;
                lastChange = DateTime.UtcNow;
                sawReplyActivity = true;
            }
            if (sawReplyActivity && (DateTime.UtcNow - lastChange).TotalSeconds >= 3.0)
            {
                await Task.Delay(500, token);
                string confirmed = await EvaluateAsync(ws, "(() => document.querySelector('main')?.innerText || document.body.innerText || '')()", token);
                if (string.Equals(confirmed, previous, StringComparison.Ordinal))
                {
                    const string toggleExpression = """
                    (() => {
                      const candidates=[...document.querySelectorAll('button,[role="button"]')]
                        .filter(b=>{
                          const r=b.getBoundingClientRect();
                          if(!r.width||!r.height||b.disabled) return false;
                          const label=[b.getAttribute('aria-label'),b.getAttribute('title'),b.getAttribute('aria-description'),b.getAttribute('data-testid'),b.getAttribute('data-state'),b.querySelector('svg')?.getAttribute('aria-label'),b.querySelector('svg title')?.textContent,b.innerText,b.textContent].filter(Boolean).join(' ').trim();
                          if(/play.?voice|listen|replay|audio playback/i.test(label)) return false;
                          return /voice/i.test(label);
                        })
                        .sort((a,b)=>{
                          const label=x=>[x.getAttribute('aria-label'),x.getAttribute('title'),x.getAttribute('aria-description'),x.getAttribute('data-testid'),x.getAttribute('data-state'),x.querySelector('svg')?.getAttribute('aria-label'),x.querySelector('svg title')?.textContent,x.innerText,x.textContent].filter(Boolean).join(' ').trim();
                          const score=x=>/toggle voice|voice mode|voice chat/i.test(label(x))?0:1;
                          return score(a)-score(b);
                        });
                      if(!candidates.length) return 'NO_VOICE_TOGGLE';
                      const b=candidates[0];
                      const label=[b.getAttribute('aria-label'),b.getAttribute('title'),b.getAttribute('aria-description'),b.getAttribute('data-testid'),b.getAttribute('data-state'),b.querySelector('svg')?.getAttribute('aria-label'),b.querySelector('svg title')?.textContent,b.innerText,b.textContent].filter(Boolean).join(' ').trim();
                      b.click();
                      return label || 'Main Voice SVG toggle';
                    })()
                    """;
                // The Voice control was confirmed ON before submission. Do not re-detect it
                // after generation: Character.AI may leave transient/ambiguous UI attributes.
                Log("Reply finished; left the main Voice control untouched.");
                return true;
                }
            }
            await Task.Delay(500, token);
        }
        Log("Timed out waiting for Character.AI chat activity to finish; Voice toggle was not clicked.");
        return false;
    }

    private async Task<bool> IsCharacterIdleAsync()
    {
        if (await GetCaiTargetAsync() == null) return false;
        return await WithCdpAsync<bool>(async (ws, token) =>
        {
            const string expression = """
                (() => {
                  const main=document.querySelector('main');
                  if(!main) return 'BUSY';
                  if(!window.__caiActivityObserver) {
                    window.__caiLastChatMutation=Date.now();
                    window.__caiActivityObserver=new MutationObserver(()=>{window.__caiLastChatMutation=Date.now();});
                    window.__caiActivityObserver.observe(main,{subtree:true,childList:true,characterData:true,attributes:true});
                  }
                  return Date.now()-(window.__caiLastChatMutation||0)>2500?'IDLE':'BUSY';
                })()
                """;
            return await EvaluateAsync(ws, expression, token) == "IDLE";
        }, retryOnDisconnect: true);
    }

    private async Task<string> ToggleVoiceAsync()
    {
        await EnsureChromeAsync();
        return await WithCdpAsync<string>(async (ws, token) =>
        {
            const string expression = """
                (() => {
                  const visible=b=>{const r=b.getBoundingClientRect();return r.width>0&&r.height>0&&!b.disabled;};
                  const exact=document.querySelector('button[aria-label="Toggle Character Voice"]');
                  const pathOf=b=>b?.querySelector('svg path')?.getAttribute('d')?.replace(/\s+/g,' ').trim()||'';
                  const isOn=p=>/^M8\s+4v16(?:\s|$)/.test(p);
                  const isOff=p=>/L2\.991\s+18\.018/.test(p);
                  let target=null;
                  if(exact&&visible(exact)&&(isOn(pathOf(exact))||isOff(pathOf(exact)))) target=exact;
                  if(!target){
                    const matches=[...document.querySelectorAll('button,[role="button"]')]
                      .filter(b=>visible(b)&&!(/play.?voice|listen|replay|audio playback/i.test([b.getAttribute('aria-label'),b.title,b.innerText].filter(Boolean).join(' '))))
                      .filter(b=>isOn(pathOf(b))||isOff(pathOf(b)));
                    if(matches.length===1) target=matches[0];
                    else if(matches.length>1) return 'AMBIGUOUS_VOICE_CONTROLS:'+matches.length;
                  }
                  if(!target) return 'NO_EXACT_VOICE_TOGGLE';
                  const before=pathOf(target);
                  const beforeState=isOn(before)?'ON':(isOff(before)?'OFF':'UNKNOWN');
                  if(beforeState==='UNKNOWN') return 'UNKNOWN_ICON_STATE';
                  target.click();
                  return 'CLICKED_'+beforeState;
                })()
                """;
            string label = await EvaluateAsync(ws, expression, token);
            if (label.StartsWith("CLICKED_", StringComparison.Ordinal))
            {
                string beforeState = label.Substring("CLICKED_".Length);
                await Task.Delay(300, token);
                string afterState = await EvaluateAsync(ws, """
                    (() => {
                      const b=document.querySelector('button[aria-label="Toggle Character Voice"]');
                      const p=b?.querySelector('svg path')?.getAttribute('d')?.replace(/\s+/g,' ').trim()||'';
                      if(/^M8\s+4v16(?:\s|$)/.test(p)) return 'ON';
                      if(/L2\.991\s+18\.018/.test(p)) return 'OFF';
                      return 'UNKNOWN';
                    })()
                    """, token);
                string expected = beforeState == "ON" ? "OFF" : "ON";
                if (afterState != expected)
                    throw new InvalidOperationException("Clicked the main Voice toggle, but the SVG did not confirm the expected " + expected + " state. Detected: " + afterState);
                label = "Voice " + afterState + " (verified by SVG)";
            }
            if (label == "NO_VOICE_BUTTON")
            {
                string dumpPath = await DumpVoiceDiagnosticsAsync(ws, token, "MISSING: ToggleVoiceAsync found no matching voice control");
                throw new InvalidOperationException("Could not find the Character.AI voice toggle. Full page/control dump saved to: " + dumpPath + ". Make sure a character chat is open.");
            }
            if (label.StartsWith("CLICKED_", StringComparison.Ordinal)) return label;
            if (label.StartsWith("AMBIGUOUS_", StringComparison.Ordinal) || label == "UNKNOWN_ICON_STATE")
                throw new InvalidOperationException("Character.AI Voice toggle state is ambiguous: " + label + ". No control was clicked.");
            if (label == "NO_EXACT_VOICE_TOGGLE") {
                string dumpPath = await DumpVoiceDiagnosticsAsync(ws, token, label);
                throw new InvalidOperationException("Could not identify the exact main Voice toggle. Diagnostics: " + dumpPath);
            }
            return label;
        });
    }

    private async Task<string> EnsureVoiceOnAsync()
    {
        await EnsureChromeAsync();
        return await WithCdpAsync<string>((ws, token) => EnsureVoiceOnAsync(ws, token), retryOnDisconnect: true);
    }

    private async Task<string> EnsureVoiceOnAsync(ClientWebSocket ws, CancellationToken token)
    {
        const string stateExpression = """
            (() => {
              const visible=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&!e.disabled;};
              const attr=e=>['aria-label','title','aria-description','data-testid','data-state','data-checked','data-active','data-enabled'].map(k=>e.getAttribute(k)).filter(Boolean).join(' ');
              // Locate the main Voice control by semantics OR its distinctive waveform SVG.
              // This survives Character.AI changing/removing the aria-label.
              const interactive='button,[role="button"],[role="switch"],[role="checkbox"],[tabindex]';
              const roots=new Set();
              const exact=document.querySelector('button[aria-label="Toggle Character Voice"]');
              if(exact) roots.add(exact);
              for(const el of document.querySelectorAll(interactive+', [aria-label], [title], svg')){
                const root=el.matches(interactive)?el:el.closest(interactive);
                if(root) roots.add(root);
              }
              const candidates=[...roots].filter(b=>{
                if(!visible(b)) return false;
                const svg=b.querySelector('svg');
                const path=svg?.querySelector('path')?.getAttribute('d')||'';
                const waveform=/^M8\s+4v16(?:\s|$)/.test(path.trim()) || /L2\.991\s+18\.018/.test(path);
                const label=[attr(b),svg?.getAttribute('aria-label'),svg?.querySelector('title')?.textContent,b.innerText,b.textContent].filter(Boolean).join(' ').trim();
                return b.getAttribute('aria-label')==='Toggle Character Voice' || (!/play.?voice|listen|replay|audio playback|voice message/i.test(label) && (/voice|microphone|mic/i.test(label)||waveform));
              }).map(b=>{
                const nodes=[b,b.parentElement,b.parentElement?.parentElement,b.parentElement?.parentElement?.parentElement].filter(Boolean);
                const label=nodes.map(attr).concat([b.querySelector('svg')?.getAttribute('aria-label'),b.querySelector('svg title')?.textContent,b.innerText,b.textContent]).filter(Boolean).join(' ').trim();
                const path=b.querySelector('svg path')?.getAttribute('d')||'';
                const normalized=path.replace(/\s+/g,' ').trim();
                let state='UNKNOWN',evidence='';
                if(/L2\.991\s+18\.018/.test(normalized)){state='OFF';evidence='crossed-out waveform SVG path';}
                else if(/^M8\s+4v16(?:\s|$)/.test(normalized)){state='ON';evidence='active waveform SVG path';}
                for(const n of nodes){
                  if(state!=='UNKNOWN') break;
                  for(const key of ['aria-pressed','aria-checked','data-checked','data-active','data-enabled']){
                    const v=n.getAttribute(key);
                    if(v==='true'){state='ON';evidence=key+'=true';break;}
                    if(v==='false'){state='OFF';evidence=key+'=false';break;}
                  }
                  if(state!=='UNKNOWN') break;
                  const v=n.getAttribute('data-state');
                  if(v&&['on','active','checked','selected','enabled','pressed'].includes(v.toLowerCase())){state='ON';evidence='data-state='+v;break;}
                  if(v&&['off','inactive','unchecked','unselected','disabled','unpressed'].includes(v.toLowerCase())){state='OFF';evidence='data-state='+v;break;}
                }
                if(state==='UNKNOWN'){
                  if(/turn voice off|disable voice|voice off|stop voice/i.test(label)){state='ON';evidence='action label';}
                  else if(/turn voice on|enable voice|voice on|start voice/i.test(label)){state='OFF';evidence='action label';}
                }
                if(state==='UNKNOWN'){
                  const classes=nodes.flatMap(n=>Array.from(n.classList||[])).map(x=>x.toLowerCase());
                  if(classes.some(x=>['inactive','disabled','unchecked','unselected','unpressed','off'].includes(x))){state='OFF';evidence='state class';}
                  else if(classes.some(x=>['active','enabled','checked','selected','pressed','on'].includes(x))){state='ON';evidence='state class';}
                }
                if(state==='UNKNOWN'){
                  const svg=b.querySelector('svg');
                  const colors=(svg?[svg,...svg.querySelectorAll('*')]:[]).flatMap(el=>{
                    const cs=getComputedStyle(el);
                    return [cs.color,cs.fill,cs.stroke].filter(v=>v&&v!=='none'&&v!=='transparent');
                  });
                  const rgb=colors.map(v=>v.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i)).filter(Boolean).map(m=>m.slice(1,4).map(Number));
                  if(rgb.some(([r,g,bl])=>bl>=120&&bl>r*1.18&&bl>g*1.03&&(bl-r)>=35)){state='ON';evidence='blue waveform icon computed color';}
                }
                const iconMatch=/^M8\s+4v16(?:\s|$)/.test(normalized)||/L2\.991\s+18\.018/.test(normalized);
                const exact=b.getAttribute('aria-label')==='Toggle Character Voice';
                return {b,label,state,evidence,iconMatch,score:(exact?-1:(iconMatch?0:1))};
              }).sort((a,b)=>a.score-b.score||a.label.length-b.label.length);
              if(!candidates.length) return 'MISSING';
              const c=candidates[0];
              return c.state+'|'+c.evidence+'|'+c.label;
            })()
            """;
        string detected = await EvaluateAsync(ws, stateExpression, token);
        if (detected == "MISSING")
        {
            string dumpPath = await DumpVoiceDiagnosticsAsync(ws, token, "MISSING: EnsureVoiceOnAsync found no matching voice control");
            throw new InvalidOperationException("Could not find the main Character.AI Voice toggle. Full page/control dump saved to: " + dumpPath + ".");
        }
        string[] stateParts = detected.Split('|', 3);
        string state = stateParts[0];
        string evidence = stateParts.Length > 1 ? stateParts[1] : "";
        string foundLabel = stateParts.Length > 2 ? stateParts[2] : "";
        Log("Voice state detection: " + state + " via " + evidence + " [" + foundLabel + "]");
        if (state == "UNKNOWN")
        {
            string dumpPath = await DumpVoiceDiagnosticsAsync(ws, token, detected);
            throw new InvalidOperationException("Found the Voice toggle, but its ON/OFF state is ambiguous. Full control dump saved to: " + dumpPath + ". Not clicking blindly.");
        }
        if (state == "OFF")
        {
            const string clickExpression = """
                (() => {
                  const visible=b=>{const r=b.getBoundingClientRect();return r.width>0&&r.height>0&&!b.disabled;};
                  const pathOf=b=>b?.querySelector('svg path')?.getAttribute('d')?.replace(/\s+/g,' ').trim()||'';
                  const isOff=p=>/L2\.991\s+18\.018/.test(p);
                  const exact=document.querySelector('button[aria-label="Toggle Character Voice"]');
                  let target=exact&&visible(exact)&&isOff(pathOf(exact))?exact:null;
                  if(!target){
                    const matches=[...document.querySelectorAll('button,[role="button"]')]
                      .filter(b=>visible(b)&&isOff(pathOf(b)))
                      .filter(b=>!/play.?voice|listen|replay|audio playback/i.test([b.getAttribute('aria-label'),b.title,b.innerText].filter(Boolean).join(' ')));
                    if(matches.length===1) target=matches[0];
                    else if(matches.length>1) return 'AMBIGUOUS';
                  }
                  if(!target) return 'MISSING';
                  target.click();
                  return 'CLICKED';
                })()
                """;
            string clicked = await EvaluateAsync(ws, clickExpression, token);
            if (clicked != "CLICKED") throw new InvalidOperationException("Could not safely turn Character.AI Voice ON. Toggle result: " + clicked);
            await Task.Delay(350, token);
            detected = await EvaluateAsync(ws, stateExpression, token);
            state = detected.Split('|', 2)[0];
            if (state != "ON") throw new InvalidOperationException("Character.AI Voice did not confirm the ON state after clicking. Detected: " + detected);
        }
        return state;
    }

    private async Task<string> DumpVoiceDiagnosticsAsync(ClientWebSocket ws, CancellationToken token, string detection)
    {
        string expression = """
            (() => {
              const visible=e=>{const r=e.getBoundingClientRect();const s=getComputedStyle(e);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
              const attrs=e=>Object.fromEntries([...e.attributes].map(a=>[a.name,a.value]));
              const style=e=>{const s=getComputedStyle(e);return {color:s.color,backgroundColor:s.backgroundColor,fill:s.fill,stroke:s.stroke,opacity:s.opacity,display:s.display,visibility:s.visibility,borderColor:s.borderColor,boxShadow:s.boxShadow};};
              const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
              const describe=e=>({tag:e.tagName,role:e.getAttribute('role'),text:(e.innerText||e.textContent||'').trim().slice(0,1200),attributes:attrs(e),style:style(e),rect:rect(e),outerHTML:(e.outerHTML||'').slice(0,12000),svg:e.querySelector?.('svg')?.outerHTML?.slice(0,12000)||null});
              const controls=[...document.querySelectorAll('button,[role="button"],[role="switch"],[role="checkbox"],[aria-label],input,textarea,[tabindex]')].filter(visible).slice(0,700).map(e=>{
                const parents=[];let p=e.parentElement;for(let i=0;p&&i<4;i++,p=p.parentElement)parents.push(describe(p));
                return {...describe(e),parents};
              });
              const voiceMatches=controls.filter(c=>/voice|microphone|mic|toggle character/i.test([c.text,c.attributes?.['aria-label'],c.attributes?.title,c.attributes?.['data-testid'],c.outerHTML].filter(Boolean).join(' ')));
              return JSON.stringify({capturedAt:new Date().toISOString(),url:location.href,title:document.title,readyState:document.readyState,viewport:{width:innerWidth,height:innerHeight},detection:__DETECTION__,bodyText:(document.body?.innerText||'').slice(0,30000),voiceMatches,visibleControls:controls});
            })()
            """.Replace("__DETECTION__", JsonSerializer.Serialize(detection));
        string json;
        try
        {
            json = await EvaluateAsync(ws, expression, token);
            if (string.IsNullOrWhiteSpace(json) || json.StartsWith("__CDP_NO_VALUE__:", StringComparison.Ordinal))
                throw new InvalidOperationException("Chrome returned no serializable page value: " + json);
        }
        catch (Exception ex)
        {
            // Preserve a useful diagnostic even when the large DOM snapshot itself fails.
            try
            {
                string fallback = """
                    (() => JSON.stringify({
                      capturedAt:new Date().toISOString(),
                      url:location.href,
                      title:document.title,
                      readyState:document.readyState,
                      bodyText:(document.body?.innerText||'').slice(0,12000),
                      controls:[...document.querySelectorAll('button,[role="button"],[role="switch"],[aria-label]')].slice(0,150).map(e=>({
                        tag:e.tagName,
                        text:(e.innerText||e.textContent||'').trim().slice(0,300),
                        ariaLabel:e.getAttribute('aria-label'),
                        title:e.getAttribute('title'),
                        role:e.getAttribute('role'),
                        html:(e.outerHTML||'').slice(0,2500)
                      })),
                      fullDumpError:__ERROR__
                    }))()
                    """.Replace("__ERROR__", JsonSerializer.Serialize(ex.ToString()));
                json = await EvaluateAsync(ws, fallback, token);
            }
            catch (Exception fallbackEx)
            {
                json = JsonSerializer.Serialize(new { error = "Both full and fallback Chrome DOM dumps failed.", fullDumpError = ex.ToString(), fallbackDumpError = fallbackEx.ToString(), detection });
            }
        }
        string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "CAI-Diagnostics");
        Directory.CreateDirectory(folder);
        string path = Path.Combine(folder, "Voice-Control-Dump-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".json");
        await File.WriteAllTextAsync(path, json, Encoding.UTF8, token);
        Log("Full Character.AI control dump saved: " + path);
        return path;
    }

    private async Task EnsureChromeAsync()
    {
        await _chromeLaunchLock.WaitAsync(_shutdown.Token);
        try
        {
            if (await GetCaiTargetAsync() != null) return;
            string? chromeExe = FindChromePath();
            if (chromeExe == null) throw new InvalidOperationException("Google Chrome was not found.");
            Directory.CreateDirectory(_profile);
            string args = $"--remote-debugging-port={CdpPort} --remote-allow-origins=* " +
                          "--disable-background-timer-throttling " +
                          "--disable-renderer-backgrounding " +
                          "--disable-backgrounding-occluded-windows " +
                          "--disable-features=IntensiveWakeUpThrottling,CalculateNativeWinOcclusion,TabDiscarding " +
                          $"--user-data-dir=\"{_profile}\" https://character.ai/";
            Process.Start(new ProcessStartInfo(chromeExe, args) { UseShellExecute = false });
            for (int i = 0; i < 40; i++)
            {
                await Task.Delay(500, _shutdown.Token);
                if (await GetCaiTargetAsync() != null) { Log("Chrome/Character.AI connection restored."); return; }
            }
            throw new InvalidOperationException("Chrome was launched, but its Character.AI tab was not detected. Complete sign-in and open a character chat.");
        }
        finally { _chromeLaunchLock.Release(); }
    }

    private async Task<JsonElement?> GetCaiTargetAsync()
    {
        try
        {
            using var response = await _http.GetAsync($"http://127.0.0.1:{CdpPort}/json/list", _shutdown.Token);
            if (!response.IsSuccessStatusCode) return null;
            using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync(_shutdown.Token));
            var candidates = new List<(JsonElement Target, bool Visible, bool Focused)>();
            foreach (var item in json.RootElement.EnumerateArray())
            {
                if (!item.TryGetProperty("type", out var type) || type.GetString() != "page" ||
                    !item.TryGetProperty("url", out var url) ||
                    !(url.GetString() ?? "").Contains("character.ai", StringComparison.OrdinalIgnoreCase) ||
                    !item.TryGetProperty("webSocketDebuggerUrl", out var wsProperty))
                    continue;

                bool visible = false, focused = false;
                try
                {
                    using var ws = new ClientWebSocket();
                    ws.Options.SetRequestHeader("Origin", "http://localhost");
                    using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
                    timeout.CancelAfter(TimeSpan.FromSeconds(3));
                    await ws.ConnectAsync(new Uri(wsProperty.GetString()!), timeout.Token);
                    using var result = await SendCdpAsync(ws, "Runtime.evaluate", new
                    {
                        expression = "JSON.stringify({visible:document.visibilityState==='visible',focused:document.hasFocus()})",
                        returnByValue = true
                    }, timeout.Token);
                    string state = result.RootElement.GetProperty("result").GetProperty("result").GetProperty("value").GetString() ?? "{}";
                    using var stateDoc = JsonDocument.Parse(state);
                    visible = stateDoc.RootElement.GetProperty("visible").GetBoolean();
                    focused = stateDoc.RootElement.GetProperty("focused").GetBoolean();
                }
                catch { }
                candidates.Add((item.Clone(), visible, focused));
            }

            var focusedTabs = candidates.Where(x => x.Focused).ToList();
            if (focusedTabs.Count == 1) return focusedTabs[0].Target;
            var visibleTabs = candidates.Where(x => x.Visible).ToList();
            if (visibleTabs.Count == 1) return visibleTabs[0].Target;
            if (candidates.Count == 1) return candidates[0].Target;
            if (candidates.Count > 1)
                Log("Multiple Character.AI tabs found; focus the intended chat in the controller Chrome window. Refusing to guess.");
        }
        catch (Exception ex) { Log("Character.AI tab selection: " + ex.Message); }
        return null;
    }

    private async Task<T> WithCdpAsync<T>(Func<ClientWebSocket, CancellationToken, Task<T>> action, bool retryOnDisconnect = false)
    {
        int attempts = retryOnDisconnect ? 2 : 1;
        for (int attempt = 1; ; attempt++)
        {
            try
            {
                await EnsureChromeAsync();
                var target = await GetCaiTargetAsync() ?? throw new IOException("Character.AI tab is temporarily unavailable.");
                string wsUrl = target.GetProperty("webSocketDebuggerUrl").GetString()!;
                using var ws = new ClientWebSocket();
                ws.Options.SetRequestHeader("Origin", "http://localhost");
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
                timeout.CancelAfter(TimeSpan.FromSeconds(120));
                await ws.ConnectAsync(new Uri(wsUrl), timeout.Token);
                if (attempt > 1) Log("Chrome DevTools connection re-established; retrying the interrupted operation.");
                return await action(ws, timeout.Token);
            }
            catch (Exception ex) when (attempt < attempts && !_shutdown.IsCancellationRequested && IsCdpTransportFailure(ex))
            {
                Log("Chrome connection lost (" + ex.Message + "). Reconnecting and retrying once...");
                await Task.Delay(750, _shutdown.Token);
            }
        }
    }

    private static bool IsCdpTransportFailure(Exception ex)
    {
        if (ex is WebSocketException || ex is IOException || ex is HttpRequestException) return true;
        if (ex is OperationCanceledException) return true;
        return ex.InnerException != null && IsCdpTransportFailure(ex.InnerException);
    }

    private static int _cdpId;
    private static async Task<JsonDocument> SendCdpAsync(ClientWebSocket ws, string method, object parameters, CancellationToken token)
    {
        int id = Interlocked.Increment(ref _cdpId);
        byte[] data = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { id, method, @params = parameters }));
        await ws.SendAsync(data, WebSocketMessageType.Text, true, token);
        var buffer = new byte[65536];
        using var stream = new MemoryStream();
        while (true)
        {
            var part = await ws.ReceiveAsync(buffer, token);
            if (part.MessageType == WebSocketMessageType.Close) throw new IOException("Chrome DevTools connection closed.");
            stream.Write(buffer, 0, part.Count);
            if (!part.EndOfMessage) continue;
            using var message = JsonDocument.Parse(stream.ToArray());
            stream.SetLength(0);
            if (message.RootElement.TryGetProperty("id", out var responseId) && responseId.GetInt32() == id)
            {
                if (message.RootElement.TryGetProperty("error", out var error))
                    throw new InvalidOperationException(error.ToString());
                return JsonDocument.Parse(message.RootElement.GetRawText());
            }
        }
    }

    private static async Task<string> EvaluateAsync(ClientWebSocket ws, string expression, CancellationToken token)
    {
        using var result = await SendCdpAsync(ws, "Runtime.evaluate", new { expression, returnByValue = true, awaitPromise = true }, token);
        if (!result.RootElement.TryGetProperty("result", out var outer))
            throw new InvalidOperationException("Chrome DevTools Runtime.evaluate returned no result object: " + result.RootElement.GetRawText());
        if (outer.TryGetProperty("exceptionDetails", out var exception))
        {
            string detail = exception.TryGetProperty("exception", out var remote) &&
                            remote.TryGetProperty("description", out var description)
                ? description.GetString() ?? exception.ToString()
                : exception.ToString();
            throw new InvalidOperationException("Character.AI page JavaScript evaluation failed: " + detail);
        }
        if (!outer.TryGetProperty("result", out var value))
            throw new InvalidOperationException("Chrome DevTools returned no evaluated value: " + outer.GetRawText());
        if (!value.TryGetProperty("value", out var text))
            return "__CDP_NO_VALUE__:" + value.GetRawText();
        return text.ValueKind == JsonValueKind.String ? text.GetString() ?? "" : text.ToString();
    }

    private static string? FindChromePath()
    {
        string[] paths =
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Google", "Chrome", "Application", "chrome.exe")
        };
        return paths.FirstOrDefault(File.Exists);
    }
}
