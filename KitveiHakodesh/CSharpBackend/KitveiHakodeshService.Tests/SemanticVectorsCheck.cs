using System.Net;
using System.Net.Http.Headers;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using KitveiHakodesh.Core.SeforimLibraryDownload;
using KitveiHakodesh.Core.SemanticSearch;
using KitveiHakodesh.Search.Semantic;
using Microsoft.Data.Sqlite;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Otzaria's vectors over the network, through the app's own code (SemanticSearchLibrary, SemanticVectorsInstall) and the
/// engine: <c>--semantic-vectors-live &lt;fixture.json&gt; &lt;native library&gt;</c>, on the engine's test library
/// (dev/semantic-test-library: a set of library v30, a base and a delta of v31, a mock model). A stand-in for GitHub inside
/// the app's HttpClient answers from the fixture's mirror folder, and can be offline, cut a download, rename the releases
/// or change what a release says. Checks: plan, install, a cancel, a stop and its resume, an update by delta, repair, no space,
/// offline, the catalog's changed prefix, old releases without the new files, an earlier set replaced, a set of another
/// library version, a library that is not Otzaria's, Otzaria's own set left alone. Returns the failure count.
/// </summary>
internal static class SemanticVectorsCheck
{
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    /// <summary>GitHub (the API, the release pages, the files) and the catalog, from the engine's mirror folder.</summary>
    private sealed class StandIn : HttpMessageHandler
    {
        private readonly string _dir;
        private readonly JsonObject _files;
        private readonly JsonArray _releases;
        private readonly string _catalogUrl;
        public readonly List<string> Log = new();
        public bool Offline;
        /// <summary>GitHub's API refuses for now, as it does past its hourly count.</summary>
        public bool RateLimited;
        /// <summary>Called when half of an index was sent; its download then stands still until it is cancelled.</summary>
        public Action? HalfSent;
        /// <summary>Changes the catalog or a release before it is sent.</summary>
        public Action<JsonObject>? EditCatalog, EditRelease;
        /// <summary>The prefix of the releases' tags as published now ("" = the fixture's own).</summary>
        public string Prefix = "";
        public const string FixturePrefix = "vectors-test-p64-";

        public StandIn(string mirrorDir, string catalogUrl)
        {
            _dir = mirrorDir; _catalogUrl = catalogUrl;
            var index = JsonNode.Parse(File.ReadAllText(Path.Combine(mirrorDir, SemanticVectorsInstall.MirrorIndexName)))!;
            _files = index["files"]!.AsObject();
            _releases = JsonNode.Parse(File.ReadAllText(Path.Combine(mirrorDir, "releases.json")))!.AsArray();
        }

