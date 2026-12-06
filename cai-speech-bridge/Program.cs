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
    private const int CdpPort = 9222;
    private const int IdleIntervalMs = 5000;
    private readonly HttpListener _server = new();
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(5) };
    private readonly TextBox _log = new() { Multiline = true, ReadOnly = true, Dock = DockStyle.Fill, ScrollBars = ScrollBars.Vertical };
    private readonly SemaphoreSlim _messageLock = new(1, 1);
    private readonly CancellationTokenSource _shutdown = new();
    private readonly string _profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CAI-Message-Controller", "ChromeProfile");
    private bool _busy;
    private bool _autoVoice = true;
    private DateTime _lastActivity = DateTime.UtcNow;
    private bool _voiceParity;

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
                    bool voiceToggled = await SendMessageAsync(text);
                    _lastActivity = DateTime.UtcNow;
                    Log("Sent message (" + text.Length + " characters).");
                    result = new { ok = true, message = voiceToggled ? "Message sent. Clicked Character.AI main Voice toggle after the reply finished." : "Message sent, but the reply did not finish or the Voice toggle was not found." };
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
                if (!_autoVoice || _busy || (DateTime.UtcNow - _lastActivity).TotalMilliseconds < IdleIntervalMs)
                    continue;
                if (!await _messageLock.WaitAsync(0)) continue;
                try
                {
                    if (!_autoVoice || _busy || (DateTime.UtcNow - _lastActivity).TotalMilliseconds < IdleIntervalMs) continue;
                    if (!await IsCharacterIdleAsync()) { _lastActivity = DateTime.UtcNow; continue; }
                    _busy = true;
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
    private const int CdpPort = 9222;
    private const int IdleIntervalMs = 5000;
    private readonly HttpListener _server = new();
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(5) };
    private readonly TextBox _log = new() { Multiline = true, ReadOnly = true, Dock = DockStyle.Fill, ScrollBars = ScrollBars.Vertical };
    private readonly SemaphoreSlim _messageLock = new(1, 1);
    private readonly CancellationTokenSource _shutdown = new();
    private readonly string _profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CAI-Message-Controller", "ChromeProfile");
    private bool _busy;
    private bool _autoVoice = true;
    private DateTime _lastActivity = DateTime.UtcNow;
    private bool _voiceParity;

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
       private async Task<bool> SendMessageAsync(string message)
    {
        await EnsureChromeAsync();
        return await WithCdpAsync<bool>(async (ws, token) =>
        {
            string expression = """
                (() => {
                  const wanted = [...document.querySelectorAll('textarea,[contenteditable="true"],[role="textbox"]')]
                    .filter(e => { const r=e.getBoundingClientRect(); return r.width>0 && r.height>0 && !e.disabled; })
                    .map(e => ({e, hint: ((e.getAttribute('placeholder')||'')+' '+(e.getAttribute('aria-label')||'')+' '+(e.getAttribute('data-placeholder')||'')).toLowerCase()}))
                    .sort((a,b) => ((/message|chat|say something/.test(b.hint)?10:0) - (/message|chat|say something/.test(a.hint)?10:0)) || (b.e.getBoundingClientRect().width-a.e.getBoundingClientRect().width));
                  if (!wanted.length) return 'NO_INPUT';
                  const e=wanted[0].e; e.focus();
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
            await SendCdpAsync(ws, "Input.dispatchKeyEvent", new { type = "keyDown", key = "Enter", code = "Enter", windowsVirtualKeyCode = 13 }, token);
            await SendCdpAsync(ws, "Input.dispatchKeyEvent", new { type = "keyUp", key = "Enter", code = "Enter", windowsVirtualKeyCode = 13 }, token);
            await Task.Delay(500, token);
            return await WaitForReplyAndToggleVoiceAsync(ws, token);
        });
    }

    private async Task<bool> WaitForReplyAndToggleVoiceAsync(ClientWebSocket ws, CancellationToken token)
    {
        bool sawGenerating = false;
        DateTime started = DateTime.UtcNow;
        while ((DateTime.UtcNow - started).TotalSeconds < 100)
        {
            token.ThrowIfCancellationRequested();
            const string stateExpression = """
                (() => {
                  const labels=[...document.querySelectorAll('button,[role="button"]')]
                    .map(b=>[b.getAttribute('aria-label'),b.getAttribute('title'),b.innerText,b.textContent].filter(Boolean).join(' '));
                  return labels.some(t=>/stop generating|stop response|stop generation|cancel response|cancel generation/i.test(t))?'GENERATING':'IDLE';
                })()
                """;
            string state = await EvaluateAsync(ws, stateExpression, token);
            if (state == "GENERATING") sawGenerating = true;
            if (sawGenerating && state == "IDLE")
            {
                await Task.Delay(900, token);
                const string toggleExpression = """
                    (() => {
                      const candidates=[...document.querySelectorAll('button,[role="button"]')]
                        .filter(b=>{
                          const r=b.getBoundingClientRect();
                          if(!r.width||!r.height||b.disabled) return false;
                          const label=[b.getAttribute('aria-label'),b.getAttribute('title'),b.innerText,b.textContent].filter(Boolean).join(' ').trim();
                          return /voice/i.test(label) && !/^play voice$/i.test(label) && !/play voice/i.test(label);
                        })
                        .sort((a,b)=>{
                          const label=x=>[x.getAttribute('aria-label'),x.getAttribute('title'),x.innerText,x.textContent].filter(Boolean).join(' ').trim();
                          const score=x=>/toggle voice|voice mode|voice chat|voice/i.test(label(x))?0:1;
                          return score(a)-score(b);
                        });
                      if(!candidates.length) return 'NO_VOICE_TOGGLE';
                      const b=candidates[0];
                      const label=[b.getAttribute('aria-label'),b.getAttribute('title'),b.innerText,b.textContent].filter(Boolean).join(' ').trim();
                      b.click();
                      return label || 'Voice toggle';
                    })()
                    """;
                string label = await EvaluateAsync(ws, toggleExpression, token);
                if (label == "NO_VOICE_TOGGLE")
                    throw new InvalidOperationException("The reply finished, but the main Character.AI Voice toggle was not found.");
                Log("Reply finished; clicked main Voice toggle: " + label);
                return true;
            }
            await Task.Delay(650, token);
        }
        Log("Timed out waiting for Character.AI to finish its reply; Voice toggle was not clicked.");
        return false;
    }

    private async Task<bool> IsCharacterIdleAsync()
    {
        if (await GetCaiTargetAsync() == null) return false;
        return await WithCdpAsync<bool>(async (ws, token) =>
        {
            const string expression = """
                (() => {
                  const labels=[...document.querySelectorAll('button,[role="button"]')]
                    .map(b=>[b.getAttribute('aria-label'),b.getAttribute('title'),b.innerText,b.textContent].filter(Boolean).join(' '));
                  const generating=labels.some(t=>/stop generating|stop response|stop generation|cancel response|cancel generation/i.test(t));
                  const playing=[...document.querySelectorAll('audio,video')].some(m=>!m.paused&&!m.ended&&m.currentTime>0);
                  return generating||playing?'BUSY':'IDLE';
                })()
                """;
            return await EvaluateAsync(ws, expression, token) == "IDLE";
        });
    }

    private async Task<string> ToggleVoiceAsync()
    {
        await EnsureChromeAsync();
        return await WithCdpAsync<string>(async (ws, token) =>
        {
            const string expression = """
                (() => {
                  const buttons=[...document.querySelectorAll('button,[role="button"]')]
                    .filter(b=>{const r=b.getBoundingClientRect();return r.width>0&&r.height>0&&!b.disabled;})
                    .map(b=>({b,label:[b.getAttribute('aria-label'),b.getAttribute('title'),b.innerText,b.textContent].filter(Boolean).join(' ').trim()}))
                    .filter(x=>/voice/i.test(x.label))
                    .sort((a,b)=>a.label.length-b.label.length);
                  if(!buttons.length) return 'NO_VOICE_BUTTON';
                  buttons[0].b.click();
                  return buttons[0].label || 'Voice button';
                })()
                """;
            string label = await EvaluateAsync(ws, expression, token);
            if (label == "NO_VOICE_BUTTON")
                throw new InvalidOperationException("Could not find the Character.AI voice toggle. Make sure a character chat is open.");
            return label;
        });
    }

    private async Task EnsureChromeAsync()
    {
        if (await GetCaiTargetAsync() != null) return;
        string? chrome = FindChromePath();
        if (chrome == null) throw new InvalidOperationException("Google Chrome was not found.");
        Directory.CreateDirectory(_profile);
        string args = $"--remote-debugging-port={CdpPort} --remote-allow-origins=* --user-data-dir=\"{_profile}\" https://character.ai/";
        Process.Start(new ProcessStartInfo(chrome, args) { UseShellExecute = false });
        for (int i = 0; i < 30; i++)
        {
            await Task.Delay(500);
            if (await GetCaiTargetAsync() != null) { Log("Connected to Character.AI in Chrome."); return; }
        }
        throw new InvalidOperationException("Chrome started, but its Character.AI tab was not detected. Complete sign-in and open a character chat.");
    }

    private async Task<JsonElement?> GetCaiTargetAsync()
    {
        try
        {
            using var doc = await _http.GetAsync($"http://127.0.0.1:{CdpPort}/json/list");
            if (!doc.IsSuccessStatusCode) return null;
            using var json = JsonDocument.Parse(await doc.Content.ReadAsStringAsync());
            foreach (var item in json.RootElement.EnumerateArray())
                if (item.TryGetProperty("type", out var type) && type.GetString() == "page" &&
                    item.TryGetProperty("url", out var url) && (url.GetString() ?? "").Contains("character.ai", StringComparison.OrdinalIgnoreCase))
                    return item.Clone();
        }
        catch { }
        return null;
    }

    private async Task<T> WithCdpAsync<T>(Func<ClientWebSocket, CancellationToken, Task<T>> action)
    {
        var target = await GetCaiTargetAsync() ?? throw new InvalidOperationException("Character.AI tab not found. Click Open Character.AI and open a chat.");
        string wsUrl = target.GetProperty("webSocketDebuggerUrl").GetString()!;
        using var ws = new ClientWebSocket();
        ws.Options.SetRequestHeader("Origin", "http://localhost");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
        timeout.CancelAfter(TimeSpan.FromSeconds(120));
        await ws.ConnectAsync(new Uri(wsUrl), timeout.Token);
        return await action(ws, timeout.Token);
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
        if (!result.RootElement.TryGetProperty("result", out var outer) ||
            !outer.TryGetProperty("result", out var value) ||
            !value.TryGetProperty("value", out var text))
            return "";
        return text.GetString() ?? "";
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
