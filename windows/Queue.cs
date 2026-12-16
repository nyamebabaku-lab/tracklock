using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace TrackLock
{
    /// <summary>Offline queue in C:\ProgramData\TrackLock\queue: one JSON line per location / alert, photos as files.</summary>
    static class Queue
    {
        static readonly object L = new object();
        static string Points => Path.Combine(Paths.Queue, "points.jsonl");
        static string Events => Path.Combine(Paths.Queue, "events.jsonl");
        public static string Photos => Path.Combine(Paths.Queue, "photos");

        public static void AddPoint(DateTime atUtc, double lat, double lng, double acc, string source, int battery)
        {
            var p = new Dictionary<string, object> { ["id"] = Guid.NewGuid().ToString(), ["at"] = J.Iso(atUtc), ["lat"] = lat, ["lng"] = lng, ["source"] = source };
            if (!double.IsNaN(acc)) p["acc"] = acc;
            if (battery >= 0) p["battery"] = battery;
            Append(Points, J.Str(p), 9000);
        }

        public static void AddEvent(string kind, Dictionary<string, object> detail)
        {
            var e = new Dictionary<string, object> { ["id"] = Guid.NewGuid().ToString(), ["at"] = J.Iso(DateTime.UtcNow), ["kind"] = kind, ["detail"] = detail ?? new Dictionary<string, object>() };
            Append(Events, J.Str(e), 500);
        }

        static void Append(string file, string line, int keep)
        {
            lock (L)
            {
                File.AppendAllText(file, line + "\n");
                var lines = File.ReadAllLines(file);
                if (lines.Length > keep * 1.2) File.WriteAllLines(file, lines.Skip(lines.Length - keep));
            }
        }

        public static List<Dictionary<string, object>> Take(bool events, int max, out int count)
        {
            lock (L)
            {
                var f = events ? Events : Points;
                var list = new List<Dictionary<string, object>>();
                count = 0;
                if (!File.Exists(f)) return list;
                foreach (var line in File.ReadLines(f))
                {
                    if (string.IsNullOrWhiteSpace(line)) { count++; continue; }
                    if (list.Count >= max) break;
                    try { list.Add(J.Obj(line)); } catch { }
                    count++;
                }
                return list;
            }
        }

        public static void Drop(bool events, int count)
        {
            lock (L)
            {
                var f = events ? Events : Points;
                if (!File.Exists(f)) return;
                var rest = File.ReadAllLines(f).Skip(count).ToArray();
                File.WriteAllLines(f, rest);
            }
        }

        public static int PointCount()
        {
            lock (L) return File.Exists(Points) ? File.ReadAllLines(Points).Count(l => l.Trim().Length > 0) : 0;
        }
    }
}
