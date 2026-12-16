using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace TrackLock
{
    /// <summary>
    /// "TrackLockPro.exe --session": runs as the signed-in user (started and kept alive by the SYSTEM service).
    /// Shows the tray icon and does what needs the user's desktop: lock screen, alarm sound, webcam photo,
    /// precise Windows location. It follows state.json and reports back through the inbox folder.
    /// </summary>
    class SessionHelper : ApplicationContext
    {
        [DllImport("user32.dll")] static extern bool LockWorkStation();

        readonly NotifyIcon tray;
        readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 1000 };
        readonly List<LockForm> forms = new List<LockForm>();
        string doneLocate = "", donePhoto = "";
        DateTime lastFix = DateTime.MinValue, lastReport = DateTime.MinValue;
        bool locationOk, cameraOk, busyFix;

        public static void Run()
        {
            var sid = (uint)Process.GetCurrentProcess().SessionId;
            using (var m = new Mutex(true, Session.MutexName(sid), out var first))
            {
                if (!first) return;
                Application.EnableVisualStyles();
                Application.Run(new SessionHelper());
            }
        }

        SessionHelper()
        {
            tray = new NotifyIcon
            {
                Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath),
                Text = "Protected by TrackLock Pro",
                Visible = true,
                ContextMenuStrip = new ContextMenuStrip(),
            };
            tray.ContextMenuStrip.Items.Add("TrackLock Pro status…", null, (s, e) => Process.Start(Application.ExecutablePath));
            timer.Tick += (s, e) => { try { Tick(); } catch (Exception ex) { Log.Write("helper: " + ex.Message); } };
            timer.Start();
            Task.Run(async () => cameraOk = await Camera.Available());
        }

        void Tick()
        {
            if (!File.Exists(Paths.State)) { if (!File.Exists(Paths.Config)) ExitThread(); return; } // uninstalled
            Dictionary<string, object> st;
            try { st = J.Obj(File.ReadAllText(Paths.State)); } catch { return; }

            // Lock screen
            if (st.B("locked") && forms.Count == 0)
            {
                LockWorkStation(); // Windows password too; our screen is waiting after sign-in
                var screens = Screen.AllScreens;
                foreach (var sc in screens) { var f = new LockForm(sc, st.S_("message"), st.S_("phone"), sc.Primary || screens.Length == 1); forms.Add(f); f.Show(); }
            }
            else if (!st.B("locked") && forms.Count > 0)
            {
                foreach (var f in forms) { f.AllowClose = true; f.Close(); }
                forms.Clear();
            }

            // Alarm
            if (st.L("alarm_until") > DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()) { if (!Alarm.Playing) Alarm.Start(); else Alarm.Hold(); }
            else if (Alarm.Playing) Alarm.Stop();

            // Locate now / regular location
            var req = st.S_("locate_req");
            var interval = Math.Max(20, (int)st.L("interval_s", 300));
            if (!busyFix && ((req != "" && req != doneLocate) || (DateTime.UtcNow - lastFix).TotalSeconds >= interval))
            {
                busyFix = true;
                var r = req != doneLocate ? req : "";
                if (r != "") doneLocate = r;
                lastFix = DateTime.UtcNow;
                Task.Run(async () =>
                {
                    try
                    {
                        var f = await Locator.Windows(30);
                        locationOk = f != null;
                        if (f != null) Write("fix-" + Guid.NewGuid() + ".json", J.Str(new Dictionary<string, object> { ["at"] = J.Iso(f.AtUtc), ["lat"] = f.Lat, ["lng"] = f.Lng, ["acc"] = f.Acc, ["source"] = f.Source, ["req"] = r }));
                    }
                    finally { busyFix = false; }
                });
            }

            // Photo
            var ph = st.S_("photo_req");
            if (ph != "" && ph != donePhoto)
            {
                donePhoto = ph;
                var reason = st.S_("photo_reason", "dashboard");
                Task.Run(async () =>
                {
                    var jpeg = await Camera.Capture();
                    if (jpeg == null) return;
                    var id = Guid.NewGuid().ToString();
                    Write("photo-" + id + ".json", J.Str(new Dictionary<string, object> { ["reason"] = reason, ["req"] = ph }));
                    File.WriteAllBytes(Path.Combine(Paths.Inbox, "photo-" + id + ".jpg"), jpeg);
                });
            }

            if ((DateTime.UtcNow - lastReport).TotalSeconds >= 60)
            {
                lastReport = DateTime.UtcNow;
                Write("helper.json", J.Str(new Dictionary<string, object> { ["location"] = locationOk, ["camera"] = cameraOk, ["at"] = J.Iso(DateTime.UtcNow) }));
                tray.Text = st.B("lost") ? "TrackLock Pro: LOST MODE" : "Protected by TrackLock Pro";
            }
        }

        static void Write(string name, string text)
        {
            try { File.WriteAllText(Path.Combine(Paths.Inbox, name), text); } catch (Exception e) { Log.Write("inbox write: " + e.Message); }
        }

        protected override void ExitThreadCore()
        {
            tray.Visible = false;
            Alarm.Stop();
            base.ExitThreadCore();
        }
    }
}
