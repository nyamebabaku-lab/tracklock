using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using Windows.Devices.Enumeration;
using Windows.Graphics.Imaging;
using Windows.Media.Capture;
using Windows.Media.Capture.Frames;
using Windows.Media.MediaProperties;
using Windows.Storage.Streams;

namespace TrackLock
{
    /// <summary>One webcam photo (front camera on laptops), shrunk to max 720 px, ~70% JPEG (usually 30–80 KB).</summary>
    static class Camera
    {
        public static async Task<bool> Available()
        {
            try { return (await DeviceInformation.FindAllAsync(DeviceClass.VideoCapture).AsTask().ConfigureAwait(false)).Count > 0; }
            catch { return false; }
        }

        /// <summary>
        /// Webcams only adjust exposure while frames are flowing, so a cold single shot is often black.
        /// We stream frames for a couple of seconds first, then take up to 3 shots and keep the brightest.
        /// </summary>
        public static async Task<byte[]> Capture()
        {
            MediaCapture mc = null;
            MediaFrameReader reader = null;
            try
            {
                var cams = await DeviceInformation.FindAllAsync(DeviceClass.VideoCapture).AsTask().ConfigureAwait(false);
                if (cams.Count == 0) return null;
                var front = cams.FirstOrDefault(c => c.EnclosureLocation?.Panel == Windows.Devices.Enumeration.Panel.Front) ?? cams[0];
                mc = new MediaCapture();
                await mc.InitializeAsync(new MediaCaptureInitializationSettings { VideoDeviceId = front.Id, StreamingCaptureMode = StreamingCaptureMode.Video, MemoryPreference = MediaCaptureMemoryPreference.Cpu }).AsTask().ConfigureAwait(false);
                var src = mc.FrameSources.Values.FirstOrDefault(f => f.Info.SourceKind == MediaFrameSourceKind.Color);
                if (src != null)
                {
                    try { reader = await mc.CreateFrameReaderAsync(src).AsTask().ConfigureAwait(false); await reader.StartAsync().AsTask().ConfigureAwait(false); }
                    catch (Exception e) { Log.Write("camera warm-up: " + e.Message); reader = null; }
                }
                await Task.Delay(reader != null ? 2500 : 1500).ConfigureAwait(false);

                byte[] best = null; double bestLight = -1;
                for (int i = 0; i < 3; i++)
                {
                    byte[] shot = null;
                    try
                    {
                        using (var ras = new InMemoryRandomAccessStream())
                        {
                            await mc.CapturePhotoToStreamAsync(ImageEncodingProperties.CreateJpeg(), ras).AsTask().ConfigureAwait(false);
                            ras.Seek(0);
                            using (var s = ras.AsStreamForRead()) using (var ms = new MemoryStream()) { s.CopyTo(ms); shot = ms.ToArray(); }
                        }
                    }
                    catch (Exception e) { Log.Write("camera shot: " + e.Message); shot = await FromReader(reader).ConfigureAwait(false); }
                    if (shot == null) continue;
                    var light = Brightness(shot);
                    if (light > bestLight) { best = shot; bestLight = light; }
                    if (light > 70) break; // well lit
                    await Task.Delay(700).ConfigureAwait(false);
                }
                return best == null ? null : Shrink(best, bestLight < 70);
            }
            catch (Exception e) { Log.Write("camera: " + e.Message); return null; }
            finally
            {
                try { if (reader != null) { await reader.StopAsync().AsTask().ConfigureAwait(false); reader.Dispose(); } } catch { }
                try { mc?.Dispose(); } catch { }
            }
        }

        /// <summary>Fallback when the camera refuses a photo while streaming: encode the latest video frame.</summary>
        static async Task<byte[]> FromReader(MediaFrameReader reader)
        {
            try
            {
                var frame = reader?.TryAcquireLatestFrame();
                var sb = frame?.VideoMediaFrame?.SoftwareBitmap;
                if (sb == null) return null;
                using (var bgra = SoftwareBitmap.Convert(sb, BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied))
                using (var ras = new InMemoryRandomAccessStream())
                {
                    var enc = await BitmapEncoder.CreateAsync(BitmapEncoder.JpegEncoderId, ras).AsTask().ConfigureAwait(false);
                    enc.SetSoftwareBitmap(bgra);
                    await enc.FlushAsync().AsTask().ConfigureAwait(false);
                    ras.Seek(0);
                    using (var s = ras.AsStreamForRead()) using (var ms = new MemoryStream()) { s.CopyTo(ms); return ms.ToArray(); }
                }
            }
            catch (Exception e) { Log.Write("camera frame: " + e.Message); return null; }
        }