        private JsonNode Release(JsonNode r)
        {
            var copy = r.DeepClone().AsObject();
            string tag = copy["tag_name"]!.GetValue<string>();
            if (Prefix.Length > 0 && tag.StartsWith(FixturePrefix, StringComparison.Ordinal)) copy["tag_name"] = Prefix + tag[FixturePrefix.Length..];
            if (tag.StartsWith(FixturePrefix, StringComparison.Ordinal)) EditRelease?.Invoke(copy);
            return copy;
        }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            string url = request.RequestUri!.AbsoluteUri;
            long from = request.Headers.Range?.Ranges.FirstOrDefault()?.From ?? 0;
            lock (Log) Log.Add($"{request.Method} {url}" + (from > 0 ? $" from {from}" : ""));
            if (Offline) throw new HttpRequestException("No such host is known");
            if (RateLimited && request.RequestUri.AbsolutePath.Contains("/releases", StringComparison.Ordinal))
            {
                var refused = new HttpResponseMessage(HttpStatusCode.Forbidden) { Content = new ByteArrayContent([]) };
                refused.Headers.Add("x-github-request-id", "TEST:1");
                refused.Headers.Add("x-ratelimit-remaining", "0");
                refused.Headers.Add("x-ratelimit-reset", DateTimeOffset.UtcNow.AddHours(1).ToUnixTimeSeconds().ToString(System.Globalization.CultureInfo.InvariantCulture));
                return refused;
            }
            byte[]? body = null;
            string path = request.RequestUri.AbsolutePath;
            int tagAt = path.IndexOf("/releases/tags/", StringComparison.Ordinal), pageAt = path.IndexOf("/releases/tag/", StringComparison.Ordinal);
            if (tagAt >= 0 || pageAt >= 0)
            {
                string tag = Uri.UnescapeDataString(path[(tagAt >= 0 ? tagAt + 15 : pageAt + 14)..]);
                var found = _releases.Select(r => Release(r!)).FirstOrDefault(r => r["tag_name"]!.GetValue<string>() == tag);
                if (found != null) body = Encoding.UTF8.GetBytes(found.ToJsonString());
            }
            else if (path.EndsWith("/releases", StringComparison.Ordinal))
                body = Encoding.UTF8.GetBytes(("&" + request.RequestUri.Query.TrimStart('?') + "&").Contains("&page=1&", StringComparison.Ordinal)
                    ? new JsonArray(_releases.Select(r => (JsonNode?)Release(r!)).ToArray()).ToJsonString() : "[]");
            else if (_files[url] is { } file)
            {
                body = await File.ReadAllBytesAsync(Path.Combine(_dir, file["path"]!.GetValue<string>()), ct);
                if (url == _catalogUrl && EditCatalog != null)
                {
                    var catalog = JsonNode.Parse(body)!.AsObject();
                    EditCatalog(catalog);
                    body = Encoding.UTF8.GetBytes(catalog.ToJsonString());
                }
            }
            if (body == null)
            {
                var missing = new HttpResponseMessage(HttpStatusCode.NotFound) { Content = new ByteArrayContent([]) };
                missing.Headers.Add("x-github-request-id", "TEST:1");
                return missing;
            }
            if (from > 0 && from >= body.Length) return new HttpResponseMessage(HttpStatusCode.RequestedRangeNotSatisfiable) { Content = new ByteArrayContent([]) };
            var response = new HttpResponseMessage(from > 0 ? HttpStatusCode.PartialContent : HttpStatusCode.OK);
            byte[] rest = body[(int)from..];
            response.Content = HalfSent is { } told && url.EndsWith(".zst", StringComparison.Ordinal)
                ? new StreamContent(new HalfStream(rest, told)) : new ByteArrayContent(rest);
            response.Content.Headers.ContentLength = rest.Length;
            if (from > 0) response.Content.Headers.ContentRange = new ContentRangeHeaderValue(from, body.Length - 1, body.Length);
            return response;
        }

