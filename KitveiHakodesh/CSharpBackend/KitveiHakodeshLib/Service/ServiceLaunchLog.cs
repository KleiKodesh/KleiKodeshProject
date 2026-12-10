using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodeshLib.Service
{
    /// <summary>
    /// logs\service-launch.log beside the app: why the host could not reach the KitveiHakodesh
    /// service. Every launcher decision (listening? registered? SCM status and start type, start
    /// errors, elevation result), every spawned copy with its pid and - when it died before
    /// opening its pipe - its exit code, and pipe connect failures with the Windows error.
    /// The service writes its own side (start, mode, why it stopped, crashes) to logs\service.log.
    /// Shared by several host processes (app, Word): opened per line with shared access; each line
    /// carries the pid. Cut when past 2 MB. Never throws: a log must not break what it explains.
    /// </summary>
    public static class ServiceLaunchLog
    {
        private const long MaxBytes = 2L * 1024 * 1024;
        private static readonly object Gate = new object();
        private static readonly Dictionary<string, int> Seen = new Dictionary<string, int>();
        private static string _path;
        private static int _begun;

        private static string LogPath
        {
            get
            {
                if (_path != null) return _path;
                try { _path = Path.Combine(AppRootFolder.Subfolder(AppRootFolder.Logs), "service-launch.log"); }
                catch { _path = ""; }
                return _path;
            }
        }

        public static void Log(string message)
        {
            try
            {
                string p = LogPath;
                if (string.IsNullOrEmpty(p)) return;
                if (Interlocked.Exchange(ref _begun, 1) == 0) Begin(p);
                string line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff") + "  [" + PidAndThread() + "] " + message + Environment.NewLine;
                byte[] bytes = Encoding.UTF8.GetBytes(line);
                lock (Gate)
                {
                    // Several processes append: shared access, retried briefly on a collision.
                    for (int attempt = 0; attempt < 5; attempt++)
                    {
                        try
                        {
                            using (var fs = new FileStream(p, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete))
                                fs.Write(bytes, 0, bytes.Length);
                            return;
                        }
                        catch (IOException) { Thread.Sleep(5); }
                    }
                }
            }
            catch { /* see the class remarks */ }
        }

        public static void Log(string what, Exception ex)
        {
            if (ex == null) { Log(what); return; }
            var sb = new StringBuilder(what).Append(" FAILED: ");
            for (Exception e = ex; e != null; e = e.InnerException)
            {
                sb.Append(e.GetType().Name).Append(": ").Append(e.Message);
                if (e is System.ComponentModel.Win32Exception w) sb.Append(" (win32 ").Append(w.NativeErrorCode).Append(')');
                else if (e.HResult != 0) sb.Append(" (hr 0x").Append(e.HResult.ToString("X8")).Append(')');
                if (e.InnerException != null) sb.Append(" <- ");
            }
            sb.Append(Environment.NewLine).Append(ex.StackTrace);
            Log(sb.ToString());
        }

        /// <summary>One line per distinct message: the first three, then one in every fifty (a dead service fails every request).</summary>
        public static void LogCapped(string message)
        {
            // Keyed without digits (pids, ms, codes vary); cleared past 500 so it never grows unbounded.
            string key = System.Text.RegularExpressions.Regex.Replace(message, "[0-9]+", "#");
            int n;
            lock (Seen)
            {
                if (Seen.Count > 500) Seen.Clear();
                Seen.TryGetValue(key, out n);
                Seen[key] = ++n;
            }
            if (n <= 3) Log(message);
            else if (n % 50 == 0) Log("(" + n + " times) " + message);
        }

        private static void Begin(string p)
        {
            try { if (File.Exists(p) && new FileInfo(p).Length > MaxBytes) File.Delete(p); } catch { }
#if DEBUG
            const string config = "Debug";
#else
            const string config = "Release";
#endif
            string exe;
            try { exe = System.Diagnostics.Process.GetCurrentProcess().MainModule?.FileName; } catch { exe = "?"; }
            Log("---- host start " + config + " exe " + exe + " user " + Environment.UserName +
                " session " + SafeSession() + " os " + Environment.OSVersion.Version);
        }

        private static string SafeSession()
        {
            try { return System.Diagnostics.Process.GetCurrentProcess().SessionId.ToString(); } catch { return "?"; }
        }

        private static string PidAndThread()
        {
            int pid;
            try { pid = System.Diagnostics.Process.GetCurrentProcess().Id; } catch { pid = 0; }
            return "pid " + pid + " t" + Thread.CurrentThread.ManagedThreadId;
        }
    }
}
