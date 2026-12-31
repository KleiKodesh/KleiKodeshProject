using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodeshLib.Common
{
    /// <summary>
    /// The one text file a user attaches to an emailed problem report: versions, then the errors and the last
    /// lines of every recent log in the app's logs\ folder, newest first (pdf-open.log holds the page's console errors and warnings:
    /// PdfOpenLog.WatchPage), without the personal details (ProblemLogMask).
    /// Small enough for one GitHub comment: a log that arrives by email is posted on its issue.
    /// </summary>
    internal static class ProblemLogFile
    {
        private const int MaxAgeDays = 7;
        /// <summary>How much of the end of each log is looked through.</summary>
        private const int MaxBytesPerLog = 256 * 1024;
        /// <summary>
        /// The whole file, in characters. An emailed log is posted as ONE GitHub comment, which takes 65,536, the comment's
        /// own frame included. The Google script that posts it cuts at its MAX_LOG (61,000): change the two together.
        /// </summary>
        internal const int MaxLength = 60000;
        /// <summary>An error's own lines (its stack) after the line that names it.</summary>
        private const int MaxStackLines = 12;

        private static readonly Regex ErrorLine = new Regex(
            @"error|exception|fail|crash|uncaught|unhandled|denied|timed? ?out", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        private static readonly Regex Digits = new Regex(@"[0-9a-f]*\d[0-9a-f]*", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        public static string SuggestedName =>
            HostText.LogFileName + "-" + DateTime.Now.ToString("yyyy-MM-dd-HHmm", CultureInfo.InvariantCulture) + ".txt";

        public static string Build(string appVersion)
        {
            var sb = new StringBuilder();
            sb.AppendLine("Klei Kodesh log"); // the script that posts emailed logs knows the file by this first line
            sb.AppendLine("created: " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss zzz", CultureInfo.InvariantCulture));
            if (!string.IsNullOrWhiteSpace(appVersion)) sb.AppendLine("app version: " + appVersion.Trim());
            sb.AppendLine("Windows: " + WindowsVersion());
            sb.AppendLine("process: " + System.Diagnostics.Process.GetCurrentProcess().ProcessName + ", " + (IntPtr.Size * 8) + "-bit");
            var mask = new ProblemLogMask();
            string head = mask.Apply(sb.ToString());
            var logs = RecentLogs().Select(f => new KeyValuePair<string, string>("===== " + f.Name + " =====", mask.Apply(ReadEnd(f.FullName)))).ToList();

            // The small logs whole; what they leave of the space is shared by the big ones.
            int left = MaxLength - head.Length, waiting = logs.Count;
            var texts = new Dictionary<string, string>();
            foreach (var log in logs.OrderBy(l => l.Value.Length))
            {
                int share = left / waiting-- - log.Key.Length - 3 * Environment.NewLine.Length;
                string text = Shorten(log.Value, share);
                texts[log.Key] = text;
                left -= text.Length + log.Key.Length + 3 * Environment.NewLine.Length;
            }
            return head + string.Concat(logs.Select(l => Environment.NewLine + l.Key + Environment.NewLine + texts[l.Key] + Environment.NewLine));
        }

        /// <summary>
        /// A log cut to <paramref name="max"/> characters: its last lines (up to 40% of the space), then errors from the
        /// latest back, each kind once (lines that differ only in numbers are one kind), with their stack lines.
        /// </summary>
        internal static string Shorten(string text, int max)
        {
            if (text.Length <= max) return text;
            string[] lines = text.Replace("\r\n", "\n").Split('\n');
            var keep = new bool[lines.Length];
            // Room for the "lines left out" notes: one before every kept group.
            int gap = GapNote(lines.Length).Length + Environment.NewLine.Length;
            int left = max - gap;
            int Cost(int i) => lines[i].Length + Environment.NewLine.Length;

            int tail = lines.Length, tailLeft = left * 2 / 5;
            while (tail > 0 && Cost(tail - 1) <= tailLeft) { tail--; keep[tail] = true; tailLeft -= Cost(tail); left -= Cost(tail); }

            var seen = new HashSet<string>();
            for (int i = tail - 1; i >= 0; i--)
            {
                if (keep[i] || IsStackLine(lines[i]) || !ErrorLine.IsMatch(lines[i]) || !seen.Add(Digits.Replace(lines[i], "#"))) continue;
                int end = i + 1;
                while (end < tail && end - i <= MaxStackLines && IsStackLine(lines[end])) end++;
                int cost = gap;
                for (int k = i; k < end; k++) if (!keep[k]) cost += Cost(k);
                if (cost > left) continue;
                for (int k = i; k < end; k++) keep[k] = true;
                left -= cost;
            }

            var sb = new StringBuilder();
            int skipped = 0;
            for (int i = 0; i < lines.Length; i++)
            {
                if (!keep[i]) { skipped++; continue; }
                if (skipped > 0) { sb.AppendLine(GapNote(skipped)); skipped = 0; }
                sb.AppendLine(lines[i]);
            }
            if (skipped > 0) sb.AppendLine(GapNote(skipped));
            return sb.ToString().TrimEnd();
        }

        private static string GapNote(int lines) => "[... " + lines + " lines left out ...]";
        private static bool IsStackLine(string line) => line.StartsWith("   ", StringComparison.Ordinal) || line.StartsWith("\t", StringComparison.Ordinal);

        private static IEnumerable<FileInfo> RecentLogs()
        {
            var folder = new DirectoryInfo(Path.Combine(AppRootFolder.Path, AppRootFolder.Logs));
            if (!folder.Exists) return Enumerable.Empty<FileInfo>();
            DateTime since = DateTime.Now.AddDays(-MaxAgeDays);
            return folder.GetFiles("*.log").Where(f => f.Length > 0 && f.LastWriteTime >= since)
                .OrderByDescending(f => f.LastWriteTimeUtc).ToList();
        }

        /// <summary>The end of a log, read while its writer keeps it open. An unreadable log says so in the file.</summary>
        private static string ReadEnd(string path)
        {
            try
            {
                using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                {
                    long start = Math.Max(0, fs.Length - MaxBytesPerLog);
                    fs.Seek(start, SeekOrigin.Begin);
                    using (var reader = new StreamReader(fs, Encoding.UTF8, true))
                    {
                        if (start > 0) reader.ReadLine(); // the cut line
                        string text = reader.ReadToEnd();
                        return start > 0 ? "[... older lines left out ...]" + Environment.NewLine + text : text;
                    }
                }
            }
            catch (Exception ex) { return "[could not be read: " + ex.Message + "]"; }
        }

        /// <summary>From the registry: Environment.OSVersion lies (6.2) to a net48 process without a manifest.</summary>
        private static string WindowsVersion()
        {
            try
            {
                using (var key = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
                {
                    string product = key?.GetValue("ProductName") as string ?? "Windows";
                    string build = key?.GetValue("CurrentBuildNumber") as string ?? "";
                    // Windows 11 still says "Windows 10" in ProductName; build 22000 is the first Windows 11.
                    if (int.TryParse(build, out int n) && n >= 22000) product = product.Replace("Windows 10", "Windows 11");
                    return product + " " + (key?.GetValue("DisplayVersion") as string) + " (build " + build + "), "
                        + (Environment.Is64BitOperatingSystem ? "64-bit" : "32-bit");
                }
            }
            catch (Exception ex) { return Environment.OSVersion.VersionString + " (" + ex.GetType().Name + ")"; }
        }
    }
}
