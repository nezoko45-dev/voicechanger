using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Automation;
using System.Windows.Forms;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        using var mutex = new Mutex(true, @"Local\PocketWebToolsWatchdog", out bool created);
        if (!created) { MessageBox.Show("The PocketWebTools Chrome Watchdog is already running."); return; }
        ApplicationConfiguration.Initialize();
        Application.Run(new WatchdogForm());
    }
}

sealed class WatchdogForm : Form
{
    const string TargetUrl = "https://pocketweb.tools/voice-cloning";
    const int SW_RESTORE = 9, SW_SHOWMINNOACTIVE = 7, SW_SHOWNOACTIVATE = 4;
    const uint SWP_NOZORDER = 0x0004, SWP_NOACTIVATE = 0x0010;
    readonly HttpListener server = new();
    readonly System.Windows.Forms.Timer minimizeTimer = new() { Interval = 1000 };
    readonly TextBox log = new() { Multiline = true, ReadOnly = true, Dock = DockStyle.Fill, ScrollBars = ScrollBars.Vertical };
    readonly string logPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PocketWebToolsWatchdog", "watchdog.log");
    IntPtr chromeWindow = IntPtr.Zero;
    bool chromeStarted;

    public WatchdogForm()
    {
        Text = "PocketWebTools Chrome Watchdog";
        Width = 560; Height = 300;
        Controls.Add(log);
        minimizeTimer.Tick += (_, _) => { minimizeTimer.Stop(); MinimizeChrome(); };
        Shown += async (_, _) =>
        {
            try
            {
                server.Prefixes.Add("http://127.0.0.1:8788/");
                server.Start();
                Log("Watchdog ready at http://127.0.0.1:8788");
                Log("The extension controls dictation, text entry, Generate Speech, and playback.");
                while (server.IsListening)
                {
                    var context = await server.GetContextAsync();
                    _ = Task.Run(() => Handle(context));
                }
            }
            catch (Exception ex) { Log("Server error: " + ex.Message); }
        };
        FormClosing += (_, _) => { minimizeTimer.Stop(); server.Close(); };
    }

    void Log(string message)
    {
        string line = DateTime.Now.ToString("HH:mm:ss ") + message + Environment.NewLine;
        try { Directory.CreateDirectory(Path.GetDirectoryName(logPath)!); File.AppendAllText(logPath, line); } catch { }
        try { if (IsHandleCreated && !IsDisposed) BeginInvoke(new Action(() => { if (!IsDisposed) log.AppendText(line); })); } catch { }
    }