        /// <summary>
        /// Dark room → auto-levels: stretch the darkest 1% … brightest 0.5% to the full range, then a mild gamma
        /// (never below 0.55) so a face is recognisable without turning the noise grey. Bright photos are untouched.
        /// </summary>
        public static byte[] Brighten(byte[] jpeg, double light) => light >= 70 ? jpeg : Shrink(jpeg, true);

        static void Levels(Bitmap bmp)
        {
            var rect = new Rectangle(0, 0, bmp.Width, bmp.Height);
            var data = bmp.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format24bppRgb);
            try
            {
                var buf = new byte[data.Stride * data.Height];
                System.Runtime.InteropServices.Marshal.Copy(data.Scan0, buf, 0, buf.Length);
                var hist = new int[256]; long total = 0; double sum = 0;
                for (int y = 0; y < data.Height; y++)
                    for (int x = 0; x < data.Width; x++)
                    {
                        int i = y * data.Stride + x * 3;
                        int l = (int)(0.114 * buf[i] + 0.587 * buf[i + 1] + 0.299 * buf[i + 2]);
                        hist[l]++; total++; sum += l;
                    }
                int lo = 0, hi = 255; long acc = 0;
                for (int v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * 0.01) { lo = v; break; } }
                acc = 0;
                for (int v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= total * 0.005) { hi = v; break; } }
                hi = Math.Max(hi, lo + 40);
                var m = Math.Max(0.02, (sum / total - lo) / (hi - lo));
                var gamma = Math.Max(0.6, Math.Min(1.0, Math.Log(0.38) / Math.Log(m)));
                var lut = new byte[256];
                for (int v = 0; v < 256; v++) lut[v] = (byte)Math.Max(0, Math.Min(255, 255 * Math.Pow(Math.Max(0, v - lo) / (double)(hi - lo), gamma)));
                for (int y = 0; y < data.Height; y++)
                    for (int x = 0; x < data.Width * 3; x++) { int i = y * data.Stride + x; buf[i] = lut[buf[i]]; }
                System.Runtime.InteropServices.Marshal.Copy(buf, 0, data.Scan0, buf.Length);
            }
            finally { bmp.UnlockBits(data); }
        }

        /// <summary>Average brightness 0–255 (sampled).</summary>
        public static double Brightness(byte[] jpeg)
        {
            using (var img = new Bitmap(new MemoryStream(jpeg)))
            {
                double sum = 0; int n = 0;
                for (int y = 0; y < img.Height; y += 8)
                    for (int x = 0; x < img.Width; x += 8) { var c = img.GetPixel(x, y); sum += 0.299 * c.R + 0.587 * c.G + 0.114 * c.B; n++; }
                return n == 0 ? 0 : sum / n;
            }
        }

        /// <summary>Camera image → max 720 px JPEG (~70%), with auto-levels first when the room is dark.</summary>
        static byte[] Shrink(byte[] jpeg, bool brighten = false)
        {
            using (var src = Image.FromStream(new MemoryStream(jpeg)))
            {
                var scale = Math.Min(1.0, 720.0 / Math.Max(src.Width, src.Height));
                using (var bmp = new Bitmap(src, (int)(src.Width * scale), (int)(src.Height * scale)))
                using (var outS = new MemoryStream())
                {
                    if (brighten) { try { Levels(bmp); } catch (Exception e) { Log.Write("brighten: " + e.Message); } }
                    var enc = ImageCodecInfo.GetImageEncoders().First(c => c.FormatID == ImageFormat.Jpeg.Guid);
                    var p = new EncoderParameters(1) { Param = { [0] = new EncoderParameter(Encoder.Quality, 70L) } };
                    bmp.Save(outS, enc, p);
                    return outS.ToArray();
                }
            }
        }
    }
}
