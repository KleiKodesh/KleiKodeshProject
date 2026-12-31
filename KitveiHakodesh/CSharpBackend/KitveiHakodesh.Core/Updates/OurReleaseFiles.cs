#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace KitveiHakodesh.Core.Updates
{
    /// <summary>A file of one of our releases, and what it must hash to.</summary>
    public sealed class OurReleaseFile
    {
        public string Name = "";
        public string Url = "";
        /// <summary>Lowercase hex sha256; never empty (a file with no known hash is never offered).</summary>
        public string Sha256 = "";
        /// <summary>Published size; -1 when the source (SHA256SUMS) does not say - then the
        /// response's Content-Length is required to match what arrives.</summary>
        public long Size = -1;
    }

    /// <summary>One of our releases: its tag, title (API path only) and checked files.</summary>
    public sealed class OurRelease
    {
        public string Tag = "";
        /// <summary>The release title; null when read from SHA256SUMS (no API).</summary>
        public string? Title;
        /// <summary>True when the files came from the GitHub API fallback (old release without SHA256SUMS).</summary>
        public bool FromApi;
        public Dictionary<string, OurReleaseFile> Files = new Dictionary<string, OurReleaseFile>(StringComparer.Ordinal);

        public OurReleaseFile? File(string name) => Files.TryGetValue(name, out var f) ? f : null;
    }

    /// <summary>
    /// Reads OUR releases (KleiKodesh/KleiKodeshProject) without the anonymous GitHub API
    /// (60 calls an hour, shared by everyone behind one filter address): the tag from the
    /// github.com /releases/latest redirect, the files from /releases/download/TAG/NAME, and
    /// their sha256 from the SHA256SUMS asset the release workflows publish. A release without
    /// SHA256SUMS (published before it existed), or a failed redirect, falls back to the API,
    /// whose assets carry GitHub's own sha256 digest. A file whose hash is not known from one
    /// of the two is never offered, so nothing is ever installed unchecked.
    ///
    /// Shared by the service (Updater), Core (BiographiesDbUpdater) and the Word add-in
    /// (linked into KitveiHakodeshLib, net48): plain C#, JsonDocument only (AOT-safe).
    /// </summary>
    public static class OurReleaseFiles
    {
        public const string Repo = "KleiKodesh/KleiKodeshProject";
        public const string SumsName = "SHA256SUMS";
        private const string Site = "https://github.com/" + Repo;
        private const string Api = "https://api.github.com/repos/" + Repo;
        private const int MaxSumsBytes = 256 * 1024;

        private static readonly Regex TagPattern = new Regex("^[A-Za-z0-9._-]+$", RegexOptions.CultureInvariant);
        private static readonly Regex SumsLine = new Regex("^([0-9a-fA-F]{64}) [ *](.+)$", RegexOptions.CultureInvariant);

        public static string DownloadUrl(string tag, string name) =>
            Site + "/releases/download/" + Uri.EscapeDataString(tag) + "/" + Uri.EscapeDataString(name);

        /// <summary>
        /// The release <paramref name="fixedTag"/> names, or the latest release when null.
        /// Throws when neither the normal path nor the API fallback gives checked files.
        /// <paramref name="log"/> hears which path was taken.
        /// </summary>
        /// Returns null when the release does not exist (404 on both paths), e.g. not published yet.
        public static async Task<OurRelease?> ReadAsync(HttpClient http, string? fixedTag, Action<string>? log, CancellationToken ct)
        {
            string normalFailure;
            bool normalNotFound = false;
            try
            {
                (string tag, Dictionary<string, OurReleaseFile>? files) = await WithinAsync(FindLimit, ct, async limited =>
                {
                    string named = fixedTag ?? await LatestTagAsync(http, limited).ConfigureAwait(false);
                    if (!TagPattern.IsMatch(named)) throw new InvalidDataException("unexpected release tag '" + named + "'");
                    return (named, await ReadSumsAsync(http, named, limited).ConfigureAwait(false));
                }).ConfigureAwait(false);
                if (files != null)
                {
                    log?.Invoke("release " + tag + ": " + SumsName + " read (" + files.Count + " files)");
                    return new OurRelease { Tag = tag, Files = files };
                }
                normalFailure = "release " + tag + " has no " + SumsName;
                normalNotFound = true;
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
            catch (Exception ex) { normalFailure = ex.Message; }
            // A tag page that does not exist (no release published) ends up here too.

            log?.Invoke(normalFailure + "; falling back to the GitHub API");
            try
            {
                return await WithinAsync(FindLimit, ct, limited => ReadFromApiAsync(http, fixedTag, limited)).ConfigureAwait(false);
            }
            catch (ReleaseNotFoundException) when (normalNotFound)
            {
                log?.Invoke("no such release (404 on both paths)");
                return null;
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
            catch (Exception ex)
            {
                throw new HttpRequestException("update source unavailable: " + normalFailure + "; GitHub API: " + ex.Message, ex);
            }
        }

        /// <summary>How long each way of finding out about a release (the normal path, the API) may take: small requests.</summary>
        private static readonly TimeSpan FindLimit = TimeSpan.FromSeconds(20);

        /// <summary>How long the optional size question may take.</summary>
        private static readonly TimeSpan SizeLimit = TimeSpan.FromSeconds(10);

        /// <summary>How long a download may go without a single byte arriving.</summary>
        private static readonly TimeSpan StallLimit = TimeSpan.FromMinutes(2);

        /// <summary>Runs one step; a connection that hangs ends it as a TimeoutException.</summary>
        private static async Task<T> WithinAsync<T>(TimeSpan time, CancellationToken ct, Func<CancellationToken, Task<T>> step)
        {
            using (var limit = CancellationTokenSource.CreateLinkedTokenSource(ct))
            {
                limit.CancelAfter(time);
                try { return await step(limit.Token).ConfigureAwait(false); }
                catch (Exception) when (limit.IsCancellationRequested && !ct.IsCancellationRequested)
                {
                    throw new TimeoutException("no answer within " + time.TotalSeconds + " s");
                }
            }
        }

        /// <summary>Ends a waiting read: .NET Framework's network stream ignores the token once a read waits.
        /// Runs on a timer thread, where an exception would end the process (Word).</summary>
        private static void Abort(HttpResponseMessage response)
        {
            try { response.Dispose(); } catch (Exception) { /* the connection is being dropped anyway */ }
        }

        /// <summary>The latest release's tag, from where github.com/.../releases/latest redirects to.</summary>
        public static async Task<string> LatestTagAsync(HttpClient http, CancellationToken ct)
        {
            using (var request = new HttpRequestMessage(HttpMethod.Head, Site + "/releases/latest"))
            using (var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false))
            {
                // A client that follows redirects ends on the tag page; one that does not sees Location.
                Uri? final = (int)response.StatusCode >= 300 && (int)response.StatusCode < 400
                    ? response.Headers.Location
                    : response.RequestMessage?.RequestUri;
                if ((int)response.StatusCode >= 400) throw new HttpRequestException("releases/latest: HTTP " + (int)response.StatusCode);
                if (final != null && !final.IsAbsoluteUri) final = new Uri(new Uri(Site), final);
                const string marker = "/" + Repo + "/releases/tag/";
                string path = final?.AbsolutePath ?? "";
                if (final == null || !string.Equals(final.Host, "github.com", StringComparison.OrdinalIgnoreCase)
                    || !path.StartsWith(marker, StringComparison.Ordinal))
                    throw new InvalidDataException("releases/latest did not lead to a release tag (" + (final?.ToString() ?? "no URL") + ")");
                string tag = Uri.UnescapeDataString(path.Substring(marker.Length));
                if (!TagPattern.IsMatch(tag)) throw new InvalidDataException("unexpected release tag '" + tag + "'");
                return tag;
            }
        }

        /// <summary>The release's SHA256SUMS as files; null when the release has none (404).
        /// Any malformed line rejects the whole file.</summary>
        private static async Task<Dictionary<string, OurReleaseFile>?> ReadSumsAsync(HttpClient http, string tag, CancellationToken ct)
        {
            using (var response = await http.GetAsync(DownloadUrl(tag, SumsName), HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false))
            {
                if (response.StatusCode == HttpStatusCode.NotFound) return null;
                response.EnsureSuccessStatusCode();
                byte[] bytes;
                using (ct.Register(() => Abort(response)))
                using (var body = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                using (var buffer = new MemoryStream())
                {
                    byte[] chunk = new byte[16384];
                    int read;
                    while ((read = await body.ReadAsync(chunk, 0, chunk.Length, ct).ConfigureAwait(false)) > 0)
                    {
                        buffer.Write(chunk, 0, read);
                        if (buffer.Length > MaxSumsBytes) throw new InvalidDataException(SumsName + " is too large");
                    }
                    bytes = buffer.ToArray();
                }
                return ParseSums(new UTF8Encoding(false, true).GetString(bytes), tag);
            }
        }

        /// <summary>Standard sha256sum output: "HEX  NAME" (or "HEX *NAME") per line.</summary>
        public static Dictionary<string, OurReleaseFile> ParseSums(string text, string tag)
        {
            var files = new Dictionary<string, OurReleaseFile>(StringComparer.Ordinal);
            // One leading BOM (e.g. a file written by a Windows tool) is not part of the first line.
            if (text.Length > 0 && text[0] == '\uFEFF') text = text.Substring(1);
            foreach (string raw in text.Split('\n'))
            {
                string line = raw.TrimEnd('\r');
                if (line.Length == 0) continue;
                Match m = SumsLine.Match(line);
                if (!m.Success) throw new InvalidDataException(SumsName + ": malformed line '" + line + "'");
                string name = m.Groups[2].Value;
                if (name.IndexOfAny(new[] { '/', '\\' }) >= 0 || files.ContainsKey(name))
                    throw new InvalidDataException(SumsName + ": bad or repeated name '" + name + "'");
                files[name] = new OurReleaseFile
                {
                    Name = name,
                    Url = DownloadUrl(tag, name),
                    Sha256 = m.Groups[1].Value.ToLowerInvariant(),
                };
            }
            if (files.Count == 0) throw new InvalidDataException(SumsName + " is empty");
            return files;
        }

        /// <summary>The API fallback: GitHub's own sha256 digest and size per asset; assets without a digest are left out.</summary>
        private static async Task<OurRelease> ReadFromApiAsync(HttpClient http, string? fixedTag, CancellationToken ct)
        {
            string url = fixedTag == null ? Api + "/releases/latest" : Api + "/releases/tags/" + Uri.EscapeDataString(fixedTag);
            using (var request = new HttpRequestMessage(HttpMethod.Get, url))
            {
                request.Headers.Accept.ParseAdd("application/vnd.github+json");
                using (var response = await http.SendAsync(request, ct).ConfigureAwait(false))
                {
                    if (response.StatusCode == HttpStatusCode.NotFound) throw new ReleaseNotFoundException();
                    response.EnsureSuccessStatusCode();
                    string body = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                    using (var json = JsonDocument.Parse(body))
                    {
                        var root = json.RootElement;
                        var release = new OurRelease
                        {
                            Tag = Str(root, "tag_name"),
                            Title = root.TryGetProperty("name", out var n) && n.ValueKind == JsonValueKind.String ? n.GetString() : null,
                            FromApi = true,
                        };
                        if (!TagPattern.IsMatch(release.Tag)) throw new InvalidDataException("unexpected release tag '" + release.Tag + "'");
                        if (root.TryGetProperty("assets", out var assets) && assets.ValueKind == JsonValueKind.Array)
                            foreach (var a in assets.EnumerateArray())
                            {
                                string name = Str(a, "name");
                                string digest = Str(a, "digest");
                                string download = Str(a, "browser_download_url");
                                long size = a.TryGetProperty("size", out var s) && s.ValueKind == JsonValueKind.Number ? s.GetInt64() : 0;
                                if (name.Length == 0 || download.Length == 0 || size <= 0) continue;
                                if (!digest.StartsWith("sha256:", StringComparison.Ordinal)) continue;
                                string hex = digest.Substring("sha256:".Length).ToLowerInvariant();
                                if (hex.Length != 64 || !IsHex(hex)) continue;
                                release.Files[name] = new OurReleaseFile { Name = name, Url = download, Sha256 = hex, Size = size };
                            }
                        return release;
                    }
                }
            }
        }

        /// <summary>
        /// The release's file <paramref name="name"/>, or null. On the SHA256SUMS path its size is
        /// filled from a HEAD (Content-Length after the redirect), so a size pre-check can skip
        /// hashing and logs show the real size; no length (or a failed HEAD) leaves -1.
        /// </summary>
        public static async Task<OurReleaseFile?> FileWithSizeAsync(HttpClient http, OurRelease release, string name, CancellationToken ct)
        {
            OurReleaseFile? file = release.File(name);
            if (file == null || file.Size > 0) return file;
            try
            {
                using (var request = new HttpRequestMessage(HttpMethod.Head, file.Url))
                using (var response = await WithinAsync(SizeLimit, ct,
                    limited => http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, limited)).ConfigureAwait(false))
                {
                    long? length = response.Content.Headers.ContentLength;
                    if (response.IsSuccessStatusCode && length.HasValue && length.Value > 0) file.Size = length.Value;
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
            catch (Exception) { /* size stays unknown; the download's Content-Length and sha256 still decide */ }
            return file;
        }

        /// <summary>
        /// Downloads <paramref name="file"/> to <paramref name="path"/> and checks its size and
        /// sha256; throws (and leaves the bad file for the caller's cleanup) when either is off.
        /// <paramref name="progress"/> gets (received, total) per buffer; total is -1 when unknown.
        /// Throws a TimeoutException when no byte arrives for <see cref="StallLimit"/>.
        /// </summary>
        public static async Task DownloadCheckedAsync(HttpClient http, OurReleaseFile file, string path,
            Action<long, long>? progress, CancellationToken ct)
        {
            long received = 0, total;
            using (var response = await WithinAsync(StallLimit, ct,
                limited => http.GetAsync(file.Url, HttpCompletionOption.ResponseHeadersRead, limited)).ConfigureAwait(false))
            {
                response.EnsureSuccessStatusCode();
                long? length = response.Content.Headers.ContentLength;
                if (file.Size > 0 && length.HasValue && length.Value != file.Size)
                    throw new InvalidDataException(file.Name + ": server sends " + length.Value + " bytes, release says " + file.Size);
                total = file.Size > 0 ? file.Size : length ?? -1;
                progress?.Invoke(0, total);
                using (var stall = CancellationTokenSource.CreateLinkedTokenSource(ct))
                using (stall.Token.Register(() => Abort(response)))
                using (var source = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                using (var destination = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    byte[] buffer = new byte[81920];
                    int read;
                    while (true)
                    {
                        stall.CancelAfter(StallLimit);
                        try { read = await source.ReadAsync(buffer, 0, buffer.Length, stall.Token).ConfigureAwait(false); }
                        catch (Exception) when (stall.IsCancellationRequested && !ct.IsCancellationRequested)
                        {
                            throw new TimeoutException(file.Name + ": the download stalled");
                        }
                        if (read <= 0) break;
                        await destination.WriteAsync(buffer, 0, read, ct).ConfigureAwait(false);
                        received += read;
                        if (total > 0 && received > total) throw new InvalidDataException(file.Name + ": more than " + total + " bytes arrived");
                        progress?.Invoke(received, total);
                    }
                }
            }
            if (total > 0 && received != total)
                throw new IOException(file.Name + ": download incomplete: " + received + " of " + total + " bytes");
            string got = Sha256OfFile(path);
            if (!string.Equals(got, file.Sha256, StringComparison.Ordinal))
                throw new InvalidDataException(file.Name + ": sha256 mismatch (got " + got + ", expected " + file.Sha256 + ")");
        }

        /// <summary>True when the file on disk is exactly <paramref name="file"/> (size when known, and sha256).</summary>
        public static bool FileMatches(string path, OurReleaseFile file)
        {
            try
            {
                if (!System.IO.File.Exists(path)) return false;
                if (file.Size > 0 && new FileInfo(path).Length != file.Size) return false;
                return string.Equals(Sha256OfFile(path), file.Sha256, StringComparison.Ordinal);
            }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
        }

        public static string Sha256OfFile(string path)
        {
            using (var sha = SHA256.Create())
            using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 81920))
            {
                byte[] hash = sha.ComputeHash(stream);
                var hex = new StringBuilder(64);
                foreach (byte b in hash) hex.Append(b.ToString("x2"));
                return hex.ToString();
            }
        }

        private static string Str(JsonElement e, string name) =>
            e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";

        private static bool IsHex(string s)
        {
            foreach (char c in s)
                if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
            return true;
        }
    }

    /// <summary>The GitHub API answered 404: no such release.</summary>
    public sealed class ReleaseNotFoundException : HttpRequestException
    {
        public ReleaseNotFoundException() : base("no published release (404)") { }
    }
}
