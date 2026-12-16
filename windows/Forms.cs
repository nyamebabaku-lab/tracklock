using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Management;
using System.Windows.Forms;

namespace TrackLock
{
    static class Ui
    {
        public static readonly Color Bg = Color.FromArgb(11, 18, 32), Card = Color.FromArgb(19, 28, 46), Brand = Color.FromArgb(8, 145, 178), Muted = Color.FromArgb(148, 163, 184);
        public static Label Label(string t, float size = 10, bool bold = false, Color? c = null) => new Label { Text = t, AutoSize = true, ForeColor = c ?? Color.White, Font = new Font("Segoe UI", size, bold ? FontStyle.Bold : FontStyle.Regular), Margin = new Padding(0, 4, 0, 2), MaximumSize = new Size(420, 0) };
        public static TextBox Box(bool password = false) => new TextBox { Width = 420, Font = new Font("Segoe UI", 11), UseSystemPasswordChar = password, BackColor = Card, ForeColor = Color.White, BorderStyle = BorderStyle.FixedSingle };
        public static Button Button(string t, bool primary = true) { var b = new Button { Text = t, Width = 420, Height = 40, FlatStyle = FlatStyle.Flat, BackColor = primary ? Brand : Card, ForeColor = Color.White, Font = new Font("Segoe UI", 11, FontStyle.Bold), Margin = new Padding(0, 12, 0, 0) }; b.FlatAppearance.BorderSize = 0; return b; }
        public static Form Window(string title, out FlowLayoutPanel body)
        {
            var f = new Form { Text = title, BackColor = Bg, ForeColor = Color.White, FormBorderStyle = FormBorderStyle.FixedSingle, MaximizeBox = false, StartPosition = FormStartPosition.CenterScreen, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Padding = new Padding(24), Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) };
            body = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, WrapContents = false };
            f.Controls.Add(body);
            return f;
        }
        public static string Model()
        {
            try
            {
                using (var s = new ManagementObjectSearcher("SELECT Manufacturer, Model FROM Win32_ComputerSystem"))
                    foreach (ManagementObject o in s.Get()) return (o["Manufacturer"] + " " + o["Model"]).Trim();
            }
            catch { }
            return "Windows PC";
        }
    }

    /// <summary>First run (as administrator): sign in, name the laptop, choose the PIN, install.</summary>
    static class SetupForm
    {
        public static void Show()
        {
            var f = Ui.Window("TrackLock Pro: protect this laptop", out var b);
            b.Controls.Add(Ui.Label("Protect this laptop", 16, true));
            b.Controls.Add(Ui.Label("Sign in with the same TrackLock account you use on your phone.", 10, false, Ui.Muted));
            b.Controls.Add(Ui.Label("Email")); var email = Ui.Box(); b.Controls.Add(email);
            b.Controls.Add(Ui.Label("Password")); var pw = Ui.Box(true); b.Controls.Add(pw);
            b.Controls.Add(Ui.Label("Name for this laptop")); var name = Ui.Box(); name.Text = Ui.Model(); b.Controls.Add(name);
            b.Controls.Add(Ui.Label("Number to call if found (shown on the lock screen)")); var phone = Ui.Box(); b.Controls.Add(phone);
            b.Controls.Add(Ui.Label("TrackLock PIN (4–8 digits): unlocks the lock screen and is needed to remove TrackLock")); var pin = Ui.Box(true); b.Controls.Add(pin);
            b.Controls.Add(Ui.Label("PIN again")); var pin2 = Ui.Box(true); b.Controls.Add(pin2);
            var msg = Ui.Label("", 10, false, Color.FromArgb(248, 113, 113)); b.Controls.Add(msg);
            var go = Ui.Button("Protect this laptop"); b.Controls.Add(go);
            go.Click += async (s, e) =>
            {
                msg.Text = "";
                if (!System.Text.RegularExpressions.Regex.IsMatch(pin.Text, @"^\d{4,8}$")) { msg.Text = "PIN must be 4 to 8 digits."; return; }
                if (pin.Text != pin2.Text) { msg.Text = "The two PINs are different."; return; }
                if (name.Text.Trim() == "") { msg.Text = "Give the laptop a name."; return; }
                go.Enabled = false; go.Text = "Setting up…";
                try
                {
                    var jwt = await Api.SignIn(BuildInfo.Url, BuildInfo.Anon, email.Text.Trim().ToLowerInvariant(), pw.Text);
                    var r = J.Obj(await Api.Rpc(BuildInfo.Url, BuildInfo.Anon, "tracklock_enroll", new { p_device_uid = Config.MachineUid(), p_name = name.Text.Trim(), p_platform = "windows", p_model = Ui.Model() }, jwt));
                    if (phone.Text.Trim() != "")
                        await Api.Rpc(BuildInfo.Url, BuildInfo.Anon, "tracklock_update_device", new { p_device = r.S_("device_id"), p_name = name.Text.Trim(), p_lock_message = "This laptop is lost. Please call the owner.", p_contact_phone = phone.Text.Trim() }, jwt);
                    Paths.Prepare();
                    new Config
                    {
                        Url = BuildInfo.Url, Anon = BuildInfo.Anon, DeviceKey = r.S_("device_key"), DeviceId = r.S_("device_id"), Name = name.Text.Trim(),
                        PinHash = Config.Hash(pin.Text), Phone = phone.Text.Trim(), LockMessage = "This laptop is lost. Please call the owner.",
                    }.Save();
                    Installer.Install();
                    MessageBox.Show(f, "This laptop is now protected.\n\nIt shows up on your TrackLock dashboard within a minute. A small shield icon in the taskbar tray means protection is running.\n\nTip: Settings → Privacy & security → Location → turn on Location services and \"Let desktop apps access your location\" for precise locations.", "TrackLock Pro", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    f.Close();
                }
                catch (Exception ex) { msg.Text = ex.GetBaseException().Message.Length > 300 ? ex.GetBaseException().Message.Substring(0, 300) : ex.GetBaseException().Message; go.Enabled = true; go.Text = "Protect this laptop"; }
            };
            Application.Run(f);
        }
    }

    /// <summary>Already installed: status, link to the dashboard, PIN-protected removal.</summary>
    static class StatusForm
    {
        public static void Show()
        {
            var f = Ui.Window("TrackLock Pro", out var b);
            Dictionary<string, object> st = new Dictionary<string, object>();
            try { st = J.Obj(File.ReadAllText(Paths.State)); } catch { }
            b.Controls.Add(Ui.Label(Installer.TaskExists() ? "This laptop is protected" : "Protection is not running", 16, true));
            b.Controls.Add(Ui.Label("Name: " + st.S_("name", "?"), 10, false, Ui.Muted));
            var last = st.S_("last_sync");
            b.Controls.Add(Ui.Label("Last contact with the server: " + (last == "" ? "not yet" : DateTime.Parse(last).ToLocalTime().ToString("g")), 10, false, Ui.Muted));
            if (st.B("lost")) b.Controls.Add(Ui.Label("LOST MODE is on: location every 30 seconds.", 10, true, Color.FromArgb(252, 165, 165)));
            var here = Path.GetFullPath(Application.ExecutablePath);
            if (!string.Equals(here, Path.GetFullPath(Paths.InstalledExe), StringComparison.OrdinalIgnoreCase) && File.Exists(Paths.InstalledExe))
            {
                var installed = FileVersionInfo.GetVersionInfo(Paths.InstalledExe).FileVersion ?? "?";
                b.Controls.Add(Ui.Label("Installed version: " + installed + " · this file: " + Program.Version, 10, false, Ui.Muted));
                var up = Ui.Button("Update to version " + Program.Version);
                up.Click += (s, e) => { if (Installer.RelaunchElevated("--update")) f.Close(); };
                b.Controls.Add(up);
            }
            var open = Ui.Button("Open my TrackLock dashboard");
            open.Click += (s, e) => Process.Start("https://nyamebabaku-lab.github.io/tracklock/");
            b.Controls.Add(open);
            var rm = Ui.Button("Remove TrackLock from this laptop…", false);
            rm.Click += (s, e) => { if (Installer.RelaunchElevated("--uninstall")) f.Close(); };
            b.Controls.Add(rm);
            Application.Run(f);
        }
    }

    /// <summary>Removal (as administrator) — only with the owner PIN.</summary>
    static class UninstallForm
    {
        public static void Show()
        {
            var cfg = Config.Load();
            var f = Ui.Window("Remove TrackLock Pro", out var b);
            b.Controls.Add(Ui.Label("Remove TrackLock Pro", 16, true));
            b.Controls.Add(Ui.Label("This laptop can then no longer be located or locked. Enter the TrackLock PIN.", 10, false, Ui.Muted));
            var pin = Ui.Box(true); b.Controls.Add(pin);
            var msg = Ui.Label("", 10, false, Color.FromArgb(248, 113, 113)); b.Controls.Add(msg);
            var go = Ui.Button("Remove");
            int tries = 0;
            go.Click += (s, e) =>
            {
                if (cfg != null && !cfg.PinOk(pin.Text))
                {
                    tries++; pin.Text = "";
                    msg.Text = tries >= 5 ? "Too many wrong PINs." : "Wrong PIN.";
                    if (tries >= 5) { Queue.AddEvent("wrong_pin", new Dictionary<string, object> { ["via"] = "uninstall", ["tries"] = tries.ToString() }); go.Enabled = false; }
                    return;
                }
                Installer.Uninstall();
                MessageBox.Show(f, "TrackLock Pro was removed. Remove the laptop from your dashboard too if you no longer need it.", "TrackLock Pro");
                f.Close();
            };
            b.Controls.Add(go);
            Application.Run(f);
        }
    }
}
