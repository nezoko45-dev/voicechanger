using System.IO;
using System.Diagnostics;
using System.Net;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows.Automation;

internal static class Program
{
    private const int Port = 8788;
    private static readonly HttpListener Server = new();
    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
    private static readonly string[] ChromePaths =
    {
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google", "Chrome", "Application", "chrome.exe"),
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Google", "Chrome", "Application", "chrome.exe"),
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Google", "Chrome", "Application", "chrome.exe")
    };

    [STAThread]
    private static async Task Main()
    {
        Console.Title = "PocketWebTools Chrome Watchdog";
        Server.Prefixes.Add($"http://127.0.0.1:{Port}/");
        try { Server.Start(); }
        catch (HttpListenerException ex)
        {
            Console.WriteLine($"Could not start localhost watchdog: {ex.Message}");
            Console.WriteLine("If the port is already in use, close the other watchdog instance.");
            Console.WriteLine("Press any key to close this window.");
            try { Console.ReadKey(); } catch { }
            return;
        }
        catch (Exception ex)
        {
            Console.WriteLine($"Watchdog startup failed: {ex}");
            Console.WriteLine("Press any key to close this window.");
            try { Console.ReadKey(); } catch { }
            return;
        }
        Console.WriteLine($"PocketWebTools watchdog listening at http://127.0.0.1:{Port}/");
        Console.WriteLine("UIAutomation button dump: GET /uia/dump");
        while (Server.IsListening)
        {
            HttpListenerContext context;
            try { context = await Server.GetContextAsync(); }
            catch (HttpListenerException) { break; }
            _ = Task.Run(() => Handle(context));
        }
    }

    private static async Task Handle(HttpListenerContext ctx)
    {
        try
        {
            string path = ctx.Request.Url?.AbsolutePath ?? "/";
            object result = path switch
            {
                "/" or "/watchdog/status" => new { ok = true, service = "PocketWebTools watchdog", port = Port },
                "/watchdog/open" or "/watchdog/show" => ShowChromeResult(),
                "/watchdog/minimize" => new { ok = MinimizeChrome(), action = "minimize" },
                "/uia/dump" => DumpChromeUi(),
                _ => new { ok = false, error = "Unknown watchdog endpoint." }
            };
            ctx.Response.StatusCode = 200;
            ctx.Response.ContentType = "application/json; charset=utf-8";
            byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(result, JsonOptions);
            ctx.Response.ContentLength64 = bytes.Length;
            await ctx.Response.OutputStream.WriteAsync(bytes);
        }
        catch (Exception ex)
        {
            ctx.Response.StatusCode = 500;
            byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(new { ok = false, error = ex.Message }, JsonOptions);
            await ctx.Response.OutputStream.WriteAsync(bytes);
        }
        finally { ctx.Response.Close(); }
    }

    private static object ShowChromeResult() => new { ok = OpenOrShowChrome(), action = "show-no-activate" };

    private static bool OpenOrShowChrome()
    {
        Process? chrome = Process.GetProcessesByName("chrome").FirstOrDefault(p => SafeMainWindow(p) != IntPtr.Zero);
        if (chrome is null)
        {
            string? exe = ChromePaths.FirstOrDefault(File.Exists);
            if (exe is null) return false;
            Process.Start(new ProcessStartInfo(exe, "https://pocketweb.tools/voice-cloning") { UseShellExecute = true });
            Thread.Sleep(900);
            chrome = Process.GetProcessesByName("chrome").FirstOrDefault(p => SafeMainWindow(p) != IntPtr.Zero);
        }
        if (chrome is null) return false;
        IntPtr hwnd = SafeMainWindow(chrome);
        if (hwnd == IntPtr.Zero) return false;
        ShowWindow(hwnd, 4); // SW_SHOWNOACTIVATE
        return true;
    }

    private static bool MinimizeChrome()
    {
        Process? chrome = Process.GetProcessesByName("chrome").FirstOrDefault(p => SafeMainWindow(p) != IntPtr.Zero);
        if (chrome is null) return false;
        ShowWindow(SafeMainWindow(chrome), 6); // SW_MINIMIZE
        return true;
    }

    private static IntPtr SafeMainWindow(Process p)
    {
        try { return p.MainWindowHandle; } catch { return IntPtr.Zero; }
    }

    private static object DumpChromeUi()
    {
        Process? chrome = Process.GetProcessesByName("chrome").FirstOrDefault(p => SafeMainWindow(p) != IntPtr.Zero);
        if (chrome is null) return new { ok = false, error = "Chrome window not found.", controls = Array.Empty<string>(), buttons = Array.Empty<object>() };
        IntPtr hwnd = SafeMainWindow(chrome);
        AutomationElement root = AutomationElement.FromHandle(hwnd);
        var controls = new List<string>();
        var buttons = new List<object>();
        var walker = TreeWalker.ControlViewWalker;
        var stack = new Stack<(AutomationElement Element, int Depth)>();
        stack.Push((root, 0));
        int visited = 0;
        while (stack.Count > 0 && visited++ < 5000)
        {
            var (element, depth) = stack.Pop();
            try
            {
                string name = element.Current.Name ?? "";
                string type = element.Current.ControlType?.ProgrammaticName ?? "Control";
                string aid = element.Current.AutomationId ?? "";
                string cls = element.Current.ClassName ?? "";
                bool enabled = element.Current.IsEnabled;
                string line = $"{type}|{name}|AutomationId={aid}|Class={cls}|Enabled={enabled}|Depth={depth}";
                if (controls.Count < 1500) controls.Add(line);
                if (type.EndsWith(".Button", StringComparison.OrdinalIgnoreCase) ||
                    type.EndsWith(".Hyperlink", StringComparison.OrdinalIgnoreCase))
                {
                    buttons.Add(new { name, controlType = type, automationId = aid, className = cls, enabled, depth });
                }
                AutomationElement? child = walker.GetFirstChild(element);
                while (child is not null)
                {
                    stack.Push((child, depth + 1));
                    child = walker.GetNextSibling(child);
                }
            }
            catch (ElementNotAvailableException) { }
            catch (InvalidOperationException) { }
        }
        return new { ok = true, window = chrome.MainWindowTitle, processId = chrome.Id, visited, controls, buttons };
    }

    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
