using System.Diagnostics;
using System.IO;

internal static class Program
{
    private const string TargetUrl = "https://pocketweb.tools/voice-cloning";

    private static int Main()
    {
        string[] chromePaths =
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Google", "Chrome", "Application", "chrome.exe")
        };

        string? chrome = chromePaths.FirstOrDefault(File.Exists);
        try
        {
            if (chrome is not null)
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = chrome,
                    Arguments = $"--new-tab \"{TargetUrl}\"",
                    UseShellExecute = true
                });
                return 0;
            }

            // Fallback to the system browser if Chrome is installed in a custom location.
            Process.Start(new ProcessStartInfo(TargetUrl) { UseShellExecute = true });
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("Could not open PocketWebTools: " + ex.Message);
            Console.Error.WriteLine("Press any key to close.");
            try { Console.ReadKey(); } catch { }
            return 1;
        }
    }
}
