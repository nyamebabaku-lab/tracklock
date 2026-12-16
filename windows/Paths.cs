using System;
using System.IO;
using System.Security.AccessControl;
using System.Security.Principal;

namespace TrackLock
{
    /// <summary>
    /// C:\ProgramData\TrackLock
    ///   config.json  secret device key + PIN hash: SYSTEM and Administrators only
    ///   state.json   what the session helper should show (locked / alarm / requests): readable by users
    ///   queue\       offline queue (locations, alerts, photos waiting for internet): SYSTEM and Administrators only
    ///   inbox\       session helper → service (location fixes, photos, PIN attempts): users may write
    /// </summary>
    static class Paths
    {
        /// <summary>Test mode only: TRACKLOCK_DATA points everything at a throw-away folder (no permissions changed).</summary>
        public static readonly string TestData = Environment.GetEnvironmentVariable("TRACKLOCK_DATA");
        public static readonly string Data = string.IsNullOrEmpty(TestData) ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "TrackLock") : TestData;
        public static readonly string Config = Path.Combine(Data, "config.json");
        public static readonly string State = Path.Combine(Data, "state.json");
        public static readonly string Queue = Path.Combine(Data, "queue");
        public static readonly string Inbox = Path.Combine(Data, "inbox");
        public static readonly string LogFile = Path.Combine(Data, "tracklock.log");
        public static readonly string InstallDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "TrackLock Pro");
        public static readonly string InstalledExe = Path.Combine(InstallDir, "TrackLockPro.exe");

        static readonly SecurityIdentifier System_ = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
        static readonly SecurityIdentifier Admins = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
        static readonly SecurityIdentifier Users = new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid, null);

        /// <summary>Creates the folders with the right permissions (run elevated or as SYSTEM).</summary>
        public static void Prepare()
        {
            Directory.CreateDirectory(Data);
            Directory.CreateDirectory(Queue);
            Directory.CreateDirectory(Inbox);
            Directory.CreateDirectory(Path.Combine(Queue, "photos"));
            if (!string.IsNullOrEmpty(TestData)) return;
            SetAcl(Data, usersRead: true, usersWrite: false);
            SetAcl(Queue, usersRead: false, usersWrite: false);
            SetAcl(Inbox, usersRead: true, usersWrite: true);
        }

        static void SetAcl(string dir, bool usersRead, bool usersWrite)
        {
            try
            {
                var s = new DirectorySecurity();
                s.SetAccessRuleProtection(true, false); // no inherited entries
                const InheritanceFlags inh = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
                s.AddAccessRule(new FileSystemAccessRule(System_, FileSystemRights.FullControl, inh, PropagationFlags.None, AccessControlType.Allow));
                s.AddAccessRule(new FileSystemAccessRule(Admins, FileSystemRights.FullControl, inh, PropagationFlags.None, AccessControlType.Allow));
                if (usersWrite) s.AddAccessRule(new FileSystemAccessRule(Users, FileSystemRights.Modify, inh, PropagationFlags.None, AccessControlType.Allow));
                else if (usersRead) s.AddAccessRule(new FileSystemAccessRule(Users, FileSystemRights.ReadAndExecute, InheritanceFlags.None, PropagationFlags.None, AccessControlType.Allow));
                Directory.SetAccessControl(dir, s);
            }
            catch (Exception e) { Log.Write("acl " + dir + ": " + e.Message); }
        }

        /// <summary>config.json: no access for ordinary users even though the folder is listable.</summary>
        public static void ProtectFile(string file)
        {
            if (!string.IsNullOrEmpty(TestData)) return;
            try
            {
                var s = new FileSecurity();
                s.SetAccessRuleProtection(true, false);
                s.AddAccessRule(new FileSystemAccessRule(System_, FileSystemRights.FullControl, AccessControlType.Allow));
                s.AddAccessRule(new FileSystemAccessRule(Admins, FileSystemRights.FullControl, AccessControlType.Allow));
                File.SetAccessControl(file, s);
            }
            catch (Exception e) { Log.Write("acl " + file + ": " + e.Message); }
        }

        /// <summary>state.json: everyone may read it.</summary>
        public static void ReadableByUsers(string file)
        {
            try
            {
                var s = File.GetAccessControl(file);
                s.AddAccessRule(new FileSystemAccessRule(Users, FileSystemRights.Read, AccessControlType.Allow));
                File.SetAccessControl(file, s);
            }
            catch { }
        }

        /// <summary>Write via a temp file so readers never see half a file.</summary>
        public static void WriteAtomic(string file, string text)
        {
            var tmp = file + ".tmp";
            File.WriteAllText(tmp, text);
            if (File.Exists(file)) File.Replace(tmp, file, null); else File.Move(tmp, file);
        }
    }

    static class Log
    {
        static readonly object L = new object();
        public static void Write(string msg)
        {
            try
            {
                lock (L)
                {
                    var f = Paths.LogFile;
                    if (File.Exists(f) && new FileInfo(f).Length > 512 * 1024) File.Delete(f);
                    File.AppendAllText(f, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + msg + Environment.NewLine);
                }
            }
            catch { }
        }
    }
}
