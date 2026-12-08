using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;
using KitveiHakodesh.Core.Common;
using Microsoft.Web.WebView2.Core;
using KitveiHakodeshLib.Bridge;

namespace KitveiHakodeshLib
{
    /// <summary>
    /// A plain text log of how files open, in logs\pdf-open.log beside the app (portable: nothing
    /// outside the app folder). For finding why a PDF does not open on one machine or build: the host
    /// side (file lookup, every range answered, failures with their stack), the page's own steps
    /// (the page posts 'diagLog'), and the page's console errors / warnings and uncaught errors,
    /// captured through the DevTools protocol so they are visible without opening DevTools.
    /// Never throws: a log must not break the thing it explains.
    /// </summary>
    public static class PdfOpenLog
    {
        private const long MaxBytes = 3L * 1024 * 1024;
        private static readonly object Gate = new object();
        private static string _path;
        private static readonly Dictionary<string, int> Seen = new Dictionary<string, int>();

        public static string Path
        {
            get
            {
                if (_path != null) return _path;
                try { _path = System.IO.Path.Combine(AppRootFolder.Subfolder(AppRootFolder.Logs), "pdf-open.log"); }
                catch { _path = ""; }
                return _path;
            }
        }

        /// <summary>Start of a run: the log is cut when it grew past 3 MB, then a banner line is written.</summary>
        public static void Begin()
        {
            try
            {
                string p = Path;
                if (!string.IsNullOrEmpty(p) && File.Exists(p) && new FileInfo(p).Length > MaxBytes) File.Delete(p);
            }
            catch (Exception swallowed) { HostErrorLog.Report("PdfOpenLog.Begin", swallowed); }
#if DEBUG
            const string config = "Debug";
#else
            const string config = "Release";
#endif
            Log("host", "---- start " + config + " pid " + System.Diagnostics.Process.GetCurrentProcess().Id +
                " exe " + AppDomain.CurrentDomain.BaseDirectory + " os " + Environment.OSVersion.Version +
                " webview2 " + SafeVersion());
        }

        private static string SafeVersion()
        {
            try { return CoreWebView2Environment.GetAvailableBrowserVersionString(); } catch (Exception ex) { return "?" + ex.Message; }
        }

        public static void Log(string topic, string message)
        {
            try
            {
                string p = Path;
                if (string.IsNullOrEmpty(p)) return;
                lock (Gate)
                    File.AppendAllText(p, DateTime.Now.ToString("HH:mm:ss.fff") + "  [" + topic + "] " + message + Environment.NewLine);
            }
            catch (Exception swallowed) { HostErrorLog.Report("PdfOpenLog.Log", swallowed); }
        }

        /// <summary>A startup stage, with the milliseconds since this process started (the speed rig reads these).</summary>
        public static void Startup(string stage)
        {
            double ms;
            try { ms = (DateTime.Now - System.Diagnostics.Process.GetCurrentProcess().StartTime).TotalMilliseconds; }
            catch { ms = -1; }
            Log("startup", stage + " at " + ms.ToString("F0", System.Globalization.CultureInfo.InvariantCulture) + " ms");
        }

        public static void LogException(string topic, string what, Exception ex)
        {
            if (ex == null) return;
            Log(topic, what + " FAILED: " + ex.GetType().Name + " - " + ex.Message + Environment.NewLine + ex.StackTrace);
        }

        /// <summary>One line per distinct message: the first two copies, then one in every fifty.</summary>
        private static void LogCapped(string topic, string message)
        {
            string key = message.Length > 200 ? message.Substring(0, 200) : message;
            int n;
            lock (Gate)
            {
                Seen.TryGetValue(key, out n);
                Seen[key] = ++n;
            }
            if (n <= 2) Log(topic, message);
            else if (n % 50 == 0) Log(topic, "(" + n + " times) " + message);
        }

