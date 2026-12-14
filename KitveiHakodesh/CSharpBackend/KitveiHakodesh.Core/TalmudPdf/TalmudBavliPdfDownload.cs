using System;
using System.Formats.Tar;
using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using KitveiHakodesh.Core.SeforimLibraryDownload;
using ZstdSharp;

using KitveiHakodesh.Core.Common;
namespace KitveiHakodesh.Core.TalmudPdf
{
    /// <summary>
    /// Fetches Otzaria's Talmud Bavli scans into a folder beside the app (<see cref="AppFolder"/>),
    /// which <see cref="TalmudBavliPdfLocator"/> reads when the library in use has none of its own.
    ///
    /// The same archive and marker Otzaria's own installer uses (Otzaria_Offline_update,
    /// companion_assets_installer.dart): the latest otzaria-library release's
    /// talmud_bavli_latest.tar.zst, a tar of one folder of "tractate.pdf" files. The folder's
    /// ".version" reads "installing" while it is written and the release tag once whole, so an
    /// up-to-date folder costs one GitHub call and a stopped run is redone, never half-read.
    /// </summary>
    public sealed class TalmudBavliPdfDownload
    {
        private const string Repo = "Otzaria/otzaria-library";
        private const string LatestReleaseApiUrl = "https://api.github.com/repos/Otzaria/otzaria-library/releases/latest";
        private const string ArchiveName = "talmud_bavli_latest.tar.zst";
        private const string VersionFileName = ".version";
        private const string InstallingMarker = "installing";
        private const long FreeSpaceMarginBytes = 256L * 1024 * 1024;
        private const int BufferBytes = 1 << 20;

        private readonly SeforimLibraryReleaseFeed _feed;
        private readonly SeforimLibraryReleasePages _pages;
        private readonly SeforimLibraryResumableFileDownload _download;

        public TalmudBavliPdfDownload(HttpClient http)
        {
            _feed = new SeforimLibraryReleaseFeed(http);
            _pages = new SeforimLibraryReleasePages(http);
            _download = new SeforimLibraryResumableFileDownload(http);
        }

        /// <summary>The scans this app downloads: a folder beside the app (never beside the library).</summary>
        public static string AppFolder => AppFileLocator.ResolveWritablePath("TalmudBavliPdfs");

        /// <summary>Brings <see cref="AppFolder"/> to the latest release.
        /// Returns false when it already was. Network, disk and archive errors propagate.</summary>
        public async Task<bool> RunAsync(SeforimLibraryDownloadProgressReporter progress, CancellationToken cancellationToken)
        {
            string folder = AppFolder;
            // The archive's parts sit beside the folder, in the app folder too.
            string libraryFolder = Path.GetDirectoryName(folder)!;
            string versionFile = Path.Combine(folder, VersionFileName);

            // The tag from the releases/latest redirect (no API call): an up-to-date folder costs nothing more.
            string? latestTag = null;
            try { latestTag = await _pages.LatestTagAsync(Repo, cancellationToken).ConfigureAwait(false); }
            catch (Exception ex) when (!cancellationToken.IsCancellationRequested)
            {
                HandledErrorLog.Report("Talmud scans: releases/latest failed, asking the GitHub API", ex);
            }
            if (latestTag != null && IsInstalled(versionFile, latestTag)) return false;

            var (release, asset) = await FindArchiveAsync(latestTag, cancellationToken).ConfigureAwait(false);
            if (IsInstalled(versionFile, release.Tag)) return false;

            string partPath = Path.Combine(libraryFolder, asset.Name + ".part");
            string recordPath = Path.Combine(libraryFolder, asset.Name + ".part.json");
            ThrowIfNoRoom(libraryFolder, asset.Size - LengthOf(partPath), asset.Size);

            progress.Phase(SeforimLibraryDownloadPhase.DownloadingTalmudPdfs, asset.Size);
            await _download.DownloadAsync(release.Tag, asset, partPath, recordPath,
                progress.BytesOf(SeforimLibraryDownloadPhase.DownloadingTalmudPdfs), cancellationToken).ConfigureAwait(false);

            if (asset.Sha256 != null)
            {
                string actual = await Sha256Of(partPath, cancellationToken).ConfigureAwait(false);
                if (!string.Equals(actual, asset.Sha256, StringComparison.OrdinalIgnoreCase))
                {
                    SeforimLibraryDownloadFiles.TryDelete(partPath);
                    SeforimLibraryDownloadFiles.TryDelete(recordPath);
                    throw new SeforimLibraryPartChecksumException(partPath, actual, asset.Sha256);
                }
            }

            Directory.CreateDirectory(folder);
            File.WriteAllText(versionFile, InstallingMarker);
            progress.Phase(SeforimLibraryDownloadPhase.ExtractingTalmudPdfs, asset.Size);
            try
            {
                await ExtractAsync(partPath, folder, progress.BytesOf(SeforimLibraryDownloadPhase.ExtractingTalmudPdfs), cancellationToken).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is ZstdException or InvalidDataException or FormatException)
            {
                // Bad bytes never unpack on a retry: fetch the archive again next time.
                SeforimLibraryDownloadFiles.TryDelete(partPath);
                SeforimLibraryDownloadFiles.TryDelete(recordPath);
                throw;
            }
            File.WriteAllText(versionFile, release.Tag);

            SeforimLibraryDownloadFiles.TryDelete(partPath);
            SeforimLibraryDownloadFiles.TryDelete(recordPath);
            return true;
        }

