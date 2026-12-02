using System.Diagnostics;
using System.IO;
using System.Windows.Forms;
namespace NaturalReaderVoiceLauncher;
internal static class Program {
 [STAThread] private static void Main() {
  ApplicationConfiguration.Initialize();
  using var form = new LauncherForm();
  Application.Run(form);
 }
}
internal sealed class LauncherForm : Form {
 private readonly Label status = new() { Dock=DockStyle.Fill, TextAlign=ContentAlignment.MiddleCenter, Text="Open NaturalReader. The extension handles dictation and playback." };
 public LauncherForm() {
  Text="NaturalReader Voice Loop"; Width=460; Height=175; StartPosition=FormStartPosition.CenterScreen;
  var launch=new Button { Text="Open NaturalReader in Chrome", Dock=DockStyle.Top, Height=42 };
  launch.Click += (_,_) => OpenNaturalReader();
  Controls.Add(status); Controls.Add(launch);
 }
 private void OpenNaturalReader() {
  const string url="https://www.naturalreaders.com/online/";
  try {
   string? chrome=FindChrome();
   if(chrome is null) { Process.Start(new ProcessStartInfo(url){UseShellExecute=true}); status.Text="Opened in your default browser. Install the extension in Chrome for the dictation loop."; return; }
   const string flags="--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";
   Process.Start(new ProcessStartInfo(chrome){UseShellExecute=false,Arguments=$"{flags} \"{url}\""});
   status.Text="NaturalReader opened. Start dictation in the extension; it sends Spacebar to the background tab without focusing Chrome.";
  } catch(Exception ex) { status.Text="Could not launch Chrome: "+ex.Message; }
 }
 private static string? FindChrome() {
  string local=Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
  string pf=Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
  string pf86=Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
  string[] paths={Path.Combine(pf,"Google","Chrome","Application","chrome.exe"),Path.Combine(pf86,"Google","Chrome","Application","chrome.exe"),Path.Combine(local,"Google","Chrome","Application","chrome.exe")};
  return paths.FirstOrDefault(File.Exists);
 }
}