#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;

namespace KitveiHakodesh.Core.Common.BugReport
{
    /// <summary>
    /// The zip a problem report carries: the logs of the last <see cref="MaxAgeDays"/> days, newest
    /// first, the Windows user name and profile path replaced by %USER%, and an info.txt with the
    /// versions. Capped at <see cref="MaxZipBytes"/>: the oldest logs are dropped first, then the
    /// newest one is cut to its latest lines.
    ///
    /// Linked source, compiled into Core and KitveiHakodeshLib (net48: the desktop app and the Word
    /// add-in build reports in their own process, as the user - the service runs as SYSTEM).
    /// </summary>
    public static class BugReportLogZip
    {
        public const int MaxAgeDays = 7;
        public const int MaxZipBytes = 2 * 1024 * 1024;

        /// <summary>A log bigger than this is read from its end only (the latest lines matter).</summary>
        private const int MaxBytesPerFile = 8 * 1024 * 1024;

        private const string UserPlaceholder = "%USER%";

        /// <summary>The app root's logs\ folder, where every host and the service write their logs.</summary>
        public static string AppLogsFolder => Path.Combine(AppRootFolder.Path, AppRootFolder.Logs);

        /// <summary>
        /// Builds the zip: info.txt, the report text (description.txt) and, when
        /// <paramref name="includeLogs"/>, the recent logs from <paramref name="logFolders"/>.
        /// </summary>
        public static byte[] Build(string infoText, string description, IEnumerable<string> logFolders, bool includeLogs)
        {
            var entries = new List<KeyValuePair<string, string>>();
            if (includeLogs)
                foreach (var file in RecentLogFiles(logFolders))
                {
                    string? text = ReadTail(file.FullName);
                    if (text != null) entries.Add(new KeyValuePair<string, string>(EntryName(file), Scrub(text)));
                }

            var fixedEntries = new List<KeyValuePair<string, string>>
            {
                new KeyValuePair<string, string>("info.txt", Scrub(infoText)),
                new KeyValuePair<string, string>("description.txt", description ?? ""),
            };

            // Newest first: the oldest log (the last) is cut to its latest half until small, then dropped, until the zip fits.
            while (true)
            {
                byte[] zip = Zip(fixedEntries, entries);
                if (zip.Length <= MaxZipBytes || entries.Count == 0) return zip;
                int last = entries.Count - 1;
                string oldest = entries[last].Value;
                if (oldest.Length < 64 * 1024) { entries.RemoveAt(last); continue; }
                entries[last] = new KeyValuePair<string, string>(entries[last].Key,
                    CutMarker + Environment.NewLine + oldest.Substring(oldest.Length / 2));
            }
        }

        private const string CutMarker = "[... earlier lines cut to fit the report ...]";

