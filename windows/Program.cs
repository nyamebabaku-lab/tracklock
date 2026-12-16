using System;
using System.IO;
using System.Linq;
using System.Windows.Forms;

namespace TrackLock
{
    static class Program
    {
        public const string Version = BuildInfo.Version;

        [STAThread]
        static void Main(string[] args)
        {
            var mode = args.FirstOrDefault() ?? "";
            try
            {
                switch (mode)
                {
                    case "--system": SystemAgent.Run(); return;
                    case "--session": SessionHelper.Run(); return;
                    case "--uninstall":
                        if (!Installer.IsAdmin()) { Installer.RelaunchElevated("--uninstall"); return; }
                        UninstallForm.Show(); return;
                    case "--selftest": SelfTest.Run(args.Skip(1).FirstOrDefault()); return;
                }
                Application.EnableVisualStyles();
                if (File.Exists(Paths.Config) || Installer.TaskExists()) { StatusForm.Show(); return; }
                if (!Installer.IsAdmin()) { Installer.RelaunchElevated(""); return; }
                SetupForm.Show();
            }
            catch (Exception e)
            {
                Log.Write("fatal " + mode + ": " + e);
                if (mode == "" || mode == "--uninstall") MessageBox.Show(e.Message, "TrackLock Pro");
            }
        }
    }
}
