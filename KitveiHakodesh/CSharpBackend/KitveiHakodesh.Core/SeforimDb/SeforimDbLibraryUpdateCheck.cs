using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net.Http;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;
using KitveiHakodesh.Core.Settings;
using MessagePack;
using Org.BouncyCastle.Math.EC.Rfc8032;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>What "check for an update" found for one extra library.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class AdditionalLibraryUpdateResult
    {
        public int Slot { get; set; }
        /// <summary>False when the library file carries no update source (nothing to check).</summary>
        public bool HasUpdateSource { get; set; }
        public int InstalledVersion { get; set; }
        public int LatestVersion { get; set; }
        public bool UpdateAvailable { get; set; }
        public string ReleaseNotes { get; set; } = "";
        /// <summary>Bytes of the full download (zstd).</summary>
        public long FullDownloadBytes { get; set; }
        /// <summary>Bytes of the patch from the installed version; 0 when there is none for it.</summary>
        public long PatchDownloadBytes { get; set; }
        /// <summary>Empty when the check worked; else why it did not (network, signature, key changed).</summary>
        public string Error { get; set; } = "";
    }

    /// <summary>
    /// Checks whether an extra library has a newer version, from the manifest its own file points at.
    /// Only ever runs on the user's request (a button), never in the background.
    ///
    /// Trust: the file names its manifest URL and the Ed25519 public key that signs it
    /// (schema_meta update_manifest_url / update_public_key). The key is pinned on the first check
    /// (trust on first use: the user chose to add that file); a later check with a different key is
    /// refused. The manifest is fetched over https from GitHub hosts only, and its signature is
    /// verified against the pinned key BEFORE anything in it is believed.
    /// </summary>
    internal static class SeforimDbLibraryUpdateCheck
    {
        private const int MaxManifestBytes = 256 * 1024;

        private static readonly HttpClient Http = CreateTrustedClient(TimeSpan.FromSeconds(30));

        /// <summary>A client that follows redirects only to trusted hosts: every hop is checked BEFORE the
        /// request for it is sent, so a manifest or download cannot lead the app to another server.</summary>
        internal static HttpClient CreateTrustedClient(TimeSpan timeout)
        {
            var client = new HttpClient(new TrustedRedirectHandler()) { Timeout = timeout };
            client.DefaultRequestHeaders.UserAgent.ParseAdd("KitveiHakodesh-library-update");
            return client;
        }

        private sealed class TrustedRedirectHandler : DelegatingHandler
        {
            public TrustedRedirectHandler() : base(new HttpClientHandler { AllowAutoRedirect = false }) { }

            protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
            {
                for (int hop = 0; ; hop++)
                {
                    RequireTrustedUrl(request.RequestUri!.ToString());
                    var response = await base.SendAsync(request, ct).ConfigureAwait(false);
                    int code = (int)response.StatusCode;
                    if (code < 300 || code > 399 || response.Headers.Location is null) return response;
                    if (hop >= 5)
                    {
                        response.Dispose();
                        throw new HttpRequestException("Too many redirects.");
                    }
                    var next = new Uri(request.RequestUri, response.Headers.Location);
                    response.Dispose();
                    var follow = new HttpRequestMessage(request.Method, next);
                    foreach (var header in request.Headers) follow.Headers.TryAddWithoutValidation(header.Key, header.Value);   // keeps Range
                    request = follow;
                }
            }
        }

        /// <summary>Whether the library file names an update address and key (nothing is fetched).</summary>
        public static bool HasUpdateSource(string libraryPath)
        {
            var meta = SeforimDbQueries.ReadSchemaMetaOfFile(libraryPath);
            return meta.TryGetValue("update_manifest_url", out string? url) && !string.IsNullOrWhiteSpace(url) &&
                   meta.TryGetValue("update_public_key", out string? key) && !string.IsNullOrWhiteSpace(key);
        }

        public static async Task<AdditionalLibraryUpdateResult> CheckAsync(SeforimDbAdditionalLibrary library, CancellationToken ct) =>
            (await CheckWithManifestAsync(library, ct)).Result;

        /// <summary>The check, plus the verified manifest (null when the check did not get that far) for the installer.</summary>
        internal static async Task<(AdditionalLibraryUpdateResult Result, LibraryUpdateManifest? Manifest)> CheckWithManifestAsync(
            SeforimDbAdditionalLibrary library, CancellationToken ct)
        {
            var result = new AdditionalLibraryUpdateResult { Slot = library.Slot };
            LibraryUpdateManifest? verified = null;
            try
            {
                var meta = SeforimDbQueries.ReadSchemaMetaOfFile(library.Path);
                if (!meta.TryGetValue("update_manifest_url", out string? manifestUrl) || string.IsNullOrWhiteSpace(manifestUrl) ||
                    !meta.TryGetValue("update_public_key", out string? publicKeyText) || string.IsNullOrWhiteSpace(publicKeyText))
                    return (result, null);   // no update source: nothing to check
                result.HasUpdateSource = true;
                result.InstalledVersion = meta.TryGetValue("db_version", out string? v) && int.TryParse(v, NumberStyles.None, CultureInfo.InvariantCulture, out int installed) ? installed : 0;

                RequireTrustedUrl(manifestUrl);
                byte[] publicKey = PinnedKey(library.Slot, publicKeyText);

                byte[] manifestBytes = await GetBytesAsync(manifestUrl, ct);
                byte[] signature = Convert.FromBase64String((await GetTextAsync(manifestUrl + ".sig", ct)).Trim());
                if (signature.Length != 64 || !Ed25519.Verify(signature, 0, publicKey, 0, manifestBytes, 0, manifestBytes.Length))
                    throw new InvalidDataException("The update manifest's signature does not match the library's key; it was not trusted.");

                var manifest = JsonSerializer.Deserialize(manifestBytes, LibraryUpdateManifestJsonContext.Default.LibraryUpdateManifest)
                    ?? throw new InvalidDataException("The update manifest is empty.");
                if (meta.TryGetValue("library_id", out string? id) && !string.Equals(manifest.LibraryId, id, StringComparison.Ordinal))
                    throw new InvalidDataException("The update manifest belongs to another library (" + manifest.LibraryId + ").");

                if (manifest.Format != 1) throw new InvalidDataException("The update manifest has an unknown format (" + manifest.Format + ").");
                verified = manifest;
                result.LatestVersion = manifest.DbVersion;
                result.UpdateAvailable = manifest.DbVersion > result.InstalledVersion;
                result.ReleaseNotes = manifest.ReleaseNotes ?? "";
                result.FullDownloadBytes = manifest.Full?.TotalPartBytes() ?? 0;
                var delta = manifest.Delta?.Find(d => d.FromDbVersion == result.InstalledVersion);
                result.PatchDownloadBytes = delta?.TotalPartBytes() ?? 0;
            }
            catch (Exception e) when (e is HttpRequestException or TaskCanceledException or InvalidDataException or JsonException or FormatException or UriFormatException)
            {
                // The reason goes to the settings page (shown under the library); the details to the console there.
                result.Error = e.GetType().Name + ": " + e.Message;
                verified = null;
            }
            return (result, verified);
        }

        /// <summary>https, and a GitHub host: a library file must not be able to send the app to any server.</summary>
        internal static void RequireTrustedUrl(string url)
        {
            var uri = new Uri(url);
            bool trusted = uri.Scheme == Uri.UriSchemeHttps &&
                (uri.Host == "github.com" || uri.Host.EndsWith(".githubusercontent.com", StringComparison.Ordinal));
            if (!trusted) throw new InvalidDataException("The update source must be an https GitHub address, not " + uri.Host + ".");
        }

        /// <summary>The key to verify with: pinned on first use, and refused when the file later names another.</summary>
        private static byte[] PinnedKey(int slot, string keyFromFile)
        {
            string name = "AdditionalLibraryUpdateKey" + slot.ToString(CultureInfo.InvariantCulture);
            string pinned = AppSettingsRegistry.Get("KitveiHakodesh", "Library", name, "");
            if (pinned.Length == 0)
            {
                AppSettingsRegistry.Set("KitveiHakodesh", "Library", name, keyFromFile.Trim());
                pinned = keyFromFile.Trim();
            }
            else if (!string.Equals(pinned, keyFromFile.Trim(), StringComparison.Ordinal))
                throw new InvalidDataException("The library's update key changed since the first check; updates from it are refused.");

            byte[] key = Convert.FromBase64String(pinned);
            if (key.Length != 32) throw new InvalidDataException("The library's update key is not an Ed25519 key.");
            return key;
        }

        private static async Task<string> GetTextAsync(string url, CancellationToken ct) =>
            System.Text.Encoding.UTF8.GetString(await GetBytesAsync(url, ct));

        /// <summary>One GET, retried a couple of times: GitHub's redirect to a signed storage link now and then
        /// answers with an expired link (a 6xx or 5xx) that works on the very next try.</summary>
        private static async Task<byte[]> GetBytesAsync(string url, CancellationToken ct)
        {
            const int Attempts = 3;
            for (int attempt = 1; ; attempt++)
            {
                try { return await GetBytesOnceAsync(url, ct); }
                catch (HttpRequestException) when (attempt < Attempts)
                {
                    await Task.Delay(TimeSpan.FromSeconds(attempt), ct);
                }
            }
        }

        private static async Task<byte[]> GetBytesOnceAsync(string url, CancellationToken ct)
        {
            RequireTrustedUrl(url);
            using var response = await Http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct);
            response.EnsureSuccessStatusCode();
            if (response.RequestMessage?.RequestUri is { } final) RequireTrustedUrl(final.ToString());   // after redirects
            await using var stream = await response.Content.ReadAsStreamAsync(ct);
            using var buffer = new MemoryStream();
            var chunk = new byte[16 * 1024];
            int read;
            while ((read = await stream.ReadAsync(chunk, ct)) > 0)
            {
                if (buffer.Length + read > MaxManifestBytes) throw new InvalidDataException("The update manifest is unexpectedly large.");
                buffer.Write(chunk, 0, read);
            }
            return buffer.ToArray();
        }
    }

    /// <summary>The update manifest a library publishes (format 1).</summary>
    internal sealed class LibraryUpdateManifest
    {
        [JsonPropertyName("format")] public int Format { get; set; }
        [JsonPropertyName("library_id")] public string LibraryId { get; set; } = "";
        [JsonPropertyName("db_version")] public int DbVersion { get; set; }
        [JsonPropertyName("release_notes")] public string? ReleaseNotes { get; set; }
        [JsonPropertyName("full")] public LibraryUpdateFile? Full { get; set; }
        [JsonPropertyName("delta")] public List<LibraryUpdateDelta>? Delta { get; set; }
    }

    internal class LibraryUpdateFile
    {
        [JsonPropertyName("compression")] public string Compression { get; set; } = "";
        [JsonPropertyName("size")] public long Size { get; set; }
        [JsonPropertyName("sha256")] public string Sha256 { get; set; } = "";
        [JsonPropertyName("parts")] public List<LibraryUpdatePart>? Parts { get; set; }

        public long TotalPartBytes()
        {
            long total = 0;
            if (Parts != null) foreach (var part in Parts) total += part.Size;
            return total;
        }
    }

    internal sealed class LibraryUpdateDelta : LibraryUpdateFile
    {
        [JsonPropertyName("from_db_version")] public int FromDbVersion { get; set; }
        [JsonPropertyName("from_sha256")] public string FromSha256 { get; set; } = "";
    }

    internal sealed class LibraryUpdatePart
    {
        [JsonPropertyName("url")] public string Url { get; set; } = "";
        [JsonPropertyName("size")] public long Size { get; set; }
        [JsonPropertyName("sha256")] public string Sha256 { get; set; } = "";
    }

    [JsonSerializable(typeof(LibraryUpdateManifest))]
    internal sealed partial class LibraryUpdateManifestJsonContext : JsonSerializerContext;
}
