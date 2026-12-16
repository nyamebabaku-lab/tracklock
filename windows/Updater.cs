using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Threading.Tasks;

namespace TrackLock
{
    /// <summary>
    /// Self-update (runs inside the SYSTEM service): 3 minutes after start-up and then every 6 hours it reads
    /// version.txt ("1.0.N sha256") from the fixed "windows" GitHub release. If newer, it downloads the exe, checks its
    /// SHA-256 and that it starts (--version), swaps it into Program Files and restarts the scheduled task.
    /// </summary>
    static class Updater
    {
        const string Base = "https://github.com/nyamebabaku-lab/tracklock/releases/download/windows/";

        public static async Task Check()
        {
            if (!string.Equals(Path.GetFullPath(System.Windows.Forms.Application.ExecutablePath), Path.GetFullPath(Paths.InstalledExe), StringComparison.OrdinalIgnoreCase)) return; // test copies never update
            var parts = (await Api.Get(Base + "version.txt").ConfigureAwait(false)).Trim().Split(new[] { ' ', '\t', '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length < 2 || !Version.TryParse(parts[0], out var latest) || latest <= Version.Parse(Program.Version)) return;
            var bytes = await Api.GetBytes(Base + "TrackLockPro-Windows.exe").ConfigureAwait(false);
            string hash;
            using (var sha = SHA256.Create()) hash = BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
            if (hash != parts[1].ToLowerInvariant()) { Log.Write("update " + parts[0] + ": checksum mismatch, skipped"); return; }

            var dir = Path.Combine(Paths.Data, "update");
            Directory.CreateDirectory(dir);
            var tmp = Path.Combine(dir, "TrackLockPro.exe");
            File.WriteAllBytes(tmp, bytes);
            var p = Process.Start(new ProcessStartInfo(tmp, "--version") { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true });
            var said = p.StandardOutput.ReadToEnd().Trim();
            p.WaitForExit(15000);
            if (said != parts[0]) { Log.Write("update " + parts[0] + ": new exe answered '" + said + "', skipped"); return; }

            var old = Paths.InstalledExe + ".old";
            try { if (File.Exists(old)) File.Delete(old); } catch { }
            File.Move(Paths.InstalledExe, old); // allowed while running
            try { File.Copy(tmp, Paths.InstalledExe, true); }
            catch { File.Move(old, Paths.InstalledExe); throw; }
            File.Delete(tmp);
            Log.Write("updated " + Program.Version + " → " + parts[0] + ", restarting");
            Session.KillHelpers();
            Process.Start(new ProcessStartInfo("cmd.exe", "/c timeout /t 5 /nobreak >nul & schtasks /Run /TN \"" + Installer.TaskName + "\"") { CreateNoWindow = true, UseShellExecute = false });
            Environment.Exit(0);
        }

        public static void CleanOld() { try { var o = Paths.InstalledExe + ".old"; if (File.Exists(o)) File.Delete(o); } catch { } }
    }
}