        private static bool IsInstalled(string versionFile, string tag) =>
            File.Exists(versionFile) && string.Equals(File.ReadAllText(versionFile).Trim(), tag, StringComparison.Ordinal);

        /// <summary>
        /// The release and its archive. The API is the only place the archive's sha256 is published, so
        /// it is asked first (one call, only when a download is due). Refused (rate limit, filter): the
        /// archive from <paramref name="latestTag"/>'s download URL with its size by HEAD, and no sha256 -
        /// the download then checks the size only, and that is reported to the console.
        /// </summary>
        private async Task<(SeforimLibraryRelease Release, SeforimLibraryReleaseAsset Asset)> FindArchiveAsync(string? latestTag, CancellationToken cancellationToken)
        {
            try
            {
                var release = await _feed.LatestReleaseAsync(LatestReleaseApiUrl, cancellationToken).ConfigureAwait(false);
                var fromApi = release.FindAsset(ArchiveName)
                    ?? throw new InvalidDataException($"release {release.Tag} has no {ArchiveName}");
                return (release, fromApi);
            }
            catch (Exception ex) when (latestTag != null && !cancellationToken.IsCancellationRequested && ex is not InvalidDataException)
            {
                string url = SeforimLibraryReleasePages.DownloadUrl(Repo, latestTag, ArchiveName);
                long size = await _pages.SizeOfAsync(url, cancellationToken).ConfigureAwait(false)
                    ?? throw new InvalidDataException($"release {latestTag} has no {ArchiveName}");
                HandledErrorLog.Report($"Talmud scans: GitHub API refused ({ex.Message}); downloading {ArchiveName} of {latestTag} checked by size only ({size} bytes), no sha256", ex);
                var asset = new SeforimLibraryReleaseAsset(ArchiveName, size, url, null);
                return (new SeforimLibraryRelease(latestTag, new[] { asset }), asset);
            }
        }

        /// <summary>Writes every PDF of the archive into <paramref name="folder"/> by its file
        /// name alone (the archive's own folder level is dropped; nothing can land outside).</summary>
        private static async Task ExtractAsync(string archivePath, string folder, Action<long, long> onProgress, CancellationToken cancellationToken)
        {
            // A run stopped mid-file left its half-written PDF behind.
            foreach (string stale in Directory.GetFiles(folder, "*.extracting")) SeforimLibraryDownloadFiles.TryDelete(stale);

            using var file = new FileStream(archivePath, FileMode.Open, FileAccess.Read, FileShare.Read, BufferBytes, FileOptions.SequentialScan);
            using var decompressor = new DecompressionStream(file, BufferBytes);
            using var tar = new TarReader(decompressor);
            while (await tar.GetNextEntryAsync(copyData: false, cancellationToken).ConfigureAwait(false) is { } entry)
            {
                onProgress(file.Position, file.Length);
                if (entry.EntryType is not (TarEntryType.RegularFile or TarEntryType.V7RegularFile) || entry.DataStream == null) continue;
                string name = entry.Name.Replace('\\', '/');
                name = name.Substring(name.LastIndexOf('/') + 1);
                if (!name.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase) || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) continue;

                string target = Path.Combine(folder, name);
                string writing = target + ".extracting";
                try
                {
                    await using (var output = new FileStream(writing, FileMode.Create, FileAccess.Write, FileShare.None, BufferBytes))
                        await entry.DataStream.CopyToAsync(output, BufferBytes, cancellationToken).ConfigureAwait(false);
                }
                catch
                {
                    SeforimLibraryDownloadFiles.TryDelete(writing);
                    throw;
                }
                File.Move(writing, target, overwrite: true);
            }
            onProgress(file.Length, file.Length);
        }

        private static async Task<string> Sha256Of(string path, CancellationToken cancellationToken)
        {
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, BufferBytes, FileOptions.SequentialScan);
            byte[] hash = await SHA256.HashDataAsync(stream, cancellationToken).ConfigureAwait(false);
            return Convert.ToHexString(hash).ToLowerInvariant();
        }

        /// <summary>The PDFs are already compressed: the unpacked folder is about the archive's size.</summary>
        private static void ThrowIfNoRoom(string libraryFolder, long toDownload, long archiveSize)
        {
            string? root = Path.GetPathRoot(libraryFolder);
            if (string.IsNullOrEmpty(root)) return;
            long needed = Math.Max(0, toDownload) + archiveSize + FreeSpaceMarginBytes;
            long available = new DriveInfo(root).AvailableFreeSpace;
            if (available < needed)
                throw new IOException($"not enough disk space for the Talmud Bavli scans: {needed - available} more bytes needed on {root}");
        }

        private static long LengthOf(string path)
        {
            var file = new FileInfo(path);
            return file.Exists ? file.Length : 0;
        }
    }
}
