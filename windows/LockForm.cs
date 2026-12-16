using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

namespace TrackLock
{
    /// <summary>
    /// Full-screen "This laptop is locked" window on every monitor, always on top. Closing it, Alt+F4 and Esc do nothing;
    /// the service brings it back if the helper is ended. The PIN goes to the service, which checks it (the PIN itself is
    /// never readable on this laptop) and photographs repeated wrong guesses.
    /// </summary>
    class LockForm : Form
    {
        public bool AllowClose;
        readonly TextBox pin = new TextBox();
        readonly Label err = new Label();
        readonly Timer refocus = new Timer { Interval = 1500 };

        public LockForm(Screen screen, string message, string phone, bool primary)
        {
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Bounds = screen.Bounds;
            TopMost = true;
            ShowInTaskbar = false;
            BackColor = Color.FromArgb(11, 18, 32);
            KeyPreview = true;
            Text = "TrackLock Pro";

            var panel = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 9, BackColor = BackColor };
            panel.RowStyles.Add(new RowStyle(SizeType.Percent, 50));
            for (int i = 0; i < 7; i++) panel.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            panel.RowStyles.Add(new RowStyle(SizeType.Percent, 50));
            Controls.Add(panel);
            Label L(string t, float size, Color c, bool bold = false) => new Label
            {
                Text = t, ForeColor = c, AutoSize = true, Anchor = AnchorStyles.None, TextAlign = ContentAlignment.MiddleCenter,
                Font = new Font("Segoe UI", size, bold ? FontStyle.Bold : FontStyle.Regular), MaximumSize = new Size(Math.Min(900, screen.Bounds.Width - 80), 0), Margin = new Padding(0, 8, 0, 8),
            };
            panel.Controls.Add(L("🔒", 48, Color.White), 0, 1);
            panel.Controls.Add(L("This laptop is locked", 30, Color.White, true), 0, 2);
            panel.Controls.Add(L("Protected by TrackLock Pro · its location is being tracked", 12, Color.FromArgb(252, 165, 165)), 0, 3);
            panel.Controls.Add(L(message, 18, Color.FromArgb(226, 232, 240)), 0, 4);
            if (!string.IsNullOrEmpty(phone)) panel.Controls.Add(L("Owner: " + phone, 22, Color.FromArgb(34, 211, 238), true), 0, 5);
            if (primary)
            {
                var row = new FlowLayoutPanel { AutoSize = true, Anchor = AnchorStyles.None, Margin = new Padding(0, 30, 0, 0), BackColor = BackColor };
                pin.UseSystemPasswordChar = true; pin.Font = new Font("Segoe UI", 18); pin.Width = 220; pin.TextAlign = HorizontalAlignment.Center;
                pin.BackColor = Color.FromArgb(30, 41, 59); pin.ForeColor = Color.White; pin.BorderStyle = BorderStyle.FixedSingle;
                var go = new Button { Text = "Unlock", Font = new Font("Segoe UI", 14, FontStyle.Bold), Height = pin.Height + 4, Width = 140, BackColor = Color.FromArgb(8, 145, 178), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
                go.FlatAppearance.BorderSize = 0;
                go.Click += (s, e) => TryPin();
                pin.KeyDown += (s, e) => { if (e.KeyCode == Keys.Enter) { e.SuppressKeyPress = true; TryPin(); } };
                row.Controls.Add(pin); row.Controls.Add(go);
                panel.Controls.Add(row, 0, 6);
                err.ForeColor = Color.FromArgb(248, 113, 113); err.Font = new Font("Segoe UI", 12); err.AutoSize = true; err.Anchor = AnchorStyles.None;
                panel.Controls.Add(err, 0, 7);
            }
            refocus.Tick += (s, e) => { if (!AllowClose) { TopMost = true; if (primary && Form.ActiveForm == null) Activate(); } };
            refocus.Start();
            Shown += (s, e) => { if (primary) { Activate(); pin.Focus(); } };
        }

        void TryPin()
        {
            var p = pin.Text.Trim();
            pin.Text = "";
            if (p.Length < 4) { err.Text = "Only the owner can unlock this laptop."; return; }
            try { File.WriteAllText(Path.Combine(Paths.Inbox, "pin-" + Guid.NewGuid() + ".txt"), p); } catch { }
            err.Text = "Checking…";
            var t = new Timer { Interval = 5000 };
            t.Tick += (s, e) => { t.Stop(); if (!AllowClose) err.Text = "Wrong PIN."; };
            t.Start();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!AllowClose) { e.Cancel = true; return; }
            refocus.Stop();
            base.OnFormClosing(e);
        }

        protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
        {
            if (keyData == (Keys.Alt | Keys.F4) || keyData == Keys.Escape || keyData == (Keys.Control | Keys.W)) return true;
            return base.ProcessCmdKey(ref msg, keyData);
        }
    }
}
