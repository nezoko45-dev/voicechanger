using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Windows.Forms;
using Microsoft.Win32;
using FlaUI.Core;
using UiWindow = FlaUI.Core.AutomationElements.Window;
using UiElement = FlaUI.Core.AutomationElements.AutomationElement;
using FlaUI.Core.Definitions;
using FlaUI.UIA3;
using System.Runtime.InteropServices;

internal static class Program
{
    private const string HostName = "com.pocketweb.voice";
    private const string ExtensionId = "pabdmhcofkjmoffopcemebfpoelhkdob";
    private static readonly string LogPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PocketWebVoice", "host.log");

    [DllImport("kernel32.dll")] private static extern IntPtr GetConsoleWindow();
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    internal static void Log(string message)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(LogPath)!);
            File.AppendAllText(LogPath, $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff}] {message}{Environment.NewLine}");
        }
        catch { }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        bool nativeHost = (args.Length > 0 && args[0] == "--native-host") ||
            (Console.IsInputRedirected && Console.IsOutputRedirected);
        Log("Process started. Args=" + string.Join(" ", args) +
            "; stdin redirected=" + Console.IsInputRedirected +
            "; stdout redirected=" + Console.IsOutputRedirected +
            "; mode=" + (nativeHost ? "native-host" : "desktop-ui"));

        if (nativeHost)
            return RunNativeHost();

        try
        {
            // Keep the console-subsystem build for Chrome's inherited native-messaging pipes,
            // but never let a UI startup failure disappear behind a hidden console.
            var console = GetConsoleWindow();
            if (console != IntPtr.Zero) ShowWindow(console, 0);
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += (_, e) =>
            {
                Log("UI thread exception: " + e.Exception);
                MessageBox.Show("PocketWebVoice could not continue:\\n\\n" + e.Exception.Message,
                    "PocketWebVoice startup error", MessageBoxButtons.OK, MessageBoxIcon.Error);
            };
            AppDomain.CurrentDomain.UnhandledException += (_, e) =>
                Log("Unhandled exception: " + e.ExceptionObject);
            ApplicationConfiguration.Initialize();
            Log("WinForms initialized; opening main window.");
            System.Windows.Forms.Application.Run(new VoiceForm());
            Log("Desktop window closed normally.");
            return 0;
        }
        catch (Exception ex)
        {
            Log("FATAL desktop startup error: " + ex);
            try
            {
                MessageBox.Show("PocketWebVoice failed to open.\\n\\n" + ex.Message +
                    "\\n\\nDetails: " + LogPath, "PocketWebVoice startup error",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            catch { }
            return 1;
        }
    }

    private static int RunNativeHost()
    {
        Log("Native host process started.");
        try
        {
            using var input = Console.OpenStandardInput();
            using var output = Console.OpenStandardOutput();
            var header = new byte[4];
            while (ReadExact(input, header, 4))
            {
                int length = BitConverter.ToInt32(header, 0);
                if (length < 1 || length > 1024 * 1024) { Log($"Invalid native message length: {length}"); return 2; }
                var payload = new byte[length];
                if (!ReadExact(input, payload, length)) { Log("Incomplete native message payload."); return 3; }
                using var doc = JsonDocument.Parse(payload);
                string phrase = doc.RootElement.TryGetProperty("text", out var text)
                    ? text.GetString()?.Trim() ?? "" : "";
                object response;
                try
                {
                    if (string.IsNullOrWhiteSpace(phrase))
                        throw new InvalidOperationException("Chrome sent an empty transcript.");
                    Log("Processing recognized phrase (" + phrase.Length + " characters).");
                    VoiceForm.SubmitPhrase(phrase).GetAwaiter().GetResult();
                    Log("Phrase processing completed.");
                    response = new { ok = true, message = "Phrase processed." };
                }
                catch (Exception ex)
                {
                    Log("Phrase processing error: " + ex);
                    response = new { ok = false, message = ex.Message };
                }
                byte[] json = JsonSerializer.SerializeToUtf8Bytes(response);
                output.Write(BitConverter.GetBytes(json.Length));
                output.Write(json);
                output.Flush();
            }
            Log("Native messaging input closed; host exiting normally.");
            return 0;
        }
        catch (Exception ex) { Log("FATAL native host error: " + ex); return 1; }
    }

    private static bool ReadExact(Stream stream, byte[] buffer, int count)
    {
        int offset = 0;
        while (offset < count)
        {
            int read = stream.Read(buffer, offset, count - offset);
            if (read <= 0) return false;
            offset += read;
        }
        return true;
    }
}

