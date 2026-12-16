using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Threading;
using Microsoft.Win32;

namespace TrackLock
{
    /// <summary>
    /// The SYSTEM service keeps the session helper ("TrackLockPro.exe --session") running in whoever is signed in to the
    /// console. If someone ends it in Task Manager it is back within seconds. While locked, Task Manager is switched off
    /// for that user.
    /// </summary>
    static class Session
    {
        [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
        [DllImport("wtsapi32.dll", SetLastError = true)] static extern bool WTSQueryUserToken(uint sessionId, out IntPtr token);
        [DllImport("advapi32.dll", SetLastError = true)] static extern bool DuplicateTokenEx(IntPtr existing, uint access, IntPtr attrs, int level, int type, out IntPtr newToken);
        [DllImport("userenv.dll", SetLastError = true)] static extern bool CreateEnvironmentBlock(out IntPtr env, IntPtr token, bool inherit);
        [DllImport("userenv.dll", SetLastError = true)] static extern bool DestroyEnvironmentBlock(IntPtr env);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool CreateProcessAsUser(IntPtr token, string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct STARTUPINFO
        {
            public int cb; public string lpReserved, lpDesktop, lpTitle;
            public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
            public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
        }
        [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

        public static uint ActiveId => WTSGetActiveConsoleSessionId();

        /// <summary>Name of the per-session mutex the helper holds while running.</summary>
        public static string MutexName(uint sessionId) => @"Global\TrackLockSession-" + sessionId;

        public static bool HelperRunning(uint sessionId)
        {
            try { using (Mutex.OpenExisting(MutexName(sessionId))) return true; } catch { return false; }
        }

        /// <summary>SID of the signed-in console user, or null when nobody is signed in.</summary>
        public static string UserSid(uint sessionId)
        {
            if (!WTSQueryUserToken(sessionId, out var t)) return null;
            try { using (var id = new WindowsIdentity(t)) return id.User?.Value; } finally { CloseHandle(t); }
        }

        /// <summary>Starts the helper in the console session as the signed-in user. False when nobody is signed in.</summary>
        public static bool StartHelper(uint sessionId, string exe)
        {
            if (!WTSQueryUserToken(sessionId, out var userToken)) return false;
            IntPtr primary = IntPtr.Zero, env = IntPtr.Zero;
            try
            {
                if (!DuplicateTokenEx(userToken, 0x10000000 /*MAXIMUM_ALLOWED*/, IntPtr.Zero, 2 /*Impersonation*/, 1 /*Primary*/, out primary)) return false;
                CreateEnvironmentBlock(out env, primary, false);
                var si = new STARTUPINFO { cb = Marshal.SizeOf(typeof(STARTUPINFO)), lpDesktop = @"winsta0\default" };
                const uint CREATE_UNICODE_ENVIRONMENT = 0x400, CREATE_NO_WINDOW = 0x08000000;
                var ok = CreateProcessAsUser(primary, exe, "\"" + exe + "\" --session", IntPtr.Zero, IntPtr.Zero, false,
                    CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW, env, System.IO.Path.GetDirectoryName(exe), ref si, out var pi);
                if (ok) { CloseHandle(pi.hThread); CloseHandle(pi.hProcess); }
                else Log.Write("CreateProcessAsUser failed " + Marshal.GetLastWin32Error());
                return ok;
            }
            finally
            {
                if (env != IntPtr.Zero) DestroyEnvironmentBlock(env);
                if (primary != IntPtr.Zero) CloseHandle(primary);
                CloseHandle(userToken);
            }
        }

        /// <summary>Task Manager off/on for that user (HKEY_USERS\SID\…\Policies\System\DisableTaskMgr).</summary>
        public static void TaskManager(string sid, bool disabled)
        {
            if (string.IsNullOrEmpty(sid)) return;
            try
            {
                using (var k = Registry.Users.CreateSubKey(sid + @"\Software\Microsoft\Windows\CurrentVersion\Policies\System"))
                {
                    if (disabled) k.SetValue("DisableTaskMgr", 1, RegistryValueKind.DWord);
                    else k.DeleteValue("DisableTaskMgr", false);
                }
            }
            catch (Exception e) { Log.Write("taskmgr: " + e.Message); }
        }

        public static void KillHelpers()
        {
            foreach (var p in Process.GetProcessesByName("TrackLockPro"))
                try { if (p.Id != Process.GetCurrentProcess().Id) p.Kill(); } catch { }
        }
    }
}
