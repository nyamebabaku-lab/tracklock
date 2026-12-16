using System;
using System.Diagnostics;
using System.IO;
using System.Security.Principal;
using System.Text;

namespace TrackLock
{
    /// <summary>
    /// Copies the app to C:\Program Files\TrackLock Pro and registers the "TrackLock Pro" scheduled task:
    /// runs as SYSTEM at start-up (before anyone signs in), restarts itself if it stops, and a 5-minute watchdog trigger
    /// starts it again if it was ended. No entry in "Apps & features"; removal needs the owner PIN.
    /// </summary>
    static class Installer
    {
        public const string TaskName = "TrackLock Pro";

        public static bool IsAdmin() { using (var id = WindowsIdentity.GetCurrent()) return new WindowsPrincipal(id).IsInRole(WindowsBuiltInRole.Administrator); }

        public static bool RelaunchElevated(string args)
        {
            try { Process.Start(new ProcessStartInfo(System.Windows.Forms.Application.ExecutablePath, args) { Verb = "runas", UseShellExecute = true }); return true; }
            catch { return false; } // the user said No to the admin prompt
        }

        public static void Install()
        {
            Directory.CreateDirectory(Paths.InstallDir);
            var me = System.Windows.Forms.Application.ExecutablePath;
            if (!string.Equals(Path.GetFullPath(me), Path.GetFullPath(Paths.InstalledExe), StringComparison.OrdinalIgnoreCase))
            {
                Run("schtasks", "/End /TN \"" + TaskName + "\"", ignore: true);
                Session.KillHelpers();
                System.Threading.Thread.Sleep(800);
                File.Copy(me, Paths.InstalledExe, true);
                if (File.Exists(me + ".config")) File.Copy(me + ".config", Paths.InstalledExe + ".config", true);
            }
            var xml = Path.Combine(Path.GetTempPath(), "tracklock-task.xml");
            File.WriteAllText(xml, TaskXml(), Encoding.Unicode);
            Run("schtasks", "/Create /TN \"" + TaskName + "\" /XML \"" + xml + "\" /F");
            File.Delete(xml);
            Run("schtasks", "/Run /TN \"" + TaskName + "\"");
        }

        public static void Uninstall()
        {
            Run("schtasks", "/End /TN \"" + TaskName + "\"", ignore: true);
            Run("schtasks", "/Delete /TN \"" + TaskName + "\" /F", ignore: true);
            Session.KillHelpers();
            try { Directory.Delete(Paths.Data, true); } catch (Exception e) { Log.Write("uninstall data: " + e.Message); }
            // The running exe may be the installed one: delete the folder a moment after we exit.
            Process.Start(new ProcessStartInfo("cmd.exe", "/c timeout /t 3 /nobreak >nul & rmdir /s /q \"" + Paths.InstallDir + "\"") { CreateNoWindow = true, UseShellExecute = false });
        }

        public static bool TaskExists() => Run("schtasks", "/Query /TN \"" + TaskName + "\"", ignore: true) == 0;

        static int Run(string exe, string args, bool ignore = false)
        {
            var p = Process.Start(new ProcessStartInfo(exe, args) { CreateNoWindow = true, UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true });
            var err = p.StandardError.ReadToEnd();
            p.WaitForExit();
            if (p.ExitCode != 0 && !ignore) throw new Exception(exe + " " + args + ": " + err);
            return p.ExitCode;
        }

        static string TaskXml() => $@"<?xml version=""1.0"" encoding=""UTF-16""?>
<Task version=""1.4"" xmlns=""http://schemas.microsoft.com/windows/2004/02/mit/task"">
  <RegistrationInfo><Description>TrackLock Pro: keeps this laptop findable and lockable by its owner.</Description></RegistrationInfo>
  <Triggers>
    <BootTrigger><Enabled>true</Enabled></BootTrigger>
    <TimeTrigger>
      <Repetition><Interval>PT5M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>
      <StartBoundary>2026-01-01T00:00:00</StartBoundary><Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals><Principal id=""Author""><UserId>S-1-5-18</UserId><RunLevel>HighestAvailable</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>false</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>true</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
  </Settings>
  <Actions Context=""Author""><Exec><Command>""{Paths.InstalledExe}""</Command><Arguments>--system</Arguments></Exec></Actions>
</Task>";
    }
}
