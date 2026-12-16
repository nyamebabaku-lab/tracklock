using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;

namespace TrackLock
{
    /// <summary>Calls the public.tracklock_* database functions (same ones the Android app uses).</summary>
    static class Api
    {
        static readonly HttpClient Http;
        static Api()
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            Http = new HttpClient { Timeout = TimeSpan.FromSeconds(25) };
            Http.DefaultRequestHeaders.UserAgent.ParseAdd("TrackLockPro-Windows/" + Program.Version);
        }

        public class ApiError : Exception
        {
            public readonly int Code;
            public ApiError(int code, string body) : base(body) { Code = code; }
            public bool UnknownDevice => Message.Contains("unknown device") || Message.Contains("bad device key");
        }

        /// <summary>rpc with the anon key, or with a signed-in user's token (setup).</summary>
        public static async Task<string> Rpc(string url, string anon, string fn, object args, string userJwt = null)
        {
            var req = new HttpRequestMessage(HttpMethod.Post, url.TrimEnd('/') + "/rest/v1/rpc/" + fn)
            {
                Content = new StringContent(J.Str(args), Encoding.UTF8, "application/json"),
            };
            req.Headers.Add("apikey", anon);
            req.Headers.Add("Authorization", "Bearer " + (userJwt ?? anon));
            req.Headers.Add("Content-Profile", "public"); // functions live in the "public" schema
            var res = await Http.SendAsync(req).ConfigureAwait(false);
            var body = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
            if (!res.IsSuccessStatusCode) throw new ApiError((int)res.StatusCode, body);
            return body;
        }

        public static Task<string> Device(Config c, string fn, Dictionary<string, object> args)
        {
            args["p_key"] = c.DeviceKey;
            return Rpc(c.Url, c.Anon, fn, args);
        }

        /// <summary>Owner sign-in (setup only). Returns the access token.</summary>
        public static async Task<string> SignIn(string url, string anon, string email, string password)
        {
            var req = new HttpRequestMessage(HttpMethod.Post, url.TrimEnd('/') + "/auth/v1/token?grant_type=password")
            {
                Content = new StringContent(J.Str(new { email, password }), Encoding.UTF8, "application/json"),
            };
            req.Headers.Add("apikey", anon);
            var res = await Http.SendAsync(req).ConfigureAwait(false);
            var body = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
            if (!res.IsSuccessStatusCode)
                throw new Exception(body.Contains("Invalid login") ? "Wrong email or password." : "Sign-in failed: " + body);
            return J.Obj(body).S_("access_token");
        }

        public static async Task<byte[]> GetBytes(string url)
        {
            var res = await Http.GetAsync(url).ConfigureAwait(false);
            res.EnsureSuccessStatusCode();
            return await res.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
        }

        public static async Task<string> Get(string url)
        {
            var res = await Http.GetAsync(url).ConfigureAwait(false);
            res.EnsureSuccessStatusCode();
            return await res.Content.ReadAsStringAsync().ConfigureAwait(false);
        }
    }
}
