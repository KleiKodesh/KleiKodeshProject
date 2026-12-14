using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Xml.Linq;

namespace KitveiHakodesh.Core.SeforimLibraryDownload
{
    /// <summary>
    /// Otzaria's releases read from plain github.com pages and files - the Atom feed, the
    /// "releases/latest" redirect, and release files by their fixed names - never the GitHub API,
    /// whose anonymous limit (60 calls an hour, shared by everyone behind a filter's address) is
    /// often used up. Every answer here is strict: anything unexpected returns null, and the
    /// caller then asks the API (<see cref="SeforimLibraryReleaseFeed"/>), so a check is never weaker.
    ///
    /// Sizes and sha256 come from the release's own manifests (the split manifest, the patch
    /// manifest); every file's size is confirmed by a HEAD of the file itself.
    /// </summary>
    public sealed class SeforimLibraryReleasePages
    {
        public const string SeforimLibraryRepo = "Otzaria/SeforimLibrary";

        /// <summary>The newest schema known today; probing starts here and goes up while schemas are found.</summary>
        internal const int KnownSchema = 7;

        /// <summary>Stable library releases only: "v43-20261212161059". Vectors, ledgers and pipeline
        /// releases (all pre-releases) never match.</summary>
        private static readonly Regex LibraryTag = new Regex(@"^v(\d+)-\d{14}$", RegexOptions.CultureInvariant);

        /// <summary>A tag as it may appear in a URL path segment (no slash, no escapes needed).</summary>
        private static readonly Regex SafeTag = new Regex(@"^[A-Za-z0-9][A-Za-z0-9._-]*$", RegexOptions.CultureInvariant);

        private static readonly XNamespace Atom = "http://www.w3.org/2005/Atom";

        private readonly HttpClient _http;

        public SeforimLibraryReleasePages(HttpClient http)
        {
            _http = http ?? throw new ArgumentNullException(nameof(http));
        }

        public static string DownloadUrl(string repo, string tag, string name) =>
            $"https://github.com/{repo}/releases/download/{Uri.EscapeDataString(tag)}/{Uri.EscapeDataString(name)}";

        // -- Newest library release ------------------------------------------------------

        /// <summary>
        /// The newest stable library release's tag, or null when the pages cannot say for sure.
        /// The Atom feed lists releases newest first but does not mark pre-releases or say which is
        /// "latest"; so the newest library tag in it (exactly one with the highest version) must also
        /// be what github.com/.../releases/latest redirects to - GitHub's latest is never a draft or
        /// a pre-release. Any disagreement (a newer non-library release made "latest", the feed's
        /// window of 10 entries holding no library tag) = null.
        /// </summary>
        public async Task<string?> NewestLibraryTagAsync(CancellationToken cancellationToken)
        {
            XDocument feed;
            using (var response = await _http.GetAsync($"https://github.com/{SeforimLibraryRepo}/releases.atom", cancellationToken).ConfigureAwait(false))
            {
                response.EnsureSuccessStatusCode();
                await using var body = await response.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
                feed = await XDocument.LoadAsync(body, LoadOptions.None, cancellationToken).ConfigureAwait(false);
            }
            if (feed.Root?.Name != Atom + "feed") return null;

            var tags = feed.Root.Elements(Atom + "entry")
                .SelectMany(e => e.Elements(Atom + "link"))
                .Select(l => TagOfReleaseUrl((string?)l.Attribute("href")))
                .Where(t => t != null && LibraryTag.IsMatch(t))
                .Select(t => t!)
                .Distinct(StringComparer.Ordinal)
                .ToList();
            if (tags.Count == 0) return null;
            int newest = tags.Max(SeforimLibraryReleaseFeed.VersionOfTag);
            var top = tags.Where(t => SeforimLibraryReleaseFeed.VersionOfTag(t) == newest).ToList();
            if (top.Count != 1) return null;

            string? latest = await LatestTagAsync(SeforimLibraryRepo, cancellationToken).ConfigureAwait(false);
            return string.Equals(latest, top[0], StringComparison.Ordinal) ? top[0] : null;
        }