        /// <summary>
        /// Writes the page's console errors / warnings, uncaught errors and failed loads (CORS,
        /// blocked, not found) of this view to the log. Call once per view, after its core exists.
        /// </summary>
        public static void WatchPage(CoreWebView2 core)
        {
            try
            {
                core.GetDevToolsProtocolEventReceiver("Runtime.consoleAPICalled").DevToolsProtocolEventReceived += (s, e) =>
                {
                    try
                    {
                        using (var doc = JsonDocument.Parse(e.ParameterObjectAsJson))
                        {
                            string type = doc.RootElement.GetProperty("type").GetString();
                            if (type != "error" && type != "warning" && type != "assert") return;
                            var text = new List<string>();
                            foreach (var a in doc.RootElement.GetProperty("args").EnumerateArray())
                            {
                                if (a.TryGetProperty("value", out var v)) text.Add(v.ToString());
                                else if (a.TryGetProperty("description", out var d)) text.Add(d.GetString());
                            }
                            string line = string.Join(" ", text);
                            if (line.Length > 600) line = line.Substring(0, 600) + "...";
                            LogCapped("console." + type, line);
                        }
                    }
                    catch (Exception swallowed) { HostErrorLog.Report("PdfOpenLog.WatchPage", swallowed); }
                };
                core.GetDevToolsProtocolEventReceiver("Runtime.exceptionThrown").DevToolsProtocolEventReceived += (s, e) =>
                {
                    try
                    {
                        using (var doc = JsonDocument.Parse(e.ParameterObjectAsJson))
                        {
                            var d = doc.RootElement.GetProperty("exceptionDetails");
                            string text = d.TryGetProperty("text", out var t) ? t.GetString() : "";
                            if (d.TryGetProperty("exception", out var ex) && ex.TryGetProperty("description", out var desc)) text += " " + desc.GetString();
                            if (text.Length > 800) text = text.Substring(0, 800) + "...";
                            LogCapped("page.uncaught", text);
                        }
                    }
                    catch (Exception swallowed) { HostErrorLog.Report("PdfOpenLog.WatchPage", swallowed); }
                };
                core.GetDevToolsProtocolEventReceiver("Log.entryAdded").DevToolsProtocolEventReceived += (s, e) =>
                {
                    try
                    {
                        using (var doc = JsonDocument.Parse(e.ParameterObjectAsJson))
                        {
                            var en = doc.RootElement.GetProperty("entry");
                            string level = en.GetProperty("level").GetString();
                            if (level != "error" && level != "warning") return;
                            string url = en.TryGetProperty("url", out var u) ? u.GetString() : "";
                            LogCapped("browser." + level, en.GetProperty("source").GetString() + ": " + en.GetProperty("text").GetString() + (url.Length > 0 ? " " + url : ""));
                        }
                    }
                    catch (Exception swallowed) { HostErrorLog.Report("PdfOpenLog.WatchPage", swallowed); }
                };
                // Failed loads with their address (a blocked or missing resource: wasm, fonts, cmaps, the file's ranges).
                var urls = new Dictionary<string, string>();
                core.GetDevToolsProtocolEventReceiver("Network.requestWillBeSent").DevToolsProtocolEventReceived += (s, e) =>
                {
                    try
                    {
                        using (var doc = JsonDocument.Parse(e.ParameterObjectAsJson))
                        {
                            string rid = doc.RootElement.GetProperty("requestId").GetString();
                            string url = doc.RootElement.GetProperty("request").GetProperty("url").GetString();
                            if (url.StartsWith("data:") || url.StartsWith("blob:")) url = url.Substring(0, Math.Min(url.Length, 40));
                            lock (urls) { if (urls.Count > 2000) urls.Clear(); urls[rid] = url; }
                        }
                    }
                    catch (Exception swallowed) { HostErrorLog.Report("PdfOpenLog.WatchPage", swallowed); }
                };
                core.GetDevToolsProtocolEventReceiver("Network.loadingFailed").DevToolsProtocolEventReceived += (s, e) =>
                {
                    try
                    {
                        using (var doc = JsonDocument.Parse(e.ParameterObjectAsJson))
                        {
                            string rid = doc.RootElement.GetProperty("requestId").GetString();
                            string url; lock (urls) { if (!urls.TryGetValue(rid, out url)) url = "?"; }
                            string err = doc.RootElement.GetProperty("errorText").GetString();
                            bool cancelled = doc.RootElement.TryGetProperty("canceled", out var cn) && cn.ValueKind == JsonValueKind.True;
                            string blocked = doc.RootElement.TryGetProperty("blockedReason", out var br) ? br.GetString() : "";
                            if (cancelled && blocked.Length == 0) return; // PDF.js cancels reads it no longer needs
                            LogCapped("network.failed", err + " " + blocked + " " + url);
                        }
                    }
                    catch (Exception swallowed) { HostErrorLog.Report("PdfOpenLog.WatchPage", swallowed); }
                };
                var _ = core.CallDevToolsProtocolMethodAsync("Runtime.enable", "{}");
                var ___ = core.CallDevToolsProtocolMethodAsync("Network.enable", "{}");
                var __ = core.CallDevToolsProtocolMethodAsync("Log.enable", "{}");
            }
            catch (Exception ex) { LogException("host", "WatchPage", ex); }
        }
    }
}
