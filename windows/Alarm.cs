using System;
using System.IO;
using System.Media;
using System.Runtime.InteropServices;

namespace TrackLock
{
    /// <summary>Loud siren: unmutes the speakers, keeps the volume at 100%, plays a two-tone siren on a loop.</summary>
    static class Alarm
    {
        static SoundPlayer player;
        static float? savedVolume;
        public static bool Playing => player != null;

        public static void Start()
        {
            if (player != null) { Volume.Max(); return; }
            savedVolume = Volume.Get();
            Volume.Max();
            player = new SoundPlayer(new MemoryStream(Siren()));
            try { player.PlayLooping(); } catch (Exception e) { Log.Write("alarm: " + e.Message); }
        }

        /// <summary>Called every second while ringing: undoes anyone turning the volume down or muting.</summary>
        public static void Hold() { if (player != null) Volume.Max(); }

        public static void Stop()
        {
            if (player == null) return;
            try { player.Stop(); player.Dispose(); } catch { }
            player = null;
            if (savedVolume.HasValue) Volume.Set(savedVolume.Value);
            savedVolume = null;
        }

        /// <summary>4 s of 16-bit mono PCM: alternating 960/770 Hz, like a police siren.</summary>
        static byte[] Siren()
        {
            const int rate = 22050, seconds = 4;
            var n = rate * seconds;
            using (var ms = new MemoryStream())
            using (var w = new BinaryWriter(ms))
            {
                w.Write(new[] { 'R', 'I', 'F', 'F' }); w.Write(36 + n * 2); w.Write(new[] { 'W', 'A', 'V', 'E' });
                w.Write(new[] { 'f', 'm', 't', ' ' }); w.Write(16); w.Write((short)1); w.Write((short)1); w.Write(rate); w.Write(rate * 2); w.Write((short)2); w.Write((short)16);
                w.Write(new[] { 'd', 'a', 't', 'a' }); w.Write(n * 2);
                double phase = 0;
                for (int i = 0; i < n; i++)
                {
                    var f = (i / (rate / 2)) % 2 == 0 ? 960.0 : 770.0;
                    phase += 2 * Math.PI * f / rate;
                    w.Write((short)(Math.Sin(phase) * 32000));
                }
                w.Flush();
                return ms.ToArray();
            }
        }
    }

    /// <summary>Master volume through Windows Core Audio (IAudioEndpointVolume).</summary>
    static class Volume
    {
        [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }
        [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDeviceEnumerator { int NotImpl1(); [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice); }
        [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDevice { [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface); }
        [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioEndpointVolume
        {
            int RegisterControlChangeNotify(IntPtr p); int UnregisterControlChangeNotify(IntPtr p); int GetChannelCount(out int c);
            int SetMasterVolumeLevel(float level, Guid ctx); int SetMasterVolumeLevelScalar(float level, Guid ctx);
            int GetMasterVolumeLevel(out float level); int GetMasterVolumeLevelScalar(out float level);
            int SetChannelVolumeLevel(uint ch, float level, Guid ctx); int SetChannelVolumeLevelScalar(uint ch, float level, Guid ctx);
            int GetChannelVolumeLevel(uint ch, out float level); int GetChannelVolumeLevelScalar(uint ch, out float level);
            int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, Guid ctx); int GetMute(out bool mute);
        }

        static IAudioEndpointVolume Endpoint()
        {
            var e = (IMMDeviceEnumerator)new MMDeviceEnumerator();
            if (e.GetDefaultAudioEndpoint(0 /*render*/, 1 /*multimedia*/, out var dev) != 0) return null;
            var iid = typeof(IAudioEndpointVolume).GUID;
            dev.Activate(ref iid, 23 /*CLSCTX_ALL*/, IntPtr.Zero, out var o);
            return o as IAudioEndpointVolume;
        }

        public static float? Get() { try { var v = Endpoint(); if (v == null) return null; v.GetMasterVolumeLevelScalar(out var l); return l; } catch { return null; } }
        public static void Set(float level) { try { Endpoint()?.SetMasterVolumeLevelScalar(level, Guid.Empty); } catch { } }
        public static void Max() { try { var v = Endpoint(); if (v == null) return; v.SetMute(false, Guid.Empty); v.SetMasterVolumeLevelScalar(1f, Guid.Empty); } catch { } }
    }
}