        /// <summary>The tag github.com/<paramref name="repo"/>/releases/latest redirects to (the newest
        /// release that is neither a draft nor a pre-release), or null when it does not redirect to one.</summary>
        public async Task<string?> LatestTagAsync(string repo, CancellationToken cancellationToken)
        {
            using var request = new HttpRequestMessage(HttpMethod.Head, $"https://github.com/{repo}/releases/latest");
            using var response = await _http.SendAsync(request, cancellationToken).ConfigureAwait(false);
            Uri? final;
            if ((int)response.StatusCode is >= 300 and < 400)
                final = response.Headers.Location is { } loc
                    ? (loc.IsAbsoluteUri ? loc : new Uri(request.RequestUri!, loc))
                    : null;
            else
            {
                response.EnsureSuccessStatusCode();
                final = response.RequestMessage?.RequestUri;
            }
            if (final == null || !string.Equals(final.Host, "github.com", StringComparison.OrdinalIgnoreCase)) return null;
            string prefix = $"/{repo}/releases/tag/";
            if (!final.AbsolutePath.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return null;
            string tag = Uri.UnescapeDataString(final.AbsolutePath.Substring(prefix.Length));
            return SafeTag.IsMatch(tag) ? tag : null;
        }

        private static string? TagOfReleaseUrl(string? href)
        {
            if (string.IsNullOrEmpty(href)) return null;
            const string marker = "/releases/tag/";
            int at = href.LastIndexOf(marker, StringComparison.Ordinal);
            if (at < 0) return null;
            string tag = Uri.UnescapeDataString(href.Substring(at + marker.Length));
            return SafeTag.IsMatch(tag) ? tag : null;
        }

        // -- Files -------------------------------------------------------------------------

        /// <summary>The size of a release file by HEAD; null when GitHub answers 404 (no such file).
        /// Any other failure, or no size, throws.</summary>
        public async Task<long?> SizeOfAsync(string url, CancellationToken cancellationToken)
        {
            using var request = new HttpRequestMessage(HttpMethod.Head, url);
            using var response = await _http.SendAsync(request, cancellationToken).ConfigureAwait(false);
            if (response.StatusCode == HttpStatusCode.NotFound) return null;
            response.EnsureSuccessStatusCode();
            long size = response.Content.Headers.ContentLength ?? throw new InvalidDataException($"{url}: no size");
            if (size <= 0) throw new InvalidDataException($"{url}: size {size}");
            return size;
        }

        /// <summary>A small text file (a manifest); null on 404.</summary>
        private async Task<string?> TextOfAsync(string url, CancellationToken cancellationToken)
        {
            using var response = await _http.GetAsync(url, cancellationToken).ConfigureAwait(false);
            if (response.StatusCode == HttpStatusCode.NotFound) return null;
            response.EnsureSuccessStatusCode();
            return await response.Content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false);
        }

        // -- The library of a release ------------------------------------------------------

        /// <summary>
        /// The library <paramref name="tag"/> carries, as <see cref="SeforimLibraryReleaseFeed.DatabaseOfAsync"/>
        /// would pick it from the API's asset list, or null when the files cannot establish it with
        /// every part's size and sha256:
        /// - the highest schema with any library file (probed up from <see cref="KnownSchema"/> until two
        ///   schemas in a row have none, else down to 1);
        /// - a single-file archive there: null (its sha256 is published only by the API);
        /// - parts without a manifest: null (the same);
        /// - the split manifest must parse (format, names, sizes summing up) and every part it names must
        ///   exist with exactly its size.
        /// </summary>
        public async Task<SeforimLibraryDatabaseArchive?> DatabaseOfTagAsync(string tag, CancellationToken cancellationToken)
        {
            int version = SeforimLibraryReleaseFeed.VersionOfTag(tag);
            if (!LibraryTag.IsMatch(tag) || version <= 0) return null;

            int? schema = null;
            int misses = 0;
            for (int s = KnownSchema; s <= KnownSchema + 50 && misses < 2; s++)
            {
                if (await HasAnyLibraryFileAsync(tag, s, cancellationToken).ConfigureAwait(false)) { schema = s; misses = 0; }
                else misses++;
            }
            for (int s = KnownSchema - 1; schema == null && s >= 1; s--)
                if (await HasAnyLibraryFileAsync(tag, s, cancellationToken).ConfigureAwait(false)) schema = s;
            if (schema == null) return null;

            string archiveName = ArchiveName(schema.Value);
            if (await SizeOfAsync(DownloadUrl(SeforimLibraryRepo, tag, archiveName), cancellationToken).ConfigureAwait(false) != null)
                return null; // one file: no sha256 outside the API

            string? json = await TextOfAsync(DownloadUrl(SeforimLibraryRepo, tag, archiveName + ".manifest.json"), cancellationToken).ConfigureAwait(false);
            if (json == null) return null; // parts with no manifest: no sha256 outside the API
            var manifest = SeforimLibrarySplitManifest.Parse(json, archiveName);
            if (manifest == null) return null;

            var parts = new List<SeforimLibraryReleaseAsset>();
            foreach (var part in manifest.Parts)
            {
                string url = DownloadUrl(SeforimLibraryRepo, tag, part.Name);
                long? size = await SizeOfAsync(url, cancellationToken).ConfigureAwait(false);
                if (size != part.Size) return null;
                parts.Add(new SeforimLibraryReleaseAsset(part.Name, part.Size, url, part.Sha256));
            }
            return new SeforimLibraryDatabaseArchive(tag, version, schema.Value, archiveName, manifest.Size, manifest.Sha256, parts);
        }

