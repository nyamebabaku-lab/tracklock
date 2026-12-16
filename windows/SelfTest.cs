using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;

namespace TrackLock
{
    /// <summary>"TrackLockPro.exe --selftest out.json": harmless checks (no install, no camera photo, no sound, no lock).</summary>
    static class SelfTest
    {
        public static void Run(string outFile)
        {
            var r = new Dictionary<string, object> { ["version"] = Program.Version, ["admin"] = Installer.IsAdmin(), ["machine_uid"] = Config.MachineUid(), ["model"] = Ui.Model() };
            Task.Run(async () =>
            {
                try { var f = await Locator.Windows(20); r["windows_location"] = f == null ? "not available" : $"{f.Lat:F3},{f.Lng:F3} ±{f.Acc:F0} m ({f.Source})"; } catch (Exception e) { r["windows_location"] = "error " + e.Message; }
                try { var f = await Locator.ByIp(); r["ip_location"] = f == null ? "failed" : $"{f.Lat:F2},{f.Lng:F2}"; } catch (Exception e) { r["ip_location"] = "error " + e.Message; }
                try { r["camera_present"] = await Camera.Available(); } catch (Exception e) { r["camera_present"] = "error " + e.Message; }
                try { r["volume"] = Volume.Get()?.ToString("0.00") ?? "unknown"; } catch (Exception e) { r["volume"] = "error " + e.Message; }
                try { await Api.Rpc(BuildInfo.Url, BuildInfo.Anon, "tracklock_report", new { p_key = new string('0', 64) }); r["server"] = "unexpected ok"; }
                catch (Api.ApiError e) { r["server"] = e.UnknownDevice ? "reachable (fake key refused as expected)" : "error " + e.Message; }
                catch (Exception e) { r["server"] = "offline " + e.GetBaseException().Message; }
                r["session_id"] = System.Diagnostics.Process.GetCurrentProcess().SessionId;
                r["active_console_session"] = Session.ActiveId;
                r["battery_percent"] = System.Windows.Forms.SystemInformation.PowerStatus.BatteryLifePercent;
            }).Wait();
            File.WriteAllText(outFile ?? "tracklock-selftest.json", J.Str(r));
        }
    }
}
