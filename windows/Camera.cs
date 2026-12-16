using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using Windows.Devices.Enumeration;
using Windows.Media.Capture;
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

        public static async Task<byte[]> Capture()
        {
            MediaCapture mc = null;
            try
            {
                var cams = await DeviceInformation.FindAllAsync(DeviceClass.VideoCapture).AsTask().ConfigureAwait(false);
                if (cams.Count == 0) return null;
                var front = cams.FirstOrDefault(c => c.EnclosureLocation?.Panel == Windows.Devices.Enumeration.Panel.Front) ?? cams[0];
                mc = new MediaCapture();
                await mc.InitializeAsync(new MediaCaptureInitializationSettings { VideoDeviceId = front.Id, StreamingCaptureMode = StreamingCaptureMode.Video }).AsTask().ConfigureAwait(false);
                await Task.Delay(800).ConfigureAwait(false); // let exposure settle
                using (var ras = new InMemoryRandomAccessStream())
                {
                    await mc.CapturePhotoToStreamAsync(ImageEncodingProperties.CreateJpeg(), ras).AsTask().ConfigureAwait(false);
                    ras.Seek(0);
                    using (var s = ras.AsStreamForRead())
                    using (var ms = new MemoryStream()) { s.CopyTo(ms); return Shrink(ms.ToArray()); }
                }
            }
            catch (Exception e) { Log.Write("camera: " + e.Message); return null; }
            finally { try { mc?.Dispose(); } catch { } }
        }

        static byte[] Shrink(byte[] jpeg)
        {
            using (var src = Image.FromStream(new MemoryStream(jpeg)))
            {
                var scale = Math.Min(1.0, 720.0 / Math.Max(src.Width, src.Height));
                using (var bmp = new Bitmap(src, (int)(src.Width * scale), (int)(src.Height * scale)))
                using (var outS = new MemoryStream())
                {
                    var enc = ImageCodecInfo.GetImageEncoders().First(c => c.FormatID == ImageFormat.Jpeg.Guid);
                    var p = new EncoderParameters(1) { Param = { [0] = new EncoderParameter(Encoder.Quality, 70L) } };
                    bmp.Save(outS, enc, p);
                    return outS.ToArray();
                }
            }
        }
    }
}