        private async Task<bool> HasAnyLibraryFileAsync(string tag, int schema, CancellationToken cancellationToken)
        {
            string archiveName = ArchiveName(schema);
            foreach (string name in new[] { archiveName + ".manifest.json", archiveName, archiveName + ".part-000" })
                if (await SizeOfAsync(DownloadUrl(SeforimLibraryRepo, tag, name), cancellationToken).ConfigureAwait(false) != null)
                    return true;
            return false;
        }

        private static string ArchiveName(int schema) =>
            $"seforim-schema{schema.ToString(CultureInfo.InvariantCulture)}.db.zst";

        // -- One-patch update ---------------------------------------------------------------

        /// <summary>
        /// The direct patch <paramref name="localVersion"/> -> the version of <paramref name="tag"/>
        /// (patch-vA-vB.db.zst.manifest.json in that release), or null when there is none the planner
        /// would take as the whole route: the manifest must parse, name exactly these versions, be
        /// applicable here, start at the local schema (when known), and its patch file must exist with
        /// exactly the manifest's size. One patch is always the shortest route, so the planner's answer
        /// from the API would be this same step. The asset carries the manifest's sha256.
        /// </summary>
        public async Task<SeforimLibraryPatchStep?> DirectPatchAsync(string tag, int localVersion, int? localSchema, CancellationToken cancellationToken)
        {
            int target = SeforimLibraryReleaseFeed.VersionOfTag(tag);
            if (!LibraryTag.IsMatch(tag) || localVersion <= 0 || localVersion >= target) return null;
            string name = string.Create(CultureInfo.InvariantCulture, $"patch-v{localVersion}-v{target}.db.zst.manifest.json");
            string? json = await TextOfAsync(DownloadUrl(SeforimLibraryRepo, tag, name), cancellationToken).ConfigureAwait(false);
            if (json == null) return null;
            var manifest = SeforimLibraryPatchManifest.Parse(json);
            if (manifest == null || !manifest.IsApplicable) return null;
            if (manifest.FromVersion != localVersion || manifest.ToVersion != target) return null;
            if (localSchema != null && manifest.FromSchemaVersion != localSchema) return null;

            var file = manifest.PatchFiles[0];
            if (!IsBareName(file.File) || file.Size <= 0 || !Regex.IsMatch(file.Sha256, "^[0-9a-fA-F]{64}$", RegexOptions.CultureInvariant))
                return null;
            string url = DownloadUrl(SeforimLibraryRepo, tag, file.File);
            long? size = await SizeOfAsync(url, cancellationToken).ConfigureAwait(false);
            if (size != file.Size) return null;
            return new SeforimLibraryPatchStep(tag, manifest,
                new SeforimLibraryReleaseAsset(file.File, file.Size, url, file.Sha256.ToLowerInvariant()));
        }

        private static bool IsBareName(string name) =>
            name.Length > 0 && name != "." && name != ".." && name.IndexOfAny(new[] { '/', '\\' }) < 0;
    }
}
