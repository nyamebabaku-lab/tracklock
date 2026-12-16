using System;
using System.Collections.Generic;
using System.Diagnostics.Eventing.Reader;
using System.IO;
using System.Linq;
using System.Net.NetworkInformation;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace TrackLock
{
    /// <summary>
    /// "TrackLockPro.exe --system": started by the "TrackLock Pro" scheduled task as SYSTEM at start-up (also at the
    /// sign-in screen, before anyone signs in). Records locations into the offline queue, uploads when online, runs the
    /// dashboard's commands, watches for wrong Windows passwords and keeps the session helper alive.
    /// </summary>
    class SystemAgent
    {
        Config cfg;
        readonly object gate = new object();
        // What the helper should show; written to state.json.
        bool locked; string lockMsg = "", lockPhone = ""; long alarmUntil; string locateReq = "", photoReq = "", photoReason = "";
        readonly Dictionary<string, DateTime> locateDeadline = new Dictionary<string, DateTime>();
        DateTime lastFix = DateTime.MinValue, lastSync = DateTime.MinValue, lastHelperCheck = DateTime.MinValue;
        bool helperLocation, helperCamera, systemLocation;
        int wrongWindows, wrongPin; DateTime wrongWindowsStart, wrongPinStart;
        string lockedSid;
        volatile bool syncing, kick;
        DateTime lastSyncOk = DateTime.MinValue;
        DateTime nextUpdateCheck = DateTime.UtcNow.AddMinutes(3);

        public static void Run()
        {
            using (var single = new Mutex(true, string.IsNullOrEmpty(Paths.TestData) ? @"Global\TrackLockSystemAgent" : @"Global\TrackLockSystemAgentTest", out var first))
            {
                if (!first) return;
                Paths.Prepare();
                new SystemAgent().Loop();
            }
        }

        void Loop()
        {
            Log.Write("system agent " + Program.Version + " started");
            cfg = Config.Load();
            if (cfg == null) { Log.Write("not set up"); return; }
            LoadState();
            WatchWrongPasswords();
            Updater.CleanOld();
            while (true)
            {
                try { Tick(); } catch (Exception e) { Log.Write("tick: " + e); }
                Thread.Sleep(2000);
            }
        }

        void Tick()
        {
            ReadInbox();
            var now = DateTime.UtcNow;
            if ((now - lastHelperCheck).TotalSeconds >= 5) { lastHelperCheck = now; KeepHelper(); }

            // Locate requests that the helper didn't answer in time → Windows location as SYSTEM, else internet address.
            foreach (var id in locateDeadline.Where(kv => kv.Value < now).Select(kv => kv.Key).ToList())
            {
                locateDeadline.Remove(id);
                var cmd = id;
                Task.Run(async () =>
                {
                    var f = await Locator.Windows(20) ?? await Locator.ByIp();
                    if (f != null) { AddFix(f, "locate"); Ack(cmd, "done", new Dictionary<string, object> { ["lat"] = f.Lat, ["lng"] = f.Lng, ["acc"] = f.Acc, ["source"] = f.Source }); }
                    else Ack(cmd, "failed", new Dictionary<string, object> { ["error"] = "No location available" });
                    lock (gate) { if (locateReq == cmd) { locateReq = ""; WriteState(); } }
                    kick = true;
                });
            }

            // No fix from the helper for a whole interval (nobody signed in, or location off) → fill the gap ourselves.
            if ((now - lastFix).TotalSeconds > cfg.IntervalS + 60)
            {
                lastFix = now; // don't start two at once
                Task.Run(async () =>
                {
                    var f = await Locator.Windows(25);
                    systemLocation = f != null;
                    f = f ?? await Locator.ByIp();
                    if (f != null) AddFix(f, null);
                });
            }

            if (now >= nextUpdateCheck)
            {
                nextUpdateCheck = now.AddHours(6);
                Task.Run(async () => { try { await Updater.Check(); } catch (Exception e) { Log.Write("update check: " + e.GetBaseException().Message); } });
            }

            var syncEvery = cfg.Lost ? 20 : 60;
            if ((kick || (now - lastSync).TotalSeconds >= syncEvery) && !syncing)
            {
                kick = false; lastSync = now; syncing = true;
                Task.Run(async () => { try { await Sync(); } finally { syncing = false; } });
            }
        }

        // ---------- session helper ----------
        void KeepHelper()
        {
            var sid = Session.ActiveId;
            if (sid == 0xFFFFFFFF) return;
            var user = Session.UserSid(sid);
            if (user != null && !Session.HelperRunning(sid)) Session.StartHelper(sid, Paths.InstalledExe);
            // Task Manager off while locked, for whoever is at the keyboard.
            lock (gate)
            {
                if (locked && user != null && user != lockedSid) { Session.TaskManager(lockedSid, false); Session.TaskManager(user, true); lockedSid = user; }
                if (!locked && lockedSid != null) { Session.TaskManager(lockedSid, false); lockedSid = null; }
            }
        }

        void ReadInbox()
        {
            foreach (var f in Directory.GetFiles(Paths.Inbox))
            {
                var name = Path.GetFileName(f);
                try
                {
                    if (name.StartsWith("fix-") && name.EndsWith(".json"))
                    {
                        var d = J.Obj(File.ReadAllText(f));
                        var fix = new Fix { Lat = d.D("lat"), Lng = d.D("lng"), Acc = d.D("acc"), AtUtc = DateTime.Parse(d.S_("at")).ToUniversalTime(), Source = d.S_("source", "wifi") };
                        var req = d.S_("req");
                        if (!double.IsNaN(fix.Lat) && Math.Abs(fix.Lat) <= 90 && Math.Abs(fix.Lng) <= 180)
                        {
                            AddFix(fix, req != "" ? "locate" : null);
                            if (req != "" && locateDeadline.Remove(req))
                            {
                                Ack(req, "done", new Dictionary<string, object> { ["lat"] = fix.Lat, ["lng"] = fix.Lng, ["acc"] = fix.Acc, ["source"] = fix.Source });
                                lock (gate) { if (locateReq == req) { locateReq = ""; WriteState(); } }
                                kick = true;
                            }
                        }
                        File.Delete(f);
                    }
                    else if (name.StartsWith("photo-") && name.EndsWith(".jpg"))
                    {
                        if ((DateTime.UtcNow - File.GetLastWriteTimeUtc(f)).TotalSeconds < 2) continue; // still being written
                        var meta = Path.ChangeExtension(f, ".json");
                        var d = File.Exists(meta) ? J.Obj(File.ReadAllText(meta)) : new Dictionary<string, object>();
                        var id = Guid.NewGuid().ToString();
                        var bytes = File.ReadAllBytes(f);
                        if (bytes.Length > 10 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes.Length < 400_000) SavePhoto(id, bytes, d.S_("reason", "dashboard"));
                        File.Delete(f); if (File.Exists(meta)) File.Delete(meta);
                        var req = d.S_("req");
                        lock (gate) { if (req != "" && photoReq == req) { photoReq = ""; WriteState(); } }
                        kick = true;
                    }
                    else if (name.StartsWith("pin-"))
                    {
                        var pin = File.ReadAllText(f).Trim();
                        File.Delete(f);
                        PinAttempt(pin);
                    }
                    else if (name == "helper.json")
                    {
                        var d = J.Obj(File.ReadAllText(f));
                        helperLocation = d.B("location"); helperCamera = d.B("camera");
                    }
                    else if ((DateTime.UtcNow - File.GetLastWriteTimeUtc(f)).TotalMinutes > 10) File.Delete(f); // junk
                }
                catch (IOException) { /* being written: next tick */ }
                catch (Exception e) { Log.Write("inbox " + name + ": " + e.Message); try { File.Delete(f); } catch { } }
            }
        }

        void AddFix(Fix f, string sourceOverride)
        {
            lastFix = DateTime.UtcNow;
            Queue.AddPoint(f.AtUtc > DateTime.UtcNow.AddMinutes(5) ? DateTime.UtcNow : f.AtUtc, f.Lat, f.Lng, f.Acc, sourceOverride ?? f.Source, Battery());
        }

        void SavePhoto(string id, byte[] jpeg, string reason)
        {
            File.WriteAllBytes(Path.Combine(Queue.Photos, id + ".jpg"), jpeg);
            File.WriteAllText(Path.Combine(Queue.Photos, id + ".json"), J.Str(new Dictionary<string, object> { ["at"] = J.Iso(DateTime.UtcNow), ["reason"] = reason }));
        }

        /// <summary>A photo of whoever is at the laptop: by the helper in the signed-in session, else directly.</summary>
        void RequestPhoto(string reason)
        {
            var sid = Session.ActiveId;
            if (sid != 0xFFFFFFFF && Session.HelperRunning(sid))
            {
                lock (gate) { photoReq = Guid.NewGuid().ToString(); photoReason = reason; WriteState(); }
                return;
            }
            Task.Run(async () =>
            {
                var jpeg = await Camera.Capture();
                if (jpeg != null) { SavePhoto(Guid.NewGuid().ToString(), jpeg, reason); kick = true; }
            });
        }

        void PinAttempt(string pin)
        {
            var now = DateTime.UtcNow;
            if ((now - wrongPinStart).TotalHours >= 1) { wrongPin = 0; wrongPinStart = now; }
            if (wrongPin >= 10) return; // too many guesses: ignore for an hour
            if (cfg.PinOk(pin))
            {
                wrongPin = 0;
                lock (gate) { locked = false; alarmUntil = 0; WriteState(); }
                kick = true;
                return;
            }
            wrongPin++;
            if (wrongPin == 2 || wrongPin % 3 == 0)
            {
                Queue.AddEvent("wrong_pin", new Dictionary<string, object> { ["via"] = "lock_screen", ["tries"] = wrongPin.ToString() });
                RequestPhoto("wrong_pin");
                kick = true;
            }
        }

        /// <summary>Windows Security log event 4625 = failed sign-in (wrong password at the sign-in or lock screen).</summary>
        void WatchWrongPasswords()
        {
            try
            {
                var q = new EventLogQuery("Security", PathType.LogName, "*[System[(EventID=4625)]]");
                var w = new EventLogWatcher(q);
                w.EventRecordWritten += (s, e) =>
                {
                    var now = DateTime.UtcNow;
                    if ((now - wrongWindowsStart).TotalMinutes >= 30) { wrongWindows = 0; wrongWindowsStart = now; }
                    wrongWindows++;
                    if (wrongWindows == 2 || wrongWindows % 3 == 0)
                    {
                        Queue.AddEvent("wrong_screen_password", new Dictionary<string, object> { ["tries"] = wrongWindows.ToString() });
                        RequestPhoto("wrong_password");
                        kick = true;
                    }
                };
                w.Enabled = true;
            }
            catch (Exception e) { Log.Write("security log: " + e.Message); }
        }

        // ---------- state.json (read by the helper) ----------
        void LoadState()
        {
            try
            {
                var d = J.Obj(File.Exists(Paths.State) ? File.ReadAllText(Paths.State) : "{}");
                locked = d.B("locked"); lockMsg = d.S_("message", cfg.LockMessage); lockPhone = d.S_("phone", cfg.Phone); alarmUntil = d.L("alarm_until");
            }
            catch { }
            WriteState();
        }

        void WriteState()
        {
            var d = new Dictionary<string, object>
            {
                ["locked"] = locked, ["message"] = lockMsg, ["phone"] = lockPhone, ["alarm_until"] = alarmUntil,
                ["locate_req"] = locateReq, ["photo_req"] = photoReq, ["photo_reason"] = photoReason,
                ["interval_s"] = cfg.IntervalS, ["name"] = cfg.Name, ["lost"] = cfg.Lost, ["updated"] = J.Iso(DateTime.UtcNow),
                ["last_sync"] = lastSyncOk == DateTime.MinValue ? "" : J.Iso(lastSyncOk),
            };
            try { Paths.WriteAtomic(Paths.State, J.Str(d)); Paths.ReadableByUsers(Paths.State); } catch (Exception e) { Log.Write("state: " + e.Message); }
        }

        // ---------- sync ----------
        string AcksFile => Path.Combine(Paths.Queue, "acks.jsonl");

        void Ack(string id, string status, Dictionary<string, object> result)
        {
            lock (gate) File.AppendAllText(AcksFile, J.Str(new Dictionary<string, object> { ["id"] = id, ["status"] = status, ["result"] = result ?? new Dictionary<string, object>() }) + "\n");
            kick = true;
        }

        async Task Sync()
        {
            try
            {
                // 1. command results
                string[] acks;
                lock (gate) acks = File.Exists(AcksFile) ? File.ReadAllLines(AcksFile).Where(l => l.Trim() != "").ToArray() : new string[0];
                int done = 0;
                foreach (var line in acks)
                {
                    var a = J.Obj(line);
                    try { await Api.Device(cfg, "tracklock_ack", new Dictionary<string, object> { ["p_command"] = a.S_("id"), ["p_status"] = a.S_("status"), ["p_result"] = a.O("result") }); }
                    catch (Api.ApiError) { /* refused: drop */ }
                    done++;
                }
                if (done > 0) lock (gate) { var rest = File.ReadAllLines(AcksFile).Skip(done).ToArray(); File.WriteAllLines(AcksFile, rest); }

                // 2. alerts
                var ev = Queue.Take(true, 100, out var evCount);
                if (ev.Count > 0) { await Api.Device(cfg, "tracklock_events_upload", new Dictionary<string, object> { ["p_events"] = ev }); Queue.Drop(true, evCount); }

                // 3. photos (3 per sync)
                foreach (var jpg in Directory.GetFiles(Queue.Photos, "*.jpg").OrderBy(File.GetCreationTimeUtc).Take(3))
                {
                    var meta = Path.ChangeExtension(jpg, ".json");
                    var d = File.Exists(meta) ? J.Obj(File.ReadAllText(meta)) : new Dictionary<string, object>();
                    try
                    {
                        await Api.Device(cfg, "tracklock_photo_upload", new Dictionary<string, object>
                        {
                            ["p_id"] = Path.GetFileNameWithoutExtension(jpg), ["p_at"] = d.S_("at", J.Iso(DateTime.UtcNow)), ["p_reason"] = d.S_("reason"),
                            ["p_lat"] = null, ["p_lng"] = null, ["p_jpeg_b64"] = Convert.ToBase64String(File.ReadAllBytes(jpg)),
                        });
                    }
                    catch (Api.ApiError e) when (!e.UnknownDevice) { Log.Write("photo refused: " + e.Message); }
                    File.Delete(jpg); if (File.Exists(meta)) File.Delete(meta);
                }

                // 4. locations + status → settings + commands
                for (int round = 0; round < 10; round++)
                {
                    var pts = Queue.Take(false, 300, out var n);
                    var res = J.Obj(await Api.Device(cfg, "tracklock_report", new Dictionary<string, object> { ["p_points"] = pts, ["p_status"] = Status() }));
                    Queue.Drop(false, n);
                    Apply(res);
                    if (pts.Count < 300) break;
                }
                lastSyncOk = DateTime.UtcNow;
                lock (gate) WriteState();
            }
            catch (Api.ApiError e) { Log.Write("sync refused: " + e.Message); }
            catch (Exception e) { Log.Write("sync offline: " + e.GetBaseException().Message); }
        }

        Dictionary<string, object> Status()
        {
            var sid = Session.ActiveId;
            var user = sid == 0xFFFFFFFF ? null : Session.UserSid(sid);
            var s = new Dictionary<string, object>
            {
                ["charging"] = SystemInformation.PowerStatus.PowerLineStatus == PowerLineStatus.Online,
                ["network"] = Network(), ["locked"] = locked, ["alarm"] = alarmUntil > Now(), ["version"] = Program.Version,
                ["perms"] = new Dictionary<string, object>
                {
                    ["location"] = helperLocation || systemLocation,
                    ["camera"] = helperCamera,
                    ["signed_in"] = user != null,
                    ["helper"] = user != null && Session.HelperRunning(sid),
                },
            };
            var b = Battery();
            if (b >= 0) s["battery"] = b;
            return s;
        }

        void Apply(Dictionary<string, object> r)
        {
            var lost = r.B("lost_mode");
            var iv = (int)r.L("interval_s", 300);
            var changed = lost != cfg.Lost || iv != cfg.IntervalS || r.S_("lock_message", cfg.LockMessage) != cfg.LockMessage || r.S_("contact_phone", cfg.Phone) != cfg.Phone;
            cfg.Lost = lost; cfg.IntervalS = iv; cfg.LockMessage = r.S_("lock_message", cfg.LockMessage); cfg.Phone = r.S_("contact_phone", cfg.Phone);
            if (changed) { cfg.Save(); lock (gate) WriteState(); }
            foreach (var c in r.A("commands")) Run(c);
        }

        void Run(Dictionary<string, object> c)
        {
            var id = c.S_("id"); var kind = c.S_("kind"); var p = c.O("payload") ?? new Dictionary<string, object>();
            var signedIn = Session.ActiveId != 0xFFFFFFFF && Session.UserSid(Session.ActiveId) != null;
            lock (gate)
            {
                switch (kind)
                {
                    case "locate":
                        locateReq = id; locateDeadline[id] = DateTime.UtcNow.AddSeconds(signedIn ? 40 : 1); WriteState(); return; // acked when the fix arrives
                    case "lock":
                        locked = true; lockMsg = p.S_("message", cfg.LockMessage); lockPhone = p.S_("phone", cfg.Phone); WriteState();
                        Ack(id, "done", new Dictionary<string, object> { ["signed_in"] = signedIn, ["note"] = signedIn ? "Lock screen shown" : "Nobody signed in: Windows sign-in screen is already locked; TrackLock lock appears at the next sign-in" });
                        return;
                    case "unlock": locked = false; alarmUntil = 0; WriteState(); Ack(id, "done", null); return;
                    case "alarm":
                        alarmUntil = Now() + Math.Max(10, Math.Min(p.L("seconds", 120), 600)) * 1000; WriteState();
                        Ack(id, signedIn ? "done" : "failed", signedIn ? null : new Dictionary<string, object> { ["error"] = "Nobody is signed in to Windows, so sound can't play yet. It plays at the next sign-in if still within 10 minutes." });
                        return;
                    case "stop_alarm": alarmUntil = 0; WriteState(); Ack(id, "done", null); return;
                    case "photo": RequestPhoto("dashboard"); Ack(id, "done", null); return;
                    case "lost_on": case "lost_off": Ack(id, "done", null); return;
                    default: Ack(id, "failed", new Dictionary<string, object> { ["error"] = "Not supported on Windows" }); return;
                }
            }
        }

        static long Now() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

        static int Battery()
        {
            var p = SystemInformation.PowerStatus;
            if (p.BatteryChargeStatus.HasFlag(BatteryChargeStatus.NoSystemBattery) || p.BatteryLifePercent > 1) return -1;
            return (int)Math.Round(p.BatteryLifePercent * 100);
        }

        static string Network()
        {
            try
            {
                var up = NetworkInterface.GetAllNetworkInterfaces().Where(n => n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType != NetworkInterfaceType.Loopback).ToList();
                if (up.Any(n => n.NetworkInterfaceType == NetworkInterfaceType.Wireless80211)) return "wifi";
                if (up.Any(n => n.NetworkInterfaceType == NetworkInterfaceType.Ethernet)) return "ethernet";
                return up.Count > 0 ? "other" : "none";
            }
            catch { return "unknown"; }
        }
    }
}