        /// <summary>Gives half of the bytes, says so, and then nothing until the read is cancelled.</summary>
        private sealed class HalfStream(byte[] bytes, Action told) : MemoryStream(bytes[..(bytes.Length / 2)])
        {
            public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
            {
                int n = Read(buffer.Span);
                if (n > 0) return n;
                await Task.Delay(500, ct); // what was sent is taken by the engine before the cancel
                told();
                await Task.Delay(Timeout.Infinite, ct);
                return 0;
            }
            public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken ct) => ReadAsync(buffer.AsMemory(offset, count), ct).AsTask();
        }
    }

    public static int Live(string fixturePath, string native)
    {
        _failures = 0;
        string nativePath = Path.GetFullPath(native);
        NativeLibrary.SetDllImportResolver(typeof(SemanticEngine).Assembly,
            (name, _, _) => name == "seforim_search_native" ? NativeLibrary.Load(nativePath) : IntPtr.Zero);
        using var doc = JsonDocument.Parse(File.ReadAllText(fixturePath));
        var fx = doc.RootElement;
        var source = new SemanticVectorsSource
        {
            CatalogUrl = fx.GetProperty("catalog_url").GetString()!, ApiBase = fx.GetProperty("api_base").GetString()!, WebBase = fx.GetProperty("web_base").GetString()!,
        };
        string mirror = fx.GetProperty("mirror_dir").GetString()!, fixtureVectors = fx.GetProperty("vectors_dir").GetString()!;
        // The fixture's book 1 is left out (CombinedSearchCheck); each book's lines in its order.
        var lines = new List<(long Book, string Text)>();
        foreach (var l in fx.GetProperty("lines").EnumerateArray())
            if (l[0].GetInt64() != 1) lines.Add((l[0].GetInt64(), l[1].GetString()!));

        string root = Path.Combine(Path.GetTempPath(), "vectors-live-" + Guid.NewGuid().ToString("N"));
        Environment.SetEnvironmentVariable("KHS_APP_ROOT", Path.Combine(root, "app"));
        string target = SemanticVectorsInstall.TargetDir;
        var github = new StandIn(mirror, source.CatalogUrl);
        using var http = new HttpClient(github);
        try
        {
            // The library this app downloads itself, with a set of the earlier format this app installed beside it.
            string db = SeforimLibraryDownloadLocations.DatabasePath;
            var ids = CombinedSearchCheck.CreateDb(Path.GetDirectoryName(db)!, 30, lines);
            string old = OtzariaSemanticPack.VectorsDir(db), oldModel = OtzariaSemanticPack.ModelDir(db, OtzariaSemanticModel.Meivin);
            Directory.CreateDirectory(old);
            File.WriteAllText(Path.Combine(old, "set.json"), OldSet());
            File.WriteAllText(Path.Combine(old, "CURRENT"), OldPointer);
            Directory.CreateDirectory(oldModel);
            foreach (var f in new[] { OtzariaSemanticModel.Meivin.GraphFileName, "tokenizer.json", "model.json" }) File.WriteAllText(Path.Combine(oldModel, f), "");
            using var library = new SemanticSearchLibrary(http, source);

            Console.WriteLine("== Offline");
            github.Offline = true;
            library.CheckForUpdatesAsync(default, db).Wait();
            var status = library.Status(db);
            Check(status.CheckErrorCode == "network" && !status.UpdateAvailable, $"offline is said ({status.CheckErrorCode}, {status.CheckError})");
            github.Offline = false;

            Console.WriteLine("== The plan");
            library.CheckForUpdatesAsync(default, db).Wait();
            status = library.Status(db);
            Check(status.UpdateAvailable && status.AvailableBytes > 0 && status.CheckErrorCode == null, $"the new set is offered over the earlier one ({status.AvailableTag}, {status.AvailableBytes} bytes, {status.CheckErrorCode})");
            Check(status.Pack is { Fits: true, SameRelease: true } && status.Pack.ModelId == OtzariaSemanticModel.Meivin.FamilyId, "the earlier set is the one searched until then");
            Check(!Directory.Exists(target), "nothing written by the check");
            Check(!library.ShouldUpdateVectors(db), "the same library version: not replaced without the user's click");

            Console.WriteLine("== No space: said, nothing taken away");
            github.EditRelease = r => { foreach (var a in r["assets"]!.AsArray()) if (a!["name"]!.GetValue<string>().EndsWith(".olk", StringComparison.Ordinal)) a["size"] = 1L << 52; };
            var end = Install(library, db);
            Check(end is { Phase: "failed", ErrorCode: "noSpace" }, $"no space: {end.Phase} {end.ErrorCode} {end.Error}");
            Check(File.Exists(Path.Combine(old, "CURRENT")), "the earlier set is still there");
            github.EditRelease = null;

            Console.WriteLine("== The user's cancel in the middle: nothing of it stays");
            github.HalfSent = library.CancelInstall;
            end = Install(library, db);
            Check(end.Phase == "cancelled" && !Directory.Exists(target), $"cancelled: {end.Phase} {end.Error}, our folder is gone: {!Directory.Exists(target)}");
            Check(File.Exists(Path.Combine(old, "CURRENT")), "the earlier set is still there");

            Console.WriteLine("== The service stops in the middle, then the rest at the next start");
            using (var stopped = new SemanticSearchLibrary(http, source))
            {
                github.HalfSent = stopped.Dispose;
                end = Install(stopped, db);
                Check(end.Phase == "cancelled", "stopped: " + end.Phase + " " + end.Error);
            }
            github.HalfSent = null;
            status = library.Status(db);
            Check(status.CanRemove && status.RemovableBytes > 0 && File.Exists(Path.Combine(old, "CURRENT")), "the half-done download can be removed; the earlier set is still there");
            lock (github.Log) github.Log.Clear();
            end = Install(library, db);
            Check(end.Phase == "installed", $"installed: {end.Phase} {end.ErrorCode} {end.Error}");
            Check(github.Log.Any(l => l.Contains(".zst from ", StringComparison.Ordinal)), "the download went on from where it stopped");
            Check(!Directory.Exists(old) && !Directory.Exists(oldModel), "our earlier set and its model are gone");
            status = library.Status(db);
            Check(status is { Ready: true, UpdateAvailable: false, VectorsBehind: false } && status.Pack is { Source: "app", InstalledByApp: true, Pack: 30 }, $"ours serves the library ({status.Pack.Source} v{status.Pack.Pack})");
            Check(First(library, db, lines[0].Text) == ids[0], "a line finds itself");
            library.CheckForUpdatesAsync(default, db).Wait();
            Check(library.Status(db) is { UpdateAvailable: false, CheckErrorCode: null }, "up to date");

            Console.WriteLine("== A library that is not Otzaria's: never searched with Otzaria's set");
            string zayitDir = Path.Combine(root, "zayit");
            CombinedSearchCheck.CreateDb(zayitDir, null, lines);
            File.WriteAllText(Path.Combine(zayitDir, "release_info.txt"), "v3-20261012193827");
            string zayit = Path.Combine(zayitDir, "seforim.db");
            using (var probe = new SemanticEngineSource())
                Check(probe.Find(zayit).Length == 0 && probe.Find(db) is [var only] && only == target, "no set for a Zayit library, ours for Otzaria's");
            Check(!library.Search(zayit, new SemanticSearchRequest { Query = lines[0].Text }).Ready, "its search says it is not ready");

            Console.WriteLine("== Ours does not open while Otzaria's is sound: Otzaria's serves, ours is repaired");
            string otzariaDb = Path.Combine(root, "otzaria", "books", "seforim.db");
            CombinedSearchCheck.CreateDb(Path.GetDirectoryName(otzariaDb)!, 30, lines);
            string tandem = OtzariaSemanticPack.VectorsDir(otzariaDb);
            CombinedSearchCheck.CopyDir(fixtureVectors, tandem);
            var before = CombinedSearchCheck.Snapshot(tandem);
            library.VectorsInstalled(db); // closed: nothing holds the files
            Check(library.Status(otzariaDb).Pack.Source == "app", "both sound: ours is taken");
            library.VectorsInstalled(db);
            foreach (var index in Directory.EnumerateFiles(Path.Combine(target, "segments"), "*.faiss")) File.WriteAllBytes(index, [0]);
            status = library.Status(otzariaDb);
            Check(status is { Ready: true, Pack.Source: "library" } && First(library, otzariaDb, lines[0].Text) == ids[0], $"Otzaria's serves ({status.Pack.Source})");
            library.CheckForUpdatesAsync(default, otzariaDb).Wait();
            Check(library.Status(otzariaDb).UpdateAvailable && library.ShouldUpdate(otzariaDb), "ours is to be repaired by itself");
            end = Install(library, otzariaDb);
            Check(end.Phase == "installed" && library.Status(otzariaDb).Pack.Source == "app" && First(library, otzariaDb, lines[0].Text) == ids[0], $"repaired, and ours serves again ({end.Phase} {end.ErrorCode} {end.Error})");
            Check(CombinedSearchCheck.SameSnapshot(before, CombinedSearchCheck.Snapshot(tandem)), "Otzaria's folder unchanged");

            Console.WriteLine("== Nothing of ours is opened while it is being removed");
            using (var probe = new SemanticEngineSource())
            {
                bool first = probe.Serves(db), held;
                using (probe.Hold()) held = probe.Serves(db) || probe.Status(db) != null || probe.Search(db, new SemanticSearchRequest { Query = lines[0].Text }) != null;
                Check(first && !held && probe.Serves(db), "served before and after, not during");
            }

            Console.WriteLine("== An earlier set of ours beside a library of Otzaria's, while Otzaria downloads its own there");
            string besideDb = Path.Combine(root, "beside", "books", "seforim.db");
            CombinedSearchCheck.CreateDb(Path.GetDirectoryName(besideDb)!, 30, lines);
            string besideVectors = OtzariaSemanticPack.VectorsDir(besideDb), besideDownload = OtzariaSemanticPack.DownloadDir(besideDb);
            Directory.CreateDirectory(Path.Combine(besideVectors, "incoming"));
            File.WriteAllText(Path.Combine(besideVectors, "incoming", "half.part"), "x");
            Directory.CreateDirectory(besideDownload);
            File.WriteAllText(Path.Combine(besideDownload, "half.part"), "x");
            File.WriteAllText(Path.Combine(besideVectors, "CURRENT"), OldPointer);
            File.WriteAllText(Path.Combine(besideVectors, "set.json"), OldSet());
            File.WriteAllText(Path.Combine(besideVectors, OtzariaSemanticPack.OwnerMarkName), OldPointer);
            var downloading = CombinedSearchCheck.Snapshot(Path.Combine(root, "beside"));
            library.CheckForUpdatesAsync(default, besideDb).Wait();
            Check(library.Status(besideDb).Pack.Source == "app" && CombinedSearchCheck.SameSnapshot(downloading, CombinedSearchCheck.Snapshot(Path.Combine(root, "beside"))), "ours serves, and nothing there is deleted");
            File.Delete(Path.Combine(besideVectors, "incoming", "half.part"));
            foreach (bool leftover in new[] { true, false })
            {
                Directory.CreateDirectory(Path.Combine(besideVectors, "incoming"));
                if (leftover) File.WriteAllText(Path.Combine(besideVectors, "incoming", ".expanding-7-1a-0.oxv"), "x");
                File.WriteAllText(Path.Combine(besideVectors, "CURRENT"), OldPointer);
                File.WriteAllText(Path.Combine(besideVectors, "set.json"), OldSet());
                File.WriteAllText(Path.Combine(besideVectors, OtzariaSemanticPack.OwnerMarkName), OldPointer);
                library.CheckForUpdatesAsync(default, besideDb).Wait();
                Check(!Directory.Exists(besideVectors) && File.Exists(Path.Combine(besideDownload, "half.part")),
                    (leftover ? "only our earlier installer's leftover" : "an empty folder") + " in incoming: our earlier set goes, Otzaria's download folder stays");
            }

            Console.WriteLine("== The library is of another version than the set: no wrong line");
            // Book 3 gets a line at its start (all its lines move by one) and its line 7 (7 in the set) changes.
            var movedLines = new List<(long Book, string Text)>(lines);
            int book3 = movedLines.FindIndex(l => l.Book == 3);
            string changed = movedLines[book3 + 7].Text, kept = movedLines[book3 + 20].Text;
            movedLines[book3 + 7] = (3, "שורה אחרת לגמרי שנכתבה כאן במקום השורה הקודמת");
            movedLines.Insert(book3, (3, "שורה חדשה שנוספה בראש הספר הזה והזיזה את כולן"));
            string movedDb = Path.Combine(root, "moved", "seforim.db");
            var movedIds = CombinedSearchCheck.CreateDb(Path.GetDirectoryName(movedDb)!, 40, movedLines);
            status = library.Status(movedDb);
            Check(status is { Ready: true, VectorsBehind: true } && status.Pack is { PackLibrary: "v30", DbLibrary: "v40" }, "the tab is told the vectors are behind");
            var textOf = movedIds.Select((id, i) => (id, movedLines[i].Text)).ToDictionary(x => x.id, x => x.Text);
            var setTexts = lines.Select(l => l.Text).ToHashSet();
            Check(First(library, movedDb, kept) is { } at && textOf.GetValueOrDefault(at) == kept, "a line that moved is opened where it is now");
            Check(First(library, movedDb, lines[0].Text) is { } same && textOf.GetValueOrDefault(same) == lines[0].Text, "a line that did not move is found");
            var all = library.Search(movedDb, new SemanticSearchRequest { Query = changed, Count = 150 });
            Check(all.Ready && all.Results.Count > 50 && all.Results.All(h => setTexts.Contains(textOf[h.LineId])), $"every line opened holds the text it was found by ({all.Results.Count} lines)");
            Check(all.Results.Select(h => h.LineId).Distinct().Count() == all.Results.Count, "no line twice");
            library.CheckForUpdatesAsync(default, movedDb).Wait();
            status = library.Status(movedDb);
            Check(status is { UpdateAvailable: false, CheckErrorCode: null } && !library.ShouldUpdateVectors(movedDb), $"no vectors published for that version: nothing offered, no error ({status.CheckErrorCode} {status.CheckError} {status.AvailableTag})");

            Console.WriteLine("== The library was updated: the vectors follow by a delta");
            var newLines = new List<(long Book, string Text)>(lines);
            newLines.Insert(newLines.FindIndex(l => l.Book == 3), (2, "וחכמים אומרים עד חצות רבן גמליאל אומר עד שיעלה עמוד השחר"));
            SqliteConnection.ClearAllPools();
            File.Delete(db);
            var newIds = CombinedSearchCheck.CreateDb(Path.GetDirectoryName(db)!, 31, newLines);
            Check(library.Status(db).VectorsBehind, "behind");
            github.RateLimited = true;
            library.CheckForUpdatesAsync(default, db).Wait();
            status = library.Status(db);
            Check(status is { CheckErrorCode: "rateLimited", Ready: true, UpdateAvailable: false } && First(library, db, newLines[0].Text) == newIds[0], $"GitHub refuses for now: said, and the set is searched as before ({status.CheckErrorCode} {status.CheckError})");
            github.RateLimited = false;
            library.CheckForUpdatesAsync(default, db).Wait();
            status = library.Status(db);
            Check(status.UpdateAvailable && status.UpdateBytes > 0 && status.AvailableTag.Contains("delta", StringComparison.Ordinal), $"a delta is offered ({status.AvailableTag}, {status.UpdateBytes} bytes)");
            Check(library.ShouldUpdateVectors(db), "installed with no question, as the library was updated");
            end = Install(library, db);
            status = library.Status(db);
            Check(end.Phase == "installed" && status.Pack.Pack == 31 && !status.VectorsBehind, $"updated to v{status.Pack.Pack} ({end.Phase} {end.ErrorCode} {end.Error})");
            Check(First(library, db, newLines[2].Text) == newIds[2], "the line the update added is found");

            Console.WriteLine("== Damage is repaired");
            library.VectorsInstalled(db); // closed: nothing holds the files
            string keys = Directory.EnumerateFiles(Path.Combine(target, "keys"), "v31.oka").Single();
            File.WriteAllBytes(keys, [1, 2, 3]);
            library.CheckForUpdatesAsync(default, db).Wait();
            Check(library.Status(db).UpdateAvailable && library.ShouldUpdateVectors(db), "a damaged key file: a repair is due");
            end = Install(library, db);
            Check(end.Phase == "installed" && new FileInfo(keys).Length > 3 && First(library, db, newLines[2].Text) == newIds[2], $"repaired and searched again ({end.Phase} {end.ErrorCode} {end.Error})");
            library.VectorsInstalled(db);
            foreach (var index in Directory.EnumerateFiles(Path.Combine(target, "segments"), "*.faiss")) File.WriteAllBytes(index, [0]);
            Check(!library.Status(db).Ready, "damaged indexes: not ready");
            library.CheckForUpdatesAsync(default, db).Wait();
            Check(library.ShouldUpdateVectors(db), "a damaged index: a new set is due");
            end = Install(library, db);
            Check(end.Phase == "installed" && First(library, db, newLines[2].Text) == newIds[2], $"replaced and searched again ({end.Phase} {end.ErrorCode} {end.Error})");

            Console.WriteLine("== Offline with a set installed");
            github.Offline = true;
            library.CheckForUpdatesAsync(default, db).Wait();
            Check(library.Status(db) is { Ready: true } && First(library, db, newLines[0].Text) == newIds[0], "searched as before");
            github.Offline = false;

            Console.WriteLine("== Otzaria's own set: used in place, never written");
            status = library.Status(otzariaDb);
            Check(status.Pack is { Source: "library", InstalledByApp: false, Pack: 30 } && !status.VectorsBehind, "Otzaria's set of the library's version is taken before ours of another");
            library.CheckForUpdatesAsync(default, otzariaDb).Wait();
            Check(library.Status(otzariaDb) is { UpdateAvailable: false, CheckErrorCode: null } && !library.ShouldUpdateVectors(otzariaDb), "nothing offered over it");
            end = Install(library, otzariaDb);
            Check(end is { Phase: "failed", ErrorCode: "otzariasOwn" } && CombinedSearchCheck.SameSnapshot(before, CombinedSearchCheck.Snapshot(tandem)), "an install over it is refused; its folder is unchanged");

            Console.WriteLine("== Remove");
            library.Remove(db);
            Check(!Directory.Exists(target) && !library.Status(db).Ready, "ours is gone");
            // Cut short after the set's pointers went: files are left, and no set.
            Directory.CreateDirectory(Path.Combine(target, "segments"));
            File.WriteAllText(Path.Combine(target, "segments", "left.faiss"), "x");
            library.CheckForUpdatesAsync(default, db).Wait();
            Check(library.Status(db) is { UpdateAvailable: true, CanRemove: true } && !library.ShouldUpdate(db), "a removal cut short: not downloaded again by itself, and what is left can be removed");
            using (SemanticVectorsInstall.TryHold(target))
                Check(RemoveCode(library, db) == "busy" && File.Exists(Path.Combine(target, "segments", "left.faiss")), "refused while another window installs there");
            library.Remove(db);
            Check(!Directory.Exists(target), "and is");

            Console.WriteLine("== Releases of the earlier format only (Otzaria's catalog revision 2 today): nothing to install");
            github.EditRelease = r =>
            {
                var assets = r["assets"]!.AsArray();
                foreach (var a in assets.Where(a => a!["name"]!.GetValue<string>().StartsWith("keys.", StringComparison.Ordinal)).ToList()) assets.Remove(a);
            };
            library.CheckForUpdatesAsync(default, db).Wait();
            Check(library.Status(db) is { UpdateAvailable: false, CheckErrorCode: null }, $"not offered, and no error ({library.Status(db).CheckErrorCode} {library.Status(db).CheckError})");
            Check(Install(library, db).Phase == "none", "an install finds none");
            github.EditRelease = null;

            Console.WriteLine("== The catalog's next revision changes the releases' prefix of the same model");
            Check(File.Exists(Path.Combine(target, "semantic-catalog.json")), "the revision before is kept in our folder");
            github.Prefix = "vectors-test-keyed-";
            github.EditCatalog = c =>
            {
                c["revision"] = c["revision"]!.GetValue<int>() + 1;
                c["profiles"]![0]!["vectorReleasePrefix"] = github.Prefix;
            };
            library.CheckForUpdatesAsync(default, db).Wait();
            Check(library.Status(db).AvailableTag.StartsWith(github.Prefix, StringComparison.Ordinal), "the new releases are found (" + library.Status(db).AvailableTag + ")");
            end = Install(library, db);
            Check(end.Phase == "installed" && First(library, db, newLines[0].Text) == newIds[0], $"installed ({end.Phase} {end.ErrorCode} {end.Error})");

            Console.WriteLine("== A bad catalog: the last good one");
            github.EditCatalog = c => c["schemaVersion"] = 9;
            library.CheckForUpdatesAsync(default, db).Wait();
            Check(library.Status(db) is { Ready: true, UpdateAvailable: false, CheckErrorCode: null }, $"searched as before, up to date, no error ({library.Status(db).CheckErrorCode} {library.Status(db).CheckError})");
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(root, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
        Console.WriteLine(_failures == 0 ? "SEMANTIC-VECTORS-LIVE: PASS" : $"SEMANTIC-VECTORS-LIVE: FAIL ({_failures})");
        return _failures;
    }

    /// <summary>A set of Otzaria's earlier format, as far as its pointer and description (never opened here).</summary>
    private const string OldPointer = """{"set":"set.json"}""";
    private static string OldSet() => new JsonObject
    {
        ["library_version"] = 30, ["identity"] = new JsonObject { ["model"] = JsonNode.Parse(OtzariaSemanticModel.Meivin.IdentityJson) },
    }.ToJsonString();

    /// <summary>The install as the tab starts it, to its end.</summary>
    private static SemanticPackProgress Install(SemanticSearchLibrary library, string db)
    {
        var done = new TaskCompletionSource<SemanticPackProgress>(TaskCreationOptions.RunContinuationsAsynchronously);
        void Told(SemanticPackProgress p)
        {
            if (p.Phase is "installed" or "uptodate" or "failed" or "none" or "cancelled") done.TrySetResult(p);
        }
        library.ProgressChanged += Told;
        try
        {
            library.StartInstall(db);
            if (!done.Task.Wait(TimeSpan.FromMinutes(3))) return new SemanticPackProgress { Phase = "timed out" };
            Thread.Sleep(100); // the task itself ends just after its last word
            return done.Task.Result;
        }
        finally { library.ProgressChanged -= Told; }
    }

    private static string RemoveCode(SemanticSearchLibrary library, string db)
    {
        try { library.Remove(db); return ""; }
        catch (SemanticRefusedException e) { return e.Code; }
    }

    private static long? First(SemanticSearchLibrary library, string db, string query)
    {
        var r = library.Search(db, new SemanticSearchRequest { Query = query, Count = 10 });
        if (!r.Ready) Console.WriteLine("    not ready: " + r.Error);
        return r.Results.Count > 0 ? r.Results[0].LineId : null;
    }
}
