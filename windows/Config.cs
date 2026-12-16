using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32;

namespace TrackLock
{
    /// <summary>Saved setup: server, secret device key (encrypted with Windows DPAPI for this machine), PIN hash.</summary>
    class Config
    {
        public string Url, Anon, DeviceKey, DeviceId, Name, PinHash, LockMessage = "This laptop is lost. Please call the owner.", Phone = "";
        public bool Lost;
        public int IntervalS = 300;

        public static string MachineUid()
        {
            try
            {
                using (var k = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64).OpenSubKey(@"SOFTWARE\Microsoft\Cryptography"))
                    return "win-" + k?.GetValue("MachineGuid");
            }
            catch { return "win-" + Environment.MachineName; }
        }

        public static string Hash(string pin) => Sha256("tracklock:" + MachineUid() + ":" + pin);
        public bool PinOk(string pin) => !string.IsNullOrEmpty(PinHash) && PinHash == Hash(pin ?? "");

        public static string Sha256(string s)
        {
            using (var h = SHA256.Create())
            {
                var b = h.ComputeHash(Encoding.UTF8.GetBytes(s));
                var sb = new StringBuilder();
                foreach (var x in b) sb.Append(x.ToString("x2"));
                return sb.ToString();
            }
        }

        public static Config Load()
        {
            if (!File.Exists(Paths.Config)) return null;
            var d = J.Obj(File.ReadAllText(Paths.Config));
            string key = "";
            try { key = Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(d.S_("key_dpapi")), null, DataProtectionScope.LocalMachine)); } catch { }
            if (key == "" && !string.IsNullOrEmpty(Paths.TestData)) key = d.S_("key_plain"); // test mode only
            return new Config
            {
                Url = d.S_("url"), Anon = d.S_("anon"), DeviceKey = key, DeviceId = d.S_("device_id"), Name = d.S_("name"),
                PinHash = d.S_("pin_hash"), LockMessage = d.S_("lock_message", "This laptop is lost. Please call the owner."), Phone = d.S_("phone"),
                Lost = d.B("lost"), IntervalS = (int)d.L("interval_s", 300),
            };
        }

        public void Save()
        {
            var enc = Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(DeviceKey ?? ""), null, DataProtectionScope.LocalMachine));
            var d = new Dictionary<string, object>
            {
                ["url"] = Url, ["anon"] = Anon, ["key_dpapi"] = enc, ["device_id"] = DeviceId, ["name"] = Name, ["pin_hash"] = PinHash,
                ["lock_message"] = LockMessage, ["phone"] = Phone, ["lost"] = Lost, ["interval_s"] = IntervalS,
            };
            Paths.WriteAtomic(Paths.Config, J.Str(d));
            Paths.ProtectFile(Paths.Config);
        }
    }
}