        /// <summary>The Windows version as people say it ("Windows 11 Pro 24H2 (build 26100.2605)"), from the registry:
        /// Environment.OSVersion lies (6.2) to a net48 process without a manifest.</summary>
        public static string WindowsVersion()
        {
            try
            {
#if NET
                if (!OperatingSystem.IsWindows()) return Environment.OSVersion.VersionString;
#endif
                using (var key = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
                {
                    if (key == null) return Environment.OSVersion.VersionString;
                    string product = key.GetValue("ProductName") as string ?? "Windows";
                    string display = key.GetValue("DisplayVersion") as string ?? key.GetValue("ReleaseId") as string ?? "";
                    string build = key.GetValue("CurrentBuildNumber") as string ?? "";
                    object? ubr = key.GetValue("UBR");
                    // Windows 11 still says "Windows 10" in ProductName; build 22000 is the first Windows 11.
                    if (int.TryParse(build, out int buildNo) && buildNo >= 22000)
                        product = product.Replace("Windows 10", "Windows 11");
                    string text = product + (display.Length > 0 ? " " + display : "");
                    if (build.Length > 0) text += " (build " + build + (ubr is int u ? "." + u : "") + ")";
                    return text + (Environment.Is64BitOperatingSystem ? " 64-bit" : " 32-bit");
                }
            }
            catch (Exception ex)
            {
                return Environment.OSVersion.VersionString + " (" + ex.GetType().Name + ")";
            }
        }

        /// <summary>The info.txt body: one "key: value" line each, blanks left out.</summary>
        public static string InfoText(BugReportRequest request, string windowsVersion)
        {
            var sb = new StringBuilder();
            void Line(string key, string value) { if (!string.IsNullOrWhiteSpace(value)) sb.AppendLine(key + ": " + value); }
            Line("source", request.Source);
            Line("app version", request.AppVersion);
            Line("add-in version", request.AddinVersion);
            Line("Windows", windowsVersion);
            Line("Office", request.OfficeVersion);
            Line("process", (IntPtr.Size * 8) + "-bit");
            Line("created", DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss zzz", System.Globalization.CultureInfo.InvariantCulture));
            return sb.ToString();
        }

        /// <summary>Replaces the user's profile path and Windows user name with %USER%.</summary>
        public static string Scrub(string text)
        {
            if (string.IsNullOrEmpty(text)) return text;

            string profile = SafeGet(() => Environment.GetFolderPath(Environment.SpecialFolder.UserProfile)) ?? "";
            if (profile.Length > 3)
            {
                string masked = Path.Combine(Path.GetDirectoryName(profile) ?? "", UserPlaceholder);
                text = ReplaceIgnoreCase(text, profile, masked);
                text = ReplaceIgnoreCase(text, profile.Replace('\\', '/'), masked.Replace('\\', '/'));
            }

            // Any other spelling of the user's folder (8.3 short name, another drive letter, escaped JSON backslashes).
            string user = SafeGet(() => Environment.UserName) ?? "";
            if (user.Length >= 2)
            {
                text = ReplaceIgnoreCase(text, @"\Users\" + user, @"\Users\" + UserPlaceholder);
                text = ReplaceIgnoreCase(text, @"\\Users\\" + user, @"\\Users\\" + UserPlaceholder);
                text = ReplaceIgnoreCase(text, "/Users/" + user, "/Users/" + UserPlaceholder);
                // The bare name as a whole word only ("user" must not eat "UserProfile").
                text = ReplaceIgnoreCase(text, user, UserPlaceholder, wholeWord: true);
            }
            return text;
        }

        private static IEnumerable<FileInfo> RecentLogFiles(IEnumerable<string> folders)
        {
            DateTime since = DateTime.Now.AddDays(-MaxAgeDays);
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var files = new List<FileInfo>();
            foreach (string folder in folders ?? Enumerable.Empty<string>())
            {
                if (string.IsNullOrWhiteSpace(folder)) continue;
                try
                {
                    var dir = new DirectoryInfo(folder);
                    if (!dir.Exists) continue;
                    foreach (var f in dir.EnumerateFiles("*", SearchOption.TopDirectoryOnly))
                    {
                        string ext = f.Extension.ToLowerInvariant();
                        if (ext != ".log" && ext != ".txt") continue;
                        if (f.LastWriteTime < since || f.Length == 0) continue;
                        if (seen.Add(f.FullName)) files.Add(f);
                    }
                }
                catch (Exception ex) { HandledErrorLog.Report("BugReportLogZip.RecentLogFiles " + folder, ex); }
            }
            return files.OrderByDescending(f => f.LastWriteTimeUtc);
        }

        /// <summary>"logs/side-panes.log": the folder's name keeps the app's and the add-in's logs apart.</summary>
        private static string EntryName(FileInfo file) =>
            (file.Directory?.Parent?.Name ?? "root") + "/" + (file.Directory?.Name ?? "") + "/" + file.Name;

        /// <summary>The file's text (its end only when large), read while the writer keeps it open; null when unreadable.</summary>
        private static string? ReadTail(string path)
        {
            try
            {
                using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                {
                    long start = Math.Max(0, fs.Length - MaxBytesPerFile);
                    fs.Seek(start, SeekOrigin.Begin);
                    using (var reader = new StreamReader(fs, Encoding.UTF8, true))
                    {
                        string text = reader.ReadToEnd();
                        return start > 0 ? "[... older lines left out ...]" + Environment.NewLine + text : text;
                    }
                }
            }
            catch (Exception ex)
            {
                HandledErrorLog.Report("BugReportLogZip.ReadTail " + path, ex);
                return null;
            }
        }

        private static byte[] Zip(List<KeyValuePair<string, string>> fixedEntries, List<KeyValuePair<string, string>> logs)
        {
            using (var ms = new MemoryStream())
            {
                using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, true))
                {
                    var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    foreach (var e in fixedEntries.Concat(logs))
                    {
                        string name = e.Key;
                        for (int i = 2; !names.Add(name); i++) name = e.Key + "." + i;
                        var entry = zip.CreateEntry(name, CompressionLevel.Optimal);
                        using (var s = entry.Open())
                        {
                            byte[] bytes = new UTF8Encoding(false).GetBytes(e.Value ?? "");
                            s.Write(bytes, 0, bytes.Length);
                        }
                    }
                }
                return ms.ToArray();
            }
        }

        private static string ReplaceIgnoreCase(string text, string find, string replacement, bool wholeWord = false)
        {
            if (find.Length == 0) return text;
            var sb = new StringBuilder(text.Length);
            int copied = 0, from = 0;
            while (from < text.Length)
            {
                int hit = text.IndexOf(find, from, StringComparison.OrdinalIgnoreCase);
                if (hit < 0) break;
                int end = hit + find.Length;
                if (wholeWord && ((hit > 0 && char.IsLetterOrDigit(text[hit - 1])) || (end < text.Length && char.IsLetterOrDigit(text[end]))))
                {
                    from = hit + 1;
                    continue;
                }
                sb.Append(text, copied, hit - copied).Append(replacement);
                copied = from = end;
            }
            return copied == 0 ? text : sb.Append(text, copied, text.Length - copied).ToString();
        }

        private static string? SafeGet(Func<string?> get)
        {
            try { return get(); } catch { return null; }
        }
    }
}
