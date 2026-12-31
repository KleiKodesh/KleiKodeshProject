#nullable enable
using System;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32;

namespace KitveiHakodesh.Core.Updates
{
    /// <summary>
    /// What an update looks like on disk, and which version is installed: the one rule shared
    /// by everything that shows or offers an update (the service's status reply, the Word
    /// add-in's ribbon button). Nothing here is cached or kept in memory - a downloaded
    /// installer is a complete "KleiKodeshSetup-&lt;version&gt;[-variant].exe" in the updates
    /// folder (a partial one stays ".part"), and the installer stamps its version in the
    /// registry - so every reader gets the same answer, with or without the service running.
    /// </summary>
    public static class UpdateInstallers
    {
        /// <summary>The installer's registry key under the user's hive; its "Version" value is the installed version.</summary>
        public const string RegistryKeyPath = @"SOFTWARE\KleiKodesh";

        /// <summary>The installer's own stamp; null when this is not an installed copy.</summary>
#if NET
        [System.Runtime.Versioning.SupportedOSPlatform("windows")]
#endif
        public static string? InstalledVersion(RegistryKey hive)
        {
            try
            {
                using (RegistryKey? key = hive.OpenSubKey(RegistryKeyPath))
                    return key?.GetValue("Version")?.ToString();
            }
            catch { return null; }
        }

        /// <summary>
        /// The downloaded installer of the newest release that is newer than
        /// <paramref name="installedVersion"/>, or null (also null when nothing is installed
        /// or the folder does not exist).
        /// </summary>
        public static (string Path, string Version)? ReadyInstaller(string downloadFolder, string? installedVersion)
        {
            if (string.IsNullOrEmpty(installedVersion) || !Directory.Exists(downloadFolder)) return null;

            (string Path, string Version)? best = null;
            foreach (string file in Directory.EnumerateFiles(downloadFolder, "KleiKodeshSetup-*.exe"))
            {
                string tag = System.IO.Path.GetFileNameWithoutExtension(file).Substring("KleiKodeshSetup-".Length);
                int variantDash = tag.IndexOf('-');
                if (variantDash > 0) tag = tag.Substring(0, variantDash);
                if (CompareVersions(tag, installedVersion) <= 0) continue;
                if (best == null || CompareVersions(tag, best.Value.Version) > 0) best = (file, tag);
            }
            return best;
        }

        /// <summary>Compares two release tags ("v1.2.3" or "1.2.3.4"): more components is newer, then the numbers; unparsable tags compare as text.</summary>
        public static int CompareVersions(string? candidate, string? installed)
        {
            string left = candidate?.TrimStart('v') ?? "";
            string right = installed?.TrimStart('v') ?? "";
            if (Version.TryParse(left, out Version? leftVersion) && Version.TryParse(right, out Version? rightVersion))
            {
                int byComponentCount = ComponentCount(leftVersion).CompareTo(ComponentCount(rightVersion));
                return byComponentCount != 0 ? byComponentCount : leftVersion.CompareTo(rightVersion);
            }
            return string.Compare(left, right, StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>"KleiKodeshSetup-v8.7.3.exe" -> "v8.7.3" (an older "-x64" / "-x86" suffix is cut too).</summary>
        public static string TagOf(string installerFile)
        {
            string tag = System.IO.Path.GetFileNameWithoutExtension(installerFile).Substring("KleiKodeshSetup-".Length);
            int variantDash = tag.IndexOf('-');
            return variantDash > 0 ? tag.Substring(0, variantDash) : tag;
        }

        /// <summary>
        /// The one lock both updaters (the service's and the Word add-in's) hold for a whole
        /// check-and-download pass: a file opened exclusively in the updates folder, so it works
        /// across processes and users (the service runs as SYSTEM). Null when the other one
        /// holds it - skip this pass; its download lands in the same folder. Dispose to release.
        /// </summary>
        public static FileStream? TryTakeDownloadLock(string downloadFolder)
        {
            try
            {
                Directory.CreateDirectory(downloadFolder);
                return new FileStream(System.IO.Path.Combine(downloadFolder, "download.lock"),
                    FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            }
            catch (IOException) { return null; }
            catch (UnauthorizedAccessException) { return null; }
        }

        /// <summary>
        /// The same lock for an install the user asked for: while the other updater holds it (it may be
        /// downloading the newer release right now), waits for it, at most <paramref name="limit"/>.
        /// Null when it is still held then, or when the folder cannot be written at all.
        /// <paramref name="waiting"/> hears the other one's download (version, received, total; "" and
        /// zeros while it only checks), so the wait shows a real percentage.
        /// </summary>
        public static async Task<FileStream?> WaitForDownloadLockAsync(string downloadFolder, TimeSpan limit,
            Action<string, long, long>? waiting, CancellationToken ct)
        {
            DateTime until = DateTime.UtcNow + limit;
            while (true)
            {
                FileStream? held = TryTakeDownloadLock(downloadFolder);
                if (held != null || DateTime.UtcNow >= until || !IsHeldByOther(downloadFolder)) return held;
                if (waiting != null)
                {
                    var (version, received, total) = RunningDownload(downloadFolder);
                    waiting(version, received, total);
                }
                await Task.Delay(500, ct).ConfigureAwait(false);
            }
        }

        private static readonly Regex PartialName =
            new Regex(@"^KleiKodeshSetup-(.+)\.exe\.(\d+)\.part$", RegexOptions.CultureInvariant);

        /// <summary>Where <paramref name="installer"/> is written while it downloads. Its full size (0: unknown)
        /// is in the name, so the other updater can tell how far it is (<see cref="RunningDownload"/>).</summary>
        public static string PartialPath(string installer, long size) => installer + "." + Math.Max(size, 0) + ".part";

        /// <summary>What the holder of the lock is downloading: version, bytes so far, full size (0: unknown); "" when nothing.</summary>
        public static (string Version, long Received, long Total) RunningDownload(string downloadFolder)
        {
            try
            {
                foreach (string file in Directory.EnumerateFiles(downloadFolder, "KleiKodeshSetup-*.part"))
                {
                    Match name = PartialName.Match(System.IO.Path.GetFileName(file));
                    if (name.Success && long.TryParse(name.Groups[2].Value, out long total))
                        return (name.Groups[1].Value, new FileInfo(file).Length, total);
                }
            }
            catch (IOException) { /* finished or removed this moment */ }
            catch (UnauthorizedAccessException) { }
            return ("", 0, 0);
        }

        /// <summary>Partial files a crash left behind. Call only while holding the lock.</summary>
        public static void DeletePartials(string downloadFolder)
        {
            foreach (string file in Directory.EnumerateFiles(downloadFolder, "KleiKodeshSetup-*.part"))
                try { File.Delete(file); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }

        // A sharing violation (0x80070020), or free again by now: worth another try. Anything else is not.
        private static bool IsHeldByOther(string downloadFolder)
        {
            try
            {
                using (new FileStream(System.IO.Path.Combine(downloadFolder, "download.lock"),
                    FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
                    return true;
            }
            catch (IOException ex) { return ex.HResult == unchecked((int)0x80070020); }
            catch (UnauthorizedAccessException) { return false; }
        }

        private static int ComponentCount(Version version) =>
            version.Revision >= 0 ? 4 : version.Build >= 0 ? 3 : 2;
    }
}