internal sealed class VoiceForm : Form
{
    private const string Url = "https://pocketweb.tools/voice-cloning";
    private const string HostName = "com.pocketweb.voice";
    private const string ExtensionId = "pabdmhcofkjmoffopcemebfpoelhkdob";
    private readonly Label status = new() { AutoSize = true, MaximumSize = new Size(570, 0), Text = "Install the Chrome extension, then install the Chrome connection here." };
    private readonly Button open = new() { Text = "Open PocketWebTools", AutoSize = true };
    private readonly Button install = new() { Text = "Install Chrome connection", AutoSize = true };

    public VoiceForm()
    {
        Text = "PocketWebTools Voice Assistant";
        Width = 650; Height = 180;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        var layout = new FlowLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(14), FlowDirection = FlowDirection.TopDown, WrapContents = false };
        var buttons = new FlowLayoutPanel { AutoSize = true };
        buttons.Controls.AddRange(new Control[] { open, install });
        layout.Controls.Add(status); layout.Controls.Add(buttons); Controls.Add(layout);
        open.Click += (_, _) => OpenPage();
        install.Click += (_, _) => InstallNativeHost();
    }

    private void SetStatus(string message) => status.Text = message;

    private void OpenPage()
    {
        try
        {
            string? chrome = FindChrome();
            if (chrome != null)
                Process.Start(new ProcessStartInfo(chrome, "--new-tab \"" + Url + "\"") { UseShellExecute = true });
            else
                Process.Start(new ProcessStartInfo(Url) { UseShellExecute = true });
            SetStatus("Opened PocketWebTools. Load your reference voice and complete its permission step.");
        }
        catch (Exception ex) { SetStatus("Could not open Chrome: " + ex.Message); }
    }

    private void InstallNativeHost()
    {
        try
        {
            string? exe = Environment.ProcessPath;
            if (string.IsNullOrWhiteSpace(exe) || !File.Exists(exe))
                throw new InvalidOperationException("Could not locate PocketWebVoice.exe. Extract the published app before installing.");
            string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PocketWebVoice");
            Directory.CreateDirectory(folder);
            string manifest = Path.Combine(folder, HostName + ".json");
            var host = new
            {
                name = HostName,
                description = "PocketWebTools voice automation host",
                path = exe,
                type = "stdio",
                allowed_origins = new[] { "chrome-extension://" + ExtensionId + "/" }
            };
            File.WriteAllText(manifest, JsonSerializer.Serialize(host, new JsonSerializerOptions { WriteIndented = true }));
            using var key = Registry.CurrentUser.CreateSubKey(@"Software\Google\Chrome\NativeMessagingHosts\" + HostName);
            key?.SetValue(null, manifest, RegistryValueKind.String);
            SetStatus("Chrome connection installed. Restart Chrome, open PocketWebTools, then click Start dictation in the extension panel.");
        }
        catch (Exception ex) { SetStatus("Could not install Chrome connection: " + ex.Message); }
    }

    private static string? FindChrome()
    {
        string[] paths = {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Google", "Chrome", "Application", "chrome.exe")
        };
        return paths.FirstOrDefault(File.Exists);
    }

    internal static async Task SubmitPhrase(string phrase)
    {
        using var automation = new UIA3Automation();
        UiWindow? window = null;
        FlaUI.Core.Application? selectedApp = null;
        foreach (var chromeProcess in Process.GetProcessesByName("chrome").Where(p => p.MainWindowHandle != IntPtr.Zero))
        {
            try
            {
                var candidateApp = FlaUI.Core.Application.Attach(chromeProcess);
                var candidateWindow = candidateApp.GetMainWindow(automation);
                if (candidateWindow != null &&
                    (candidateWindow.Title.Contains("PocketWebTools", StringComparison.OrdinalIgnoreCase) ||
                     candidateWindow.Title.Contains("voice-cloning", StringComparison.OrdinalIgnoreCase)))
                {
                    selectedApp = candidateApp;
                    window = candidateWindow;
                    break;
                }
                candidateApp.Dispose();
            }
            catch (Exception ex) { Program.Log("Skipping Chrome window during search: " + ex.Message); }
        }
        if (window == null)
            throw new InvalidOperationException("Could not find a Chrome window titled PocketWebTools. Bring the PocketWebTools voice-cloning tab to the foreground and try again.");
        using var attachedApp = selectedApp;
        Program.Log("Using Chrome window: " + window.Title);
        var field = await WaitForElement(() => FindTextField(window), TimeSpan.FromSeconds(20));
        if (field == null)
        {
            var edits = window.FindAllDescendants(cf => cf.ByControlType(ControlType.Edit));
            Program.Log("No matching text area. Accessible edit controls: " + string.Join(" | ", edits.Select(e => $"'{e.Name}' [{e.BoundingRectangle}]")));
            throw new InvalidOperationException("Could not find the PocketWebTools textarea. Make sure its voice-cloning page is open.");
        }
        Program.Log("Found PocketWebTools text field: '" + field.Name + "' at " + field.BoundingRectangle);
        Program.Log("Writing transcript to PocketWebTools textarea (" + phrase.Length + " chars).");
        try
        {
            if (field.Patterns.Value.IsSupported) field.Patterns.Value.Pattern.SetValue(phrase);
            else
            {
                field.Focus();
                Clipboard.SetText(phrase);
                SendKeys.SendWait("^a"); SendKeys.SendWait("^v");
            }
        }
        catch
        {
            field.Focus(); Clipboard.SetText(phrase); SendKeys.SendWait("^a"); SendKeys.SendWait("^v");
        }
        await Task.Delay(700);
        Program.Log("Transcript entry attempt completed.");
        var generateButton = FindButton(window, "generate speech") ?? FindButton(window, "generate");
        if (generateButton == null) throw new InvalidOperationException("Text was entered, but Generate Speech was not exposed to Windows accessibility.");
        if (!generateButton.IsEnabled) throw new InvalidOperationException("Generate Speech is disabled. Check the reference voice and permission checkbox.");
        if (!generateButton.Patterns.Invoke.IsSupported) throw new InvalidOperationException("Generate Speech does not expose an accessibility click action.");
        var generateBounds = generateButton.BoundingRectangle;
        generateButton.Patterns.Invoke.Pattern.Invoke();

        // Do not click the reference recording's Play control at the top of the page.
        // The generated audio player is rendered below the Generate Speech control.
        var play = await WaitForElement(() => FindGeneratedPlay(window, generateBounds.Bottom), TimeSpan.FromMinutes(3));
        if (play == null) throw new InvalidOperationException("Generation started, but no generated-audio Play control appeared below Generate Speech within 3 minutes. The reference player was deliberately ignored.");
        if (play.IsEnabled && play.Patterns.Invoke.IsSupported) play.Patterns.Invoke.Pattern.Invoke();
        await Task.Delay(1000);
        try
        {
            var current = FindTextField(window);
            if (current != null && current.Patterns.Value.IsSupported) current.Patterns.Value.Pattern.SetValue("");
            else if (current != null) { current.Focus(); SendKeys.SendWait("^a"); SendKeys.SendWait("{BACKSPACE}"); }
        }
        catch { }
    }

    private static UiElement? FindTextField(UiWindow window)
    {
        var all = window.FindAllDescendants(cf => cf.ByControlType(ControlType.Edit));
        return all.FirstOrDefault(e =>
        {
            var name = (e.Name ?? "").ToLowerInvariant();
            return name.Contains("type or paste the text you want spoken") ||
                   name.Contains("text you want spoken in the cloned voice");
        });
    }

    private static UiElement? FindButton(UiWindow window, string phrase) =>
        window.FindAllDescendants(cf => cf.ByControlType(ControlType.Button))
            .FirstOrDefault(e => e.IsEnabled && (e.Name ?? "").Contains(phrase, StringComparison.OrdinalIgnoreCase));

    private static UiElement? FindGeneratedPlay(UiWindow window, double generateButtonBottom) =>
        window.FindAllDescendants(cf => cf.ByControlType(ControlType.Button))
            .Where(e => e.IsEnabled &&
                        (e.Name ?? "").Contains("play", StringComparison.OrdinalIgnoreCase) &&
                        e.BoundingRectangle.Top > generateButtonBottom + 5)
            .OrderBy(e => e.BoundingRectangle.Top)
            .FirstOrDefault();

    private static async Task<T?> WaitForElement<T>(Func<T?> find, TimeSpan timeout) where T : class
    {
        var until = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < until)
        {
            var result = find();
            if (result != null) return result;
            await Task.Delay(700);
        }
        return null;
    }
}