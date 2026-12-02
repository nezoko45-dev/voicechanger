using System.Diagnostics;
using System.Speech.Recognition;
using System.Windows.Forms;
using FlaUI.Core;
using UiWindow = FlaUI.Core.AutomationElements.Window;
using UiElement = FlaUI.Core.AutomationElements.AutomationElement;
using UiButton = FlaUI.Core.AutomationElements.Button;
using FlaUI.Core.Definitions;
using FlaUI.Core.Tools;
using FlaUI.UIA3;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        System.Windows.Forms.Application.Run(new VoiceForm());
    }
}

internal sealed class VoiceForm : Form
{
    private const string Url = "https://pocketweb.tools/voice-cloning";
    private readonly Label status = new() { AutoSize = true, Text = "Ready. Open PocketWebTools, load your reference voice, then Start." };
    private readonly Button start = new() { Text = "Start listening", AutoSize = true };
    private readonly Button stop = new() { Text = "Stop", AutoSize = true, Enabled = false };
    private readonly Button open = new() { Text = "Open PocketWebTools", AutoSize = true };
    private SpeechRecognitionEngine? recognizer;
    private int busy;

    public VoiceForm()
    {
        Text = "PocketWebTools Voice Assistant";
        Width = 620; Height = 155;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        var layout = new FlowLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(14), FlowDirection = FlowDirection.TopDown, WrapContents = false };
        var buttons = new FlowLayoutPanel { AutoSize = true };
        buttons.Controls.AddRange(new Control[] { open, start, stop });
        layout.Controls.Add(status); layout.Controls.Add(buttons); Controls.Add(layout);
        open.Click += (_, _) => OpenPage();
        start.Click += (_, _) => StartListening();
        stop.Click += (_, _) => StopListening();
        FormClosed += (_, _) => { try { recognizer?.RecognizeAsyncCancel(); recognizer?.Dispose(); } catch { } };
    }

    private void SetStatus(string message)
    {
        if (IsDisposed) return;
        if (InvokeRequired) BeginInvoke(() => status.Text = message);
        else status.Text = message;
    }

    private void OpenPage()
    {
        try
        {
            var chrome = FindChrome();
            if (chrome != null)
                Process.Start(new ProcessStartInfo(chrome, "--new-tab \"" + Url + "\"") { UseShellExecute = true });
            else
                Process.Start(new ProcessStartInfo(Url) { UseShellExecute = true });
            SetStatus("Opened PocketWebTools. Load your reference voice and confirm permission first.");
        }
        catch (Exception ex) { SetStatus("Could not open Chrome: " + ex.Message); }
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

    private void StartListening()
    {
        try
        {
            recognizer = new SpeechRecognitionEngine();
            recognizer.SetInputToDefaultAudioDevice();
            recognizer.LoadGrammar(new DictationGrammar());
            recognizer.SpeechRecognized += (_, e) =>
            {
                var phrase = e.Result.Text?.Trim();
                if (string.IsNullOrWhiteSpace(phrase) || e.Result.Confidence < 0.55f || Interlocked.Exchange(ref busy, 1) == 1) return;
                SetStatus("Heard: " + phrase + " — entering text…");
                _ = Task.Run(async () =>
                {
                    try { await SubmitPhrase(phrase); }
                    catch (Exception ex) { SetStatus("Automation failed: " + ex.Message); }
                    finally { Interlocked.Exchange(ref busy, 0); SetStatus("Listening for the next phrase."); }
                });
            };
            recognizer.RecognizeCompleted += (_, e) => { if (e.Error != null) SetStatus("Speech recognition stopped: " + e.Error.Message); };
            recognizer.RecognizeAsync(RecognizeMode.Multiple);
            start.Enabled = false; stop.Enabled = true;
            SetStatus("Listening. Speak a sentence when ready.");
        }
        catch (Exception ex) { SetStatus("Microphone/Windows speech recognition unavailable: " + ex.Message); }
    }

    private void StopListening()
    {
        try { recognizer?.RecognizeAsyncCancel(); recognizer?.Dispose(); } catch { }
        recognizer = null; start.Enabled = true; stop.Enabled = false;
        SetStatus("Stopped.");
    }

    private static async Task SubmitPhrase(string phrase)
    {
        using var automation = new UIA3Automation();
        var chromeProcess = Process.GetProcessesByName("chrome").FirstOrDefault(p => p.MainWindowHandle != IntPtr.Zero);
        if (chromeProcess == null) throw new InvalidOperationException("Chrome window not found. Open PocketWebTools first.");
        using var app = FlaUI.Core.Application.Attach(chromeProcess);
        var window = app.GetMainWindow(automation) ?? throw new InvalidOperationException("Could not inspect the Chrome window. Enable Chrome accessibility by opening the page normally.");
        var field = await WaitForElement(() => FindTextField(window), TimeSpan.FromSeconds(20));
        if (field == null) throw new InvalidOperationException("Voice Cloning text field not found. Click the PocketWebTools tab and make sure the page has finished loading.");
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
        await Task.Delay(500);
        var button = FindButton(window, "generate speech") ?? FindButton(window, "generate");
        if (button == null) throw new InvalidOperationException("Text was entered, but the Generate Speech button was not found or exposed to Windows accessibility.");
        if (button.IsEnabled == false) throw new InvalidOperationException("Generate Speech is disabled. Check the reference voice and permission checkbox.");
        if (button.Patterns.Invoke.IsSupported) button.Patterns.Invoke.Pattern.Invoke();
        else throw new InvalidOperationException("Generate Speech button does not expose an Invoke action.");
        var play = await WaitForElement(() => FindButton(window, "play"), TimeSpan.FromMinutes(3));
        if (play == null) throw new InvalidOperationException("Generation was started, but no accessible Play control appeared within 3 minutes.");
        if (play.IsEnabled && play.Patterns.Invoke.IsSupported) play.Patterns.Invoke.Pattern.Invoke();
        await Task.Delay(1000);
        try
        {
            var currentField = FindTextField(window);
            if (currentField != null && currentField.Patterns.Value.IsSupported) currentField.Patterns.Value.Pattern.SetValue("");
            else if (currentField != null) { currentField.Focus(); SendKeys.SendWait("^a"); SendKeys.SendWait("{BACKSPACE}"); }
        }
        catch { }
    }

    private static UiElement? FindTextField(UiWindow window)
    {
        var all = window.FindAllDescendants(cf => cf.ByControlType(ControlType.Edit));
        return all.FirstOrDefault(e =>
        {
            var name = (e.Name ?? "").ToLowerInvariant();
            return name.Contains("text you want spoken") || name.Contains("type or paste") || name.Contains("cloned voice");
        }) ?? all.FirstOrDefault(e => e.IsEnabled);
    }

    private static UiElement? FindButton(UiWindow window, string phrase)
    {
        return window.FindAllDescendants(cf => cf.ByControlType(ControlType.Button))
            .Where(e => e.IsEnabled && (e.Name ?? "").Contains(phrase, StringComparison.OrdinalIgnoreCase))
            .FirstOrDefault();
    }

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
