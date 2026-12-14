using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.Updates;

namespace KitveiHakodesh.Core.Biographies
{
    /// <summary>
    /// Brings Biographies.db up to date between app releases. The repo's biographies-db-refresh
    /// workflow rebuilds the DB whenever "Toldot Gedolei Yisrael" publishes a release and
    /// uploads it, gzipped, to our own release tagged <see cref="ReleaseTag"/> (marked not-latest,
    /// so the app's update check never sees it), titled with the data's release ("v0.3.1"), with
    /// Biographies.release.txt (that release, readable without the GitHub API) and SHA256SUMS.
    /// This reads that release; when its data is newer than every installed copy, it downloads
    /// the DB beside the app (Biographies\updates\Biographies-&lt;release&gt;.db - a new file per
    /// release, so a file the service has open is never overwritten), checks it opens as a
    /// Biographies.db of that release, and removes older downloads.
    /// <see cref="BiographiesDbQueries.Locate"/> then picks it.
    /// </summary>
    public sealed class BiographiesDbUpdater
    {
        public const string ReleaseTag = "biographies-db";
        private const string AssetName = "Biographies.db.gz";
        /// <summary>A text asset holding the data release, written by the workflow beside the DB.</summary>
        private const string ReleaseNameAsset = "Biographies.release.txt";

        private readonly HttpClient _http;

        /// <summary><paramref name="http"/> must send a User-Agent (GitHub rejects requests without one) and follow redirects.</summary>
        public BiographiesDbUpdater(HttpClient http)
        {
            _http = http ?? throw new ArgumentNullException(nameof(http));
        }

        /// <summary>Where downloaded databases go: beside the app (AppFileLocator.DataRoot).</summary>
        public static string DownloadFolder => Path.Combine(AppFileLocator.DataRoot, "Biographies", "updates");

        /// <summary>The downloaded databases on disk (complete ones only; ".part" files are not).</summary>
        public static IEnumerable<string> DownloadedDatabases()
        {
            try
            {
                return Directory.Exists(DownloadFolder)
                    ? Directory.GetFiles(DownloadFolder, "Biographies-*.db")
                    : Array.Empty<string>();
            }
            catch (IOException) { return Array.Empty<string>(); }
            catch (UnauthorizedAccessException) { return Array.Empty<string>(); }
        }

        /// <summary>
        /// Downloads the published database when its data release is newer than
        /// <paramref name="installedRelease"/>. Returns the new file's path, or null when there is
        /// nothing newer. Throws on network or file failures; the caller retries at its next pass.
        /// </summary>
        public async Task<string?> UpdateAsync(string? installedRelease, CancellationToken ct)
        {
            // Files checked against the release's SHA256SUMS (no GitHub API); the API (its sha256
            // digests) only when SHA256SUMS is missing. Not published yet (404 on both): null.
            OurRelease? release = await OurReleaseFiles.ReadAsync(_http, ReleaseTag, null, ct).ConfigureAwait(false);
            if (release is null) return null;
            OurReleaseFile? asset = release.File(AssetName);
            if (asset is null) return null;

            Directory.CreateDirectory(DownloadFolder);
            string dataRelease = (release.Title ?? await ReadDataReleaseAsync(release, ct).ConfigureAwait(false) ?? "").Trim();
            if (dataRelease.Length == 0) return null;
            if (installedRelease is not null && UpdateInstallers.CompareVersions(dataRelease, installedRelease) <= 0) return null;

            string finalPath = Path.Combine(DownloadFolder, $"Biographies-{SafeFileName(dataRelease)}.db");
            string partPath = finalPath + ".part";
            string gzPath = finalPath + ".gz.part";
            try
            {
                // Size and sha256 checked before a byte is unpacked.
                await OurReleaseFiles.DownloadCheckedAsync(_http, asset, gzPath, null, ct).ConfigureAwait(false);
                await using (var gz = File.OpenRead(gzPath))
                await using (var gunzip = new GZipStream(gz, CompressionMode.Decompress))
                await using (var file = File.Create(partPath))
                    await gunzip.CopyToAsync(file, ct).ConfigureAwait(false);

                // Only a database that opens as this release's Biographies.db replaces the old one.
                string? got = BiographiesDbQueries.ReadRelease(partPath);
                if (!string.Equals(got, dataRelease, StringComparison.Ordinal))
                    throw new InvalidDataException($"Downloaded Biographies.db reads as release '{got}', expected '{dataRelease}'");
                File.Move(partPath, finalPath, overwrite: true);
            }
            finally
            {
                TryDelete(gzPath);
                TryDelete(partPath);
            }

            foreach (string old in DownloadedDatabases())
                if (!string.Equals(Path.GetFullPath(old), Path.GetFullPath(finalPath), StringComparison.OrdinalIgnoreCase))
                    TryDelete(old);   // in use by a running query: left for the next pass
            return finalPath;
        }

        /// <summary>The data release ("v0.3.1") from the release's checked <see cref="ReleaseNameAsset"/>
        /// (the workflow writes it beside the DB; without the API the release title is not readable).
        /// Null when the release has none.</summary>
        private async Task<string?> ReadDataReleaseAsync(OurRelease release, CancellationToken ct)
        {
            OurReleaseFile? file = release.File(ReleaseNameAsset);
            if (file is null) return null;
            string path = Path.Combine(DownloadFolder, ReleaseNameAsset + ".part");
            try
            {
                await OurReleaseFiles.DownloadCheckedAsync(_http, file, path, null, ct).ConfigureAwait(false);
                if (new FileInfo(path).Length > 256) throw new InvalidDataException(ReleaseNameAsset + " is too large");
                return (await File.ReadAllTextAsync(path, ct).ConfigureAwait(false)).Trim();
            }
            finally
            {
                TryDelete(path);
            }
        }

        private static string SafeFileName(string text) =>
            new string(text.Select(c => char.IsLetterOrDigit(c) || c is '.' or '-' or '_' ? c : '_').ToArray());

        private static void TryDelete(string path)
        {
            try { if (File.Exists(path)) File.Delete(path); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
}
