using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Web.Script.Serialization;

namespace TrackLock
{
    /// <summary>Tiny JSON helpers on top of the JavaScriptSerializer built into .NET Framework.</summary>
    static class J
    {
        static readonly JavaScriptSerializer S = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
        public static string Str(object o) => S.Serialize(o);
        public static Dictionary<string, object> Obj(string json) => string.IsNullOrWhiteSpace(json) ? new Dictionary<string, object>() : S.Deserialize<Dictionary<string, object>>(json);
        public static object Any(string json) => S.DeserializeObject(json);

        public static string S_(this Dictionary<string, object> d, string k, string def = "") => d != null && d.TryGetValue(k, out var v) && v != null ? Convert.ToString(v, CultureInfo.InvariantCulture) : def;
        public static double D(this Dictionary<string, object> d, string k, double def = double.NaN) => d != null && d.TryGetValue(k, out var v) && v != null ? Convert.ToDouble(v, CultureInfo.InvariantCulture) : def;
        public static long L(this Dictionary<string, object> d, string k, long def = 0) => d != null && d.TryGetValue(k, out var v) && v != null ? Convert.ToInt64(v, CultureInfo.InvariantCulture) : def;
        public static bool B(this Dictionary<string, object> d, string k, bool def = false) => d != null && d.TryGetValue(k, out var v) && v is bool b ? b : def;
        public static Dictionary<string, object> O(this Dictionary<string, object> d, string k) => d != null && d.TryGetValue(k, out var v) ? v as Dictionary<string, object> : null;
        public static IEnumerable<Dictionary<string, object>> A(this Dictionary<string, object> d, string k)
        {
            if (d != null && d.TryGetValue(k, out var v) && v is IEnumerable list && !(v is string))
                foreach (var x in list) if (x is Dictionary<string, object> o) yield return o;
        }

        public static string Iso(DateTime utc) => utc.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
    }
}
