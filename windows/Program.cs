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
                    case "--update": // a newer exe run by the owner on an installed laptop
                        if (!Installer.IsAdmin()) { Installer.RelaunchElevated("--update"); return; }
                        Installer.Install();
                        MessageBox.Show("TrackLock Pro was updated to " + Version + ".", "TrackLock Pro");
                        return;
                    case "--uninstall":
                        if (!Installer.IsAdmin()) { Installer.RelaunchElevated("--uninstall"); return; }
                        UninstallForm.Show(); return;
                    case "--selftest": SelfTest.Run(args.Skip(1).FirstOrDefault()); return;
                    case "--version": Console.Write(Version); return; // used by the updater to check a download runs
                    case "--brighten": // test: brighten-filter an existing photo
                        { var src = File.ReadAllBytes(args[1]); File.WriteAllBytes(args[2], Camera.Brighten(src, Camera.Brightness(src))); return; }
                    case "--photo": // test: one webcam photo to a file
                        var jpeg = System.Threading.Tasks.Task.Run(() => Camera.Capture()).Result;
                        if (jpeg != null) File.WriteAllBytes(args.Skip(1).FirstOrDefault() ?? "tracklock-photo.jpg", jpeg);
                        Console.Write(jpeg == null ? "no photo" : $"{jpeg.Length} bytes, brightness {Camera.Brightness(jpeg):F0}");
                        return;
                }
                Application.EnableVisualStyles();
                if (File.Exists(Paths.Config) || File.Exists(Paths.State) || File.Exists(Paths.InstalledExe) || Installer.TaskExists()) { StatusForm.Show(); return; }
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
