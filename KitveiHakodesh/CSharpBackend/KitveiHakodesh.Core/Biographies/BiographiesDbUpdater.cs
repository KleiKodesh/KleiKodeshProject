using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Text.Json.Serialization;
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
    /// so the app's update check never sees it), titled with the data's release ("v0.3.1").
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
        private const string ReleaseApiUrl =
            "https://api.github.com/repos/KleiKodesh/KleiKodeshProject/releases/tags/" + ReleaseTag;

        private readonly HttpClient _http;

        /// <summary><paramref name="http"/> must send a User-Agent (GitHub rejects requests without one).</summary>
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
            var release = await FetchReleaseAsync(ct).ConfigureAwait(false);
            string dataRelease = (release?.Name ?? "").Trim();
            var asset = release?.Assets.FirstOrDefault(a => string.Equals(a.Name, AssetName, StringComparison.Ordinal));
            if (asset is null || dataRelease.Length == 0) return null;
            if (installedRelease is not null && UpdateInstallers.CompareVersions(dataRelease, installedRelease) <= 0) return null;

            Directory.CreateDirectory(DownloadFolder);
            string finalPath = Path.Combine(DownloadFolder, $"Biographies-{SafeFileName(dataRelease)}.db");
            string partPath = finalPath + ".part";
            try
            {
                using (var response = await _http.GetAsync(asset.BrowserDownloadUrl, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false))
                {
                    response.EnsureSuccessStatusCode();
                    await using var body = await response.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
                    await using var gunzip = new GZipStream(body, CompressionMode.Decompress);
                    await using var file = File.Create(partPath);
                    await gunzip.CopyToAsync(file, ct).ConfigureAwait(false);
                }

                // Only a database that opens as this release's Biographies.db replaces the old one.
                string? got = BiographiesDbQueries.ReadRelease(partPath);
                if (!string.Equals(got, dataRelease, StringComparison.Ordinal))
                    throw new InvalidDataException($"Downloaded Biographies.db reads as release '{got}', expected '{dataRelease}'");
                File.Move(partPath, finalPath, overwrite: true);
            }
            finally
            {
                TryDelete(partPath);
            }

            foreach (string old in DownloadedDatabases())
                if (!string.Equals(Path.GetFullPath(old), Path.GetFullPath(finalPath), StringComparison.OrdinalIgnoreCase))
                    TryDelete(old);   // in use by a running query: left for the next pass
            return finalPath;
        }

        private async Task<GithubRelease?> FetchReleaseAsync(CancellationToken ct)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, ReleaseApiUrl);
            request.Headers.Accept.ParseAdd("application/vnd.github+json");
            using var response = await _http.SendAsync(request, ct).ConfigureAwait(false);
            if (response.StatusCode == System.Net.HttpStatusCode.NotFound) return null;   // not published yet
            response.EnsureSuccessStatusCode();
            await using var body = await response.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
            return await JsonSerializer.DeserializeAsync(body, BiographiesReleaseJsonContext.Default.GithubRelease, ct).ConfigureAwait(false);
        }

        private static string SafeFileName(string text) =>
            new string(text.Select(c => char.IsLetterOrDigit(c) || c is '.' or '-' or '_' ? c : '_').ToArray());

        private static void TryDelete(string path)
        {
            try { if (File.Exists(path)) File.Delete(path); }
            catch (IOException swallowed) { HandledErrorLog.Report("BiographiesDbUpdater.TryDelete", swallowed); }
            catch (UnauthorizedAccessException swallowed) { HandledErrorLog.Report("BiographiesDbUpdater.TryDelete", swallowed); }
        }

        /// <summary>A release as the GitHub API reports it (somebody else's JSON).</summary>
        internal sealed class GithubRelease
        {
            [JsonPropertyName("name")] public string? Name { get; set; }
            [JsonPropertyName("assets")] public List<GithubReleaseAsset> Assets { get; set; } = new List<GithubReleaseAsset>();
        }

        internal sealed class GithubReleaseAsset
        {
            [JsonPropertyName("name")] public string Name { get; set; } = "";
            [JsonPropertyName("browser_download_url")] public string BrowserDownloadUrl { get; set; } = "";
        }
    }

    /// <summary>Source-generated: the service publishes native AOT.</summary>
    [JsonSerializable(typeof(BiographiesDbUpdater.GithubRelease))]
    internal sealed partial class BiographiesReleaseJsonContext : JsonSerializerContext;
}
