using System;
using System.Formats.Tar;
using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using KitveiHakodesh.Core.SeforimLibraryDownload;
using ZstdSharp;

namespace KitveiHakodesh.Core.TalmudPdf
{
    /// <summary>
    /// Fetches Otzaria's Talmud Bavli scans into the folder <see cref="TalmudBavliPdfLocator"/>
    /// reads, beside a library that came without them (this app's own download, Zayit's).
    ///
    /// The same archive and marker Otzaria's own installer uses (Otzaria_Offline_update,
    /// companion_assets_installer.dart): the latest otzaria-library release's
    /// talmud_bavli_latest.tar.zst, a tar of one folder of "tractate.pdf" files. The folder's
    /// ".version" reads "installing" while it is written and the release tag once whole, so an
    /// up-to-date folder costs one GitHub call and a stopped run is redone, never half-read.
    /// </summary>
    public sealed class TalmudBavliPdfDownload
    {
        private const string LatestReleaseApiUrl = "https://api.github.com/repos/Otzaria/otzaria-library/releases/latest";
        private const string ArchiveName = "talmud_bavli_latest.tar.zst";
        private const string VersionFileName = ".version";
        private const string InstallingMarker = "installing";
        private const long FreeSpaceMarginBytes = 256L * 1024 * 1024;
        private const int BufferBytes = 1 << 20;

        private readonly SeforimLibraryReleaseFeed _feed;
        private readonly SeforimLibraryResumableFileDownload _download;

        public TalmudBavliPdfDownload(HttpClient http)
        {
            _feed = new SeforimLibraryReleaseFeed(http);
            _download = new SeforimLibraryResumableFileDownload(http);
        }

        /// <summary>The scans' folder beside <paramref name="databasePath"/>.</summary>
        public static string FolderBeside(string databasePath) =>
            Path.Combine(Path.GetDirectoryName(Path.GetFullPath(databasePath))!, TalmudBavliPdfLocator.TalmudBavliName);

        /// <summary>Brings the folder beside <paramref name="databasePath"/> to the latest release.
        /// Returns false when it already was. Network, disk and archive errors propagate.</summary>
        public async Task<bool> RunAsync(string databasePath, SeforimLibraryDownloadProgressReporter progress, CancellationToken cancellationToken)
        {
            string libraryFolder = Path.GetDirectoryName(Path.GetFullPath(databasePath))!;
            string folder = FolderBeside(databasePath);
            string versionFile = Path.Combine(folder, VersionFileName);

            var release = await _feed.LatestReleaseAsync(LatestReleaseApiUrl, cancellationToken).ConfigureAwait(false);
            var asset = release.FindAsset(ArchiveName)
                ?? throw new InvalidDataException($"release {release.Tag} has no {ArchiveName}");
            if (File.Exists(versionFile) && string.Equals(File.ReadAllText(versionFile).Trim(), release.Tag, StringComparison.Ordinal))
                return false;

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