    async Task Handle(HttpListenerContext c)
    {
        var r = c.Response;
        string origin = c.Request.Headers["Origin"] ?? "";
        if (origin.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase))
        {
            r.Headers["Access-Control-Allow-Origin"] = origin;
            r.Headers["Vary"] = "Origin";
        }
        r.Headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
        r.Headers["Access-Control-Allow-Headers"] = "Content-Type";
        r.Headers["Access-Control-Allow-Private-Network"] = "true";
        try
        {
            if (c.Request.HttpMethod == "OPTIONS") { r.StatusCode = 204; return; }
            string requestedPath = c.Request.Url?.AbsolutePath ?? "/";
            string path = requestedPath switch
            {
                "/status" or "/watchdog" or "/watchdog/health" => "/watchdog/status",
                "/open" or "/watchdog/start" or "/watchdog/launch" => "/watchdog/open",
                "/show" or "/watchdog/restore" or "/watchdog/activate" => "/watchdog/show",
                "/minimize" or "/watchdog/hide" or "/watchdog/close" => "/watchdog/minimize",
                "/watchdog/uia/dump" or "/watchdog/dump" or "/uiautomation/dump" => "/uia/dump",
                _ => requestedPath
            };
            object result;
            if (path == "/" || path == "/favicon.ico")
            {
                result = new
                {
                    ok = true,
                    service = "PocketWebTools Chrome Watchdog",
                    message = "Watchdog is running. The Chrome extension uses the API endpoints below.",
                    endpoints = new[] { "/watchdog/status", "/watchdog/open", "/watchdog/show", "/watchdog/minimize", "/uia/dump" }
                };
            }
            else if (path == "/watchdog/status") result = new { ok = true, chromeStarted, chromeWindow = chromeWindow != IntPtr.Zero };
            else if (path == "/watchdog/open") { await OpenChrome(); result = new { ok = true, message = "Regular Chrome opened." }; }
            else if (path == "/watchdog/show") { ShowChrome(); result = new { ok = true, message = "Chrome shown without activating it." }; }
            else if (path == "/watchdog/minimize") { minimizeTimer.Stop(); minimizeTimer.Start(); result = new { ok = true, message = "Chrome will minimize in one second." }; }
            else if (path == "/uia/dump") result = new { ok = true, controls = DumpChromeAccessibilityTree() };
            else
            {
                r.StatusCode = 404;
                if (requestedPath != "/favicon.ico") Log("Unknown endpoint requested: " + requestedPath + " (" + c.Request.HttpMethod + ")");
                result = new { ok = false, error = "Unknown watchdog endpoint: " + requestedPath, supported = new[] { "/watchdog/status", "/watchdog/open", "/watchdog/show", "/watchdog/minimize", "/uia/dump" } };
            }
            r.ContentType = "application/json; charset=utf-8";
            byte[] bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(result));
            r.ContentLength64 = bytes.Length;
            await r.OutputStream.WriteAsync(bytes);
        }
        catch (Exception ex)
        {
            r.StatusCode = 500;
            byte[] bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { ok = false, error = ex.Message }));
            r.ContentLength64 = bytes.Length;
            await r.OutputStream.WriteAsync(bytes);
            Log("Request failed: " + ex.Message);
        }
        finally { r.Close(); }
    }

    async Task OpenChrome()
    {
        if (FindChromeWindow() == IntPtr.Zero)
        {
            string? path = FindChromePath();
            if (path == null) throw new Exception("Google Chrome was not found.");
            Process.Start(new ProcessStartInfo(path) { UseShellExecute = true, Arguments = "--new-window " + TargetUrl });
            chromeStarted = true;
            Log("Opened Voice Cloning in the user's regular Chrome profile.");
            await Task.Delay(1200);
        }
        chromeWindow = FindChromeWindow();
        ShowChrome();
    }

    void ShowChrome()
    {
        chromeWindow = FindChromeWindow();
        if (chromeWindow == IntPtr.Zero) { _ = OpenChrome(); return; }
        ShowWindow(chromeWindow, SW_SHOWNOACTIVATE);
        Log("Chrome restored for the next dictation cycle.");
    }

    void MinimizeChrome()
    {
        chromeWindow = FindChromeWindow();
        if (chromeWindow != IntPtr.Zero)
        {
            ShowWindow(chromeWindow, SW_SHOWMINNOACTIVE);
            Log("Chrome minimized after TTS playback.");
        }
    }

    string[] DumpChromeAccessibilityTree()
    {
        chromeWindow = FindChromeWindow();
        if (chromeWindow == IntPtr.Zero) return Array.Empty<string>();
        var output = new List<string>();
        try
        {
            AutomationElement root = AutomationElement.FromHandle(chromeWindow);
            var walker = TreeWalker.ControlViewWalker;
            void Visit(AutomationElement node, int depth)
            {
                if (output.Count >= 180 || depth > 12) return;
                try
                {
                    string name = node.Current.Name ?? "";
                    string type = node.Current.ControlType?.ProgrammaticName ?? "";
                    string automationId = node.Current.AutomationId ?? "";
                    if (!string.IsNullOrWhiteSpace(name) || type.Contains("Button") || type.Contains("Edit"))
                        output.Add(new string(' ', depth * 2) + type + " | " + name + " | id=" + automationId);
                    AutomationElement? child = walker.GetFirstChild(node);
                    while (child != null && output.Count < 180)
                    {
                        Visit(child, depth + 1);
                        child = walker.GetNextSibling(child);
                    }
                }
                catch { }
            }
            Visit(root, 0);
        }
        catch (Exception ex) { output.Add("UIAutomation dump error: " + ex.Message); }
        Log("Captured " + output.Count + " Chrome UIAutomation controls.");
        return output.ToArray();
    }

    static string? FindChromePath()
    {
        string[] paths = {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google\\Chrome\\Application\\chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Google\\Chrome\\Application\\chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Google\\Chrome\\Application\\chrome.exe")
        };
        return paths.FirstOrDefault(File.Exists);
    }

    IntPtr FindChromeWindow()
    {
        IntPtr best = IntPtr.Zero;
        EnumWindows((h, _) =>
        {
            if (!IsWindowVisible(h)) return true;
            GetWindowThreadProcessId(h, out uint processId);
            if (processId == (uint)Environment.ProcessId) return true;
            var title = new StringBuilder(512);
            GetWindowText(h, title, title.Capacity);
            string t = title.ToString();
            if (t.Contains("PocketWebTools", StringComparison.OrdinalIgnoreCase) || t.Contains("Voice Cloning", StringComparison.OrdinalIgnoreCase)) { best = h; return false; }
            if (best == IntPtr.Zero && t.Contains("Chrome", StringComparison.OrdinalIgnoreCase)) best = h;
            return true;
        }, IntPtr.Zero);
        return best;
    }

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr extra);
    delegate bool EnumProc(IntPtr hwnd, IntPtr extra);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int command);
}