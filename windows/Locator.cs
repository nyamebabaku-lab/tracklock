using System;
using System.Threading.Tasks;
using Windows.Devices.Geolocation;

namespace TrackLock
{
    class Fix
    {
        public double Lat, Lng, Acc;
        public DateTime AtUtc;
        public string Source;
    }

    /// <summary>Windows location (Wi-Fi based, often within 20–100 m), else the internet address (city level).</summary>
    static class Locator
    {
        public static async Task<Fix> Windows(int timeoutS = 30)
        {
            try
            {
                var access = await Geolocator.RequestAccessAsync().AsTask().ConfigureAwait(false);
                if (access != GeolocationAccessStatus.Allowed) return null;
                var g = new Geolocator { DesiredAccuracy = PositionAccuracy.High };
                var p = await g.GetGeopositionAsync(TimeSpan.FromMinutes(1), TimeSpan.FromSeconds(timeoutS)).AsTask().ConfigureAwait(false);
                var c = p.Coordinate;
                return new Fix { Lat = c.Point.Position.Latitude, Lng = c.Point.Position.Longitude, Acc = c.Accuracy, AtUtc = c.Timestamp.UtcDateTime, Source = c.PositionSource == PositionSource.Satellite ? "gps" : "wifi" };
            }
            catch (Exception e) { Log.Write("windows location: " + e.Message); return null; }
        }

        /// <summary>City-level position from the public IP (ipwho.is). Used only when Windows location isn't available.</summary>
        public static async Task<Fix> ByIp()
        {
            try
            {
                var d = J.Obj(await Api.Get("https://ipwho.is/?fields=success,latitude,longitude,city,country").ConfigureAwait(false));
                if (!d.B("success")) return null;
                return new Fix { Lat = d.D("latitude"), Lng = d.D("longitude"), Acc = 5000, AtUtc = DateTime.UtcNow, Source = "ip" };
            }
            catch (Exception e) { Log.Write("ip location: " + e.Message); return null; }
        }
    }
}
