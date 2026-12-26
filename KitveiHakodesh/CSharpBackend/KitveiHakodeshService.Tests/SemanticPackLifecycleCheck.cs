using System.Formats.Tar;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using KitveiHakodesh.Core.SemanticSearch;
using KitveiHakodesh.Semantic.Pardes;
using Microsoft.Data.Sqlite;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// The life of a Pardes pack, for a Pardes or Zayit library, on a real pack made tiny (TestData/semantic-pack: an ONNX model
/// and a Lucene index of ten lines; its make_model.py and MakeIndex.java wrote them), with a stand-in for the network:
/// download, update, a swap cut short at every step, damage, cancel, stop and resume, offline, a folder. Another app's own
/// pack stays byte for byte as it was throughout. Also Otzaria's vector sets of the earlier format, searched where they lie. Part of --semantic-pack-selftest; needs onnxruntime.dll beside the
/// test (Core ships it). Returns the failure count.
/// </summary>
internal static class SemanticPackLifecycleCheck
{
    private const string Release = "v3-20260101000000";
    private static readonly string Data = Path.Combine(AppContext.BaseDirectory, "TestData", "semantic-pack");
    private static int _failures;
    private static int _case;
    private static string _root = "";

    private static void Check(bool ok, string name)
    {
        if (ok) Console.WriteLine("  PASS " + name);
        else { _failures++; Console.Error.WriteLine("  FAIL " + name); }
    }

    public static int Run()
    {
        _failures = 0;
        _case = 0;
        // Under the test's own folder: never the machine's temp folder, and never the app's.
        _root = Path.Combine(AppContext.BaseDirectory, "semantic-pack-lifecycle");
        if (Directory.Exists(_root)) Directory.Delete(_root, true);
        try
        {
            foreach (var (name, check) in new (string, Action)[]
            {
                ("Releases: the tags, formats and parts Pardes publishes", Releases),
                ("Results of another library release", OtherRelease),
                ("Install, small update", InstallAndUpdate),
                ("A swap cut short at every step", SwapCutShort),
                ("Half states left by earlier versions; another app's pack that came meanwhile", OldHalfStates),
                ("Damaged pack", DamagedPack),
                ("Damaged download, damaged update", DamagedDownload),
                ("Cancel, stop, resume", CancelStopResume),
                ("A pack or a library put in place while open", ReplacedWhileOpen),
                ("Offline", Offline),
                ("Remove", Remove),
                ("A release that failed its check; updates by themselves", FailedRelease),
                ("An error of the moment while searching is no damage", MomentErrors),
                ("The service's loop goes on whatever fails", ServiceLoop),
                ("Install from a folder", FromFolder),
                ("Otzaria's sets of the earlier format", OtzariaOldSets),
            })
            {
                Console.WriteLine("== " + name);
                try { check(); }
                catch (Exception e) { Check(false, $"{name}: {e}"); }
                finally { SemanticPackInstaller.SwapStep = null; SemanticSearcher.EmbedStep = null; SemanticPackLocation.CheckStep = null; }
            }
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(_root, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
        return _failures;
    }

    // ---- the stand-ins ----

    /// <summary>A Zayit library in a folder of its own, and the app's folder for packs, empty.</summary>
    private static string NewLibrary(out string dir)
    {
        string root = Path.Combine(_root, (++_case).ToString(System.Globalization.CultureInfo.InvariantCulture));
        if (!Path.GetFullPath(SemanticPackLocation.AppFolder).StartsWith(Path.GetFullPath(AppContext.BaseDirectory), StringComparison.Ordinal))
            throw new InvalidOperationException("KHS_APP_ROOT is not the test's own folder"); // SemanticPackCheck sets it
        if (Directory.Exists(SemanticPackLocation.AppFolder)) Directory.Delete(SemanticPackLocation.AppFolder, true);
        dir = Path.Combine(root, "library");
        CombinedSearchCheck.CreateDb(dir, null, LibraryLines().Select(l => (l.Book, l.Text)).ToList());
        File.WriteAllText(Path.Combine(dir, "release_info.txt"), Release);
        return Path.Combine(dir, "seforim.db");
    }

    private static List<(long Id, long Book, string Text)> Lines() =>
        File.ReadAllLines(Path.Combine(Data, "lines.tsv")).Where(l => l.Length > 0).Select(l => l.Split('\t'))
            .Select(f => (long.Parse(f[0]), long.Parse(f[1]), f[3])).ToList();

    /// <summary>The library: the fixture's lines but the last, by the ids CreateDb gives them again (from 1000); its line 1008,
    /// which the pack has in book 2, is in book 3 here.</summary>
    private static List<(long Id, long Book, string Text)> LibraryLines() =>
        Lines().SkipLast(1).Select(l => l.Id == 1008 ? (l.Id, 3, l.Text) : l).ToList();

    private static string Index(string dir) => Path.Combine(dir, SemanticPackLocation.IndexDirName);
    private static string Model(string dir) => Path.Combine(dir, SemanticPackLocation.ModelDirName);

    /// <summary>The fixture as an installed pack: Pardes's own (its pack info names the model), or this app's.</summary>
    private static void PutPack(string dir, int pack, bool ours, string library = Release)
    {
        CopyDir(Path.Combine(Data, SemanticPackLocation.IndexDirName), Index(dir));
        CopyDir(Path.Combine(Data, SemanticPackLocation.ModelDirName), Model(dir));
        File.WriteAllText(Path.Combine(Model(dir), SemanticPackLocation.PackInfoName), ours
            ? $$"""{"pack":{{pack}},"library":"{{library}}"}"""
            : $$"""{"pack":{{pack}},"library":"{{library}}","model":"tiny-test-model"}""");
        if (ours) File.WriteAllText(Path.Combine(Model(dir), SemanticPackLocation.InstalledByAppMarkName), "");
    }

    private static void CopyDir(string from, string to)
    {
        Directory.CreateDirectory(to);
        foreach (string f in Directory.GetFiles(from)) File.Copy(f, Path.Combine(to, Path.GetFileName(f)), true);
    }

    /// <summary>Every file under the folders, with its sha256.</summary>
    private static string Snapshot(params string[] dirs) =>
        string.Join('\n', dirs.SelectMany(d => Directory.GetFiles(d, "*", SearchOption.AllDirectories)).Order(StringComparer.Ordinal)
            .Select(f => f + " " + Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(f)))));

    private static byte[] Archive(IEnumerable<(string Name, byte[] Bytes)> files)
    {
        using var packed = new MemoryStream();
        using (var zstd = new ZstdSharp.CompressionStream(packed, 1, leaveOpen: true))
        using (var tar = new TarWriter(zstd, TarEntryFormat.Pax))
            foreach (var (name, bytes) in files)
                tar.WriteEntry(new PaxTarEntry(TarEntryType.RegularFile, name) { DataStream = new MemoryStream(bytes) });
        return packed.ToArray();
    }

    /// <summary>The fixture as Pardes's bundle; <paramref name="change"/> changes a file's bytes on the way.</summary>
    private static byte[] Bundle(Func<string, byte[], byte[]>? change = null)
    {
        var random = new byte[300_000]; // big enough to be cut in the middle
        new Random(7).NextBytes(random);
        var files = new List<(string, byte[])> { ("pardes-model/FILLER", random) };
        foreach (string dir in new[] { SemanticPackLocation.IndexDirName, SemanticPackLocation.ModelDirName })
            foreach (string f in Directory.GetFiles(Path.Combine(Data, dir)).Order(StringComparer.Ordinal))
            {
                string name = dir + "/" + Path.GetFileName(f);
                byte[] bytes = File.ReadAllBytes(f);
                files.Add((name, change?.Invoke(name, bytes) ?? bytes));
            }
        return Archive(files);
    }

    private static byte[] Update(int from) => Archive([
        ("pardes-update.json", Encoding.UTF8.GetBytes($$"""{"from":{{from}},"removed":["pardes-model/FILLER"]}""")),
        ("pardes-model/NOTICE", "updated"u8.ToArray())]);

    /// <summary>GitHub and Pardes's page, in memory: the pack list and the releases' files (with ranges, as GitHub).</summary>
    private sealed class Net : HttpMessageHandler
    {
        public readonly List<(string Tag, string Name, byte[] Bytes)> Files = [];
        public readonly List<string> Asked = [];
        /// <summary>The first download gives this many bytes and then nothing more, until it is cancelled.</summary>
        public int HangAfter = -1;
        public volatile bool Hung;
        public Exception? Fails;
        /// <summary>A page given in place of the pack list.</summary>
        public string? NoList;

        public string Feed()
        {
            var releases = new JsonArray();
            foreach (var release in Files.GroupBy(f => f.Tag))
                releases.Add(new JsonObject
                {
                    ["tag_name"] = release.Key,
                    ["assets"] = new JsonArray(release.Select(f => (JsonNode?)new JsonObject
                    {
                        ["name"] = f.Name, ["size"] = f.Bytes.Length, ["digest"] = "sha256:" + Convert.ToHexStringLower(SHA256.HashData(f.Bytes)),
                        ["browser_download_url"] = $"https://example.invalid/{f.Tag}/{f.Name}",
                    }).ToArray()),
                });
            return new JsonObject { ["releases"] = releases }.ToJsonString();
        }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            string url = request.RequestUri!.ToString();
            lock (Asked) Asked.Add(url + (request.Headers.Range is { } r ? " " + r : ""));
            if (Fails != null) return Task.FromException<HttpResponseMessage>(Fails);
            if (url == SemanticPackReleases.FeedUrl)
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(NoList ?? Feed()) });
            var file = Files.First(f => url.EndsWith($"/{f.Tag}/{f.Name}", StringComparison.Ordinal));
            int from = (int)(request.Headers.Range?.Ranges.First().From ?? 0);
            var body = new MemoryStream(file.Bytes, from, file.Bytes.Length - from);
            var response = new HttpResponseMessage(from > 0 ? HttpStatusCode.PartialContent : HttpStatusCode.OK)
            {
                Content = new StreamContent(HangAfter >= 0 ? new Hanging(body, HangAfter, () => Hung = true) : body),
            };
            response.Headers.ETag = new EntityTagHeaderValue("\"" + file.Tag + file.Name + "\"");
            response.Content.Headers.ContentLength = file.Bytes.Length - from;
            if (from > 0) response.Content.Headers.ContentRange = new ContentRangeHeaderValue(from, file.Bytes.Length - 1, file.Bytes.Length);
            HangAfter = -1;
            return Task.FromResult(response);
        }
    }

    private sealed class Hanging(Stream inner, int after, Action hung) : Stream
    {
        private int _left = after;
        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
        {
            if (_left == 0) { hung(); await Task.Delay(Timeout.Infinite, ct); }
            int n = await inner.ReadAsync(buffer[..Math.Min(buffer.Length, _left)], ct);
            _left -= n;
            return n;
        }
        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken ct) => ReadAsync(buffer.AsMemory(offset, count), ct).AsTask();
        public override int Read(byte[] buffer, int offset, int count) => ReadAsync(buffer, offset, count, default).GetAwaiter().GetResult();
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }

    private static Net WithPack(int pack, byte[]? bundle = null, int updateFrom = 0)
    {
        var net = new Net();
        net.Files.Add(($"semantic-{pack}-{Release}", SemanticPackReleases.BundleName, bundle ?? Bundle()));
        if (updateFrom > 0) net.Files.Add(($"semantic-{pack}-{Release}", $"pardes-semantic.update-from-{updateFrom}.tar.zst", Update(updateFrom)));
        return net;
    }

    private static readonly string[] Ends = ["installed", "staged", "failed", "cancelled", "uptodate", "none"];

    private static SemanticPackProgress Install(SemanticSearchLibrary library, string db, string? folder = null)
    {
        library.StartInstall(db, folder);
        return WaitFor(library, p => Ends.Contains(p.Phase));
    }

    private static SemanticPackProgress WaitFor(SemanticSearchLibrary library, Func<SemanticPackProgress, bool> done)
    {
        var until = DateTime.UtcNow.AddSeconds(20);
        while (!done(library.Progress) && DateTime.UtcNow < until) Thread.Sleep(20);
        if (!done(library.Progress)) Check(false, $"waited too long: {library.Progress.Phase} {library.Progress.Done} / {library.Progress.Total} {library.Progress.Error}");
        Thread.Sleep(100); // the install's last lines, after it told its end
        return library.Progress;
    }

    private static SemanticSearchResult Search(SemanticSearchLibrary library, string db) =>
        library.Search(db, new SemanticSearchRequest { Query = "קורין את שמע בערבית", Count = 50 });

    private static bool Works(SemanticSearchLibrary library, string db) => Search(library, db) is { Ready: true, Results.Count: 8 };

    private static int PackOf(string dir)
    {
        string info = Path.Combine(Model(dir), SemanticPackLocation.PackInfoName);
        return File.Exists(info) ? JsonDocument.Parse(File.ReadAllBytes(info)).RootElement.GetProperty("pack").GetInt32() : 0;
    }

    private static bool NoLeftovers(string dir) =>
        SemanticPackInstaller.WorkDirs(dir).All(d => !Directory.Exists(d) || !Directory.EnumerateFileSystemEntries(d).Any())
        && !File.Exists(Path.Combine(dir, "pending-swap"));

    // ---- the checks ----

    private static void Releases()
    {
        var net = new Net();
        byte[] x = [1, 2, 3];
        net.Files.AddRange([
            ("semantic-3-" + Release, SemanticPackReleases.BundleName, x),
            ("semantic-f2-4-" + Release, SemanticPackReleases.BundleName, x),
            ("semantic-f3-9-" + Release, SemanticPackReleases.BundleName, x),       // a model format this app does not read
            ("semantic-8-" + Release, "pardes-semantic.zip", x),                    // no bundle in it
            ("semantic-5-" + Release, SemanticPackReleases.BundleName + ".part02", x),
            ("semantic-5-" + Release, SemanticPackReleases.BundleName + ".part01", x),
            ("semantic-7-" + Release, SemanticPackReleases.BundleName + ".part02", x), // its first part is missing
            ("desktop-9-1", SemanticPackReleases.BundleName, x)]);
        using var http = new HttpClient(net);
        var found = SemanticPackReleases.ListAsync(http, default).GetAwaiter().GetResult();
        Check(string.Join(',', found.Select(r => r.Pack)) == "5,4,3", "the packs offered: " + string.Join(',', found.Select(r => r.Tag)));
        Check(found[0].Bundle.Count == 2 && found[0].Bundle[0].Name.EndsWith("01", StringComparison.Ordinal) && found[0].BundleBytes == 6, "a bundle in parts, in order");
        Check(found[1].Library == Release, "the library of a tag with a format: " + found[1].Library);
        Check(SemanticPackReleases.NewestFor(found, Release)!.Pack == 5, "the newest");
    }

    private static void OtherRelease()
    {
        string db = NewLibrary(out string dir);
        PutPack(dir, 3, ours: false);
        using (var index = VectorKnnIndex.Open(Index(dir), SemanticPackLocation.VectorFields, SemanticPackLocation.IdField, SemanticPackLocation.GroupField))
        {
            var all = index.Search(new float[16].Select((_, i) => i == 0 ? 1f : 0f).ToArray(), new KnnOptions { K = 50 }).Hits;
            Check(all.Any(h => h.Id == 5000) && all.Any(h => h.Id == 1008 && h.Group == 2), "the pack has a line the library lacks, and one it has in another book");
        }
        using var http = new HttpClient(new Net());
        using var library = new SemanticSearchLibrary(http);
        var found = Search(library, db);
        var bookOf = LibraryLines().ToDictionary(l => l.Id, l => l.Book);
        Check(found is { Ready: true, Results.Count: > 0 }, $"searched ({found.Results.Count} hits, {found.Error})");
        Check(found.Results.All(h => bookOf.TryGetValue(h.LineId, out long book) && book == h.BookId), "every hit is a line of the library, in its own book");
        Check(found.Results.Count == found.Scores.Count && found.Results.All(h => found.SnippetTexts.Any(t => t.LineId == h.LineId)), "each with its score and text");
    }

    private static void InstallAndUpdate()
    {
        string db = NewLibrary(out string dir);
        using (var http = new HttpClient(WithPack(3)))
        using (var library = new SemanticSearchLibrary(http))
        {
            library.CheckForUpdatesAsync(default, db).GetAwaiter().GetResult();
            Check(library.Status(db) is { UpdateAvailable: true, AvailableBytes: > 300_000 }, "a pack is offered with its size");
            Check(Install(library, db).Phase == "installed" && Works(library, db) && PackOf(dir) == 3 && NoLeftovers(dir), "installed and searched: " + library.Progress.Error);
        }
        // An update while the pack is not open: put in place at once, the index kept.
        var net = WithPack(4, updateFrom: 3);
        using (var http = new HttpClient(net))
        using (var library = new SemanticSearchLibrary(http))
        {
            string index = Snapshot(Index(dir));
            Check(Install(library, db).Phase == "installed" && PackOf(dir) == 4 && File.Exists(Path.Combine(Model(dir), "NOTICE"))
                && !File.Exists(Path.Combine(Model(dir), "FILLER")), "the small update: " + library.Progress.Error);
            Check(Snapshot(Index(dir)) == index && !net.Asked.Any(a => a.EndsWith(SemanticPackReleases.BundleName, StringComparison.Ordinal)), "the whole pack was not downloaded");
            Check(Works(library, db) && NoLeftovers(dir), "searched after the update");
        }
        // While it is open: staged, and put in place at the next start.
        using (var http = new HttpClient(WithPack(5, updateFrom: 4)))
        {
            using (var library = new SemanticSearchLibrary(http))
            {
                Check(Works(library, db) && Install(library, db) is { Phase: "staged", NeedsRestart: true } && PackOf(dir) == 4 && Works(library, db),
                    "an update while the pack is open waits: " + library.Progress.Phase + " " + library.Progress.Error);
            }
            SemanticSearchLibrary.ApplyPendingFor(db);
            using var next = new SemanticSearchLibrary(http);
            Check(PackOf(dir) == 5 && Works(next, db) && NoLeftovers(dir), "in place at the next start");
        }
    }

    private sealed class CutShort : Exception;

    private static void SwapCutShort()
    {
        foreach (bool update in new[] { false, true })
        {
            var steps = new List<string>();
            for (int at = 0; ; at++)
            {
                string db = NewLibrary(out string dir);
                PutPack(dir, 3, ours: true);
                using var http = new HttpClient(WithPack(4, updateFrom: update ? 3 : 0));
                int seen = 0;
                string? stopped = null;
                SemanticPackInstaller.SwapStep = step => { if (seen++ == at) { stopped = step; throw new CutShort(); } };
                using (var library = new SemanticSearchLibrary(http)) Install(library, db);
                SemanticPackInstaller.SwapStep = null;
                if (stopped == null) break; // past the last step
                steps.Add(stopped);
                bool stillOurs = SemanticSearchLibrary.FolderFor(db) == dir;
                SemanticSearchLibrary.ApplyPendingFor(db); // the next start
                using var next = new SemanticSearchLibrary(http);
                bool works = Works(next, db);
                Check(stillOurs && works && PackOf(dir) == 4 && NoLeftovers(dir),
                    $"{(update ? "update" : "whole pack")}, stopped at \"{stopped}\": the new pack is in place (still ours: {stillOurs}, works: {works}, pack {PackOf(dir)}, clean: {NoLeftovers(dir)})");
            }
            Check(steps.Count == (update ? 4 : 6), "steps: " + string.Join(", ", steps));
        }
    }

    private static void OldHalfStates()
    {
        // An index an earlier swap could not delete, and an update of the model alone that fails half way: only the model comes back.
        {
            string db = NewLibrary(out string dir);
            PutPack(dir, 3, ours: true);
            string staleIndex = Index(Path.Combine(dir, ".old")), before = Snapshot(Index(dir));
            using var http = new HttpClient(WithPack(4, updateFrom: 3));
            SemanticPackInstaller.SwapStep = step =>
            {
                if (step == "marked") { Directory.CreateDirectory(staleIndex); File.WriteAllText(Path.Combine(staleIndex, "stale"), "x"); }
                if (step.StartsWith("aside", StringComparison.Ordinal)) throw new IOException("in use");
            };
            using var library = new SemanticSearchLibrary(http);
            var end = Install(library, db);
            SemanticPackInstaller.SwapStep = null;
            Check(end.Phase == "staged" && Snapshot(Index(dir)) == before && PackOf(dir) == 3 && Works(library, db), $"a failed swap puts back only what it moved ({end.Phase} {end.Error})");
            library.Dispose();
            SemanticSearchLibrary.ApplyPendingFor(db);
            using var next = new SemanticSearchLibrary(http);
            Check(Snapshot(Index(dir)) == before && PackOf(dir) == 4 && Works(next, db) && NoLeftovers(dir), "and the next start finishes it");
        }
        // Earlier versions marked a swap only after it failed: the old pack aside, whole or its index alone, no marker.
        foreach (bool modelToo in new[] { false, true })
        {
            string db = NewLibrary(out string dir);
            PutPack(dir, 3, ours: true);
            Directory.CreateDirectory(Path.Combine(dir, ".old"));
            Directory.Move(Index(dir), Index(Path.Combine(dir, ".old")));
            if (modelToo) Directory.Move(Model(dir), Model(Path.Combine(dir, ".old")));
            using var http = new HttpClient(new Net());
            using var library = new SemanticSearchLibrary(http);
            Check(Works(library, db) && PackOf(dir) == 3 && NoLeftovers(dir), $"the old pack aside ({(modelToo ? "whole" : "index")}) comes back");
        }
        // Staged for the next start, and Pardes installed its own there before it.
        {
            string db = NewLibrary(out string dir);
            PutPack(Path.Combine(dir, ".staging"), 4, ours: true);
            File.WriteAllText(Path.Combine(dir, "pending-swap"), "staged");
            PutPack(dir, 9, ours: false);
            string before = Snapshot(Index(dir), Model(dir));
            SemanticSearchLibrary.ApplyPendingFor(db);
            Check(Snapshot(Index(dir), Model(dir)) == before && NoLeftovers(dir), "a pack Pardes installed meanwhile is left as it is, and ours is dropped");
            SemanticPackInstaller.ApplyPending(dir);
            Check(Snapshot(Index(dir), Model(dir)) == before, "also asked for that folder by name");
        }
    }

    private static void DamagedPack()
    {
        // Ours: said in the tab, replaced by a download.
        foreach (var (name, damage) in new (string, Action<string>)[]
        {
            ("the model is not one", dir => File.WriteAllText(Path.Combine(Model(dir), "model.onnx"), "not a model")),
            ("the tokenizer is cut short", dir => File.WriteAllText(Path.Combine(Model(dir), "tokenizer.json"), "{\"model\":")),
            ("the model's file is missing", dir => File.Delete(Path.Combine(Model(dir), "model.onnx"))),
            ("the vectors are cut short", dir => { foreach (string f in Directory.GetFiles(Index(dir), "*.vec")) File.WriteAllBytes(f, File.ReadAllBytes(f)[..20]); }),
        })
        {
            string db = NewLibrary(out string dir);
            PutPack(dir, 3, ours: true);
            damage(dir);
            using var http = new HttpClient(WithPack(3));
            using var library = new SemanticSearchLibrary(http);
            library.Warm(db); // the service's start: nothing is thrown
            var found = Search(library, db);
            library.CheckForUpdatesAsync(default, db).GetAwaiter().GetResult();
            var s = library.Status(db);
            Check(!found.Ready && s.Pack is { Fits: false, ProblemCode: SemanticPackLocation.DamagedCode } && s.UpdateAvailable,
                $"{name}: not ready, said, and a download offered ({s.Pack.ProblemCode}, {found.Error})");
            Check(Install(library, db).Phase == "installed" && Works(library, db) && library.Status(db).Pack.Problem == null,
                $"{name}: replaced by the download: {library.Progress.Error}");
        }
        // Pardes's own: never touched; ours goes beside the app and serves the library.
        {
            string db = NewLibrary(out string dir);
            PutPack(dir, 3, ours: false);
            File.WriteAllText(Path.Combine(Model(dir), "model.onnx"), "not a model");
            string before = Snapshot(Index(dir), Model(dir));
            using var http = new HttpClient(WithPack(3));
            using var library = new SemanticSearchLibrary(http);
            Check(!Search(library, db).Ready, "Pardes's own pack is damaged: not ready");
            Check(Install(library, db).Phase == "installed" && Works(library, db) && PackOf(SemanticPackLocation.AppFolder) == 3, "ours, beside the app, serves it: " + library.Progress.Error);
            Check(Snapshot(Index(dir), Model(dir)) == before && NoLeftovers(dir), "Pardes's files unchanged");
        }
        // Ours beside the app breaks while Pardes's is sound: that one answers, in the same search.
        {
            string db = NewLibrary(out string dir);
            PutPack(dir, 3, ours: false);
            PutPack(SemanticPackLocation.AppFolder, 3, ours: true);
            File.WriteAllText(Path.Combine(Model(SemanticPackLocation.AppFolder), "model.onnx"), "not a model");
            using var http = new HttpClient(new Net());
            using var library = new SemanticSearchLibrary(http);
            Check(Works(library, db), "another sound pack takes a damaged one's place");
        }
        // Combined search keeps its word results whatever the meaning side throws.
        var sent = new List<FtsStreamChunk>();
        CombinedSearch.StreamAsync("מילה", null, null, _ => throw new JsonException("a damaged tokenizer"),
            async emit => await emit(new() { Results = [new() { LineId = 1, BookId = 2 }], Done = true }),
            c => { sent.Add(c); return Task.CompletedTask; }, default).GetAwaiter().GetResult();
        Check(sent.SelectMany(c => c.Results).Any(h => h.LineId == 1), "combined search gives its word results");
    }

    private static void DamagedDownload()
    {
        // One changed byte in a file the pack carries a checksum for; the release's own sha256 fits the archive.
        foreach (string file in new[] { "pardes-model/tokenizer.json", "pardes.vec.lucene/_0_Lucene99HnswVectorsFormat_0.vec", "pardes.vec.lucene/_0_Lucene99HnswVectorsFormat_0.vex" })
        {
            string db = NewLibrary(out string dir);
            byte[] bundle = Bundle((name, bytes) =>
            {
                if (name != file) return bytes;
                if (name.EndsWith(".json", StringComparison.Ordinal)) return [.. bytes, (byte)' ']; // still reads
                bytes[^20] ^= 1; // before the footer
                return bytes;
            });
            using var http = new HttpClient(WithPack(3, bundle));
            using var library = new SemanticSearchLibrary(http);
            var end = Install(library, db);
            Check(end is { Phase: "failed", ErrorCode: "damaged" } && !Directory.Exists(Index(dir)) && !Directory.Exists(Model(dir)) && NoLeftovers(dir),
                $"{file} damaged: refused, nothing installed ({end.Phase} {end.ErrorCode} {end.Error})");
        }
        // A small update keeps the installed files: a damaged one among them is found, and the whole pack is downloaded.
        {
            string db = NewLibrary(out string dir);
            PutPack(dir, 3, ours: true);
            File.AppendAllText(Path.Combine(Model(dir), "tokenizer.json"), " ");
            var net = WithPack(4, updateFrom: 3);
            using var http = new HttpClient(net);
            using var library = new SemanticSearchLibrary(http);
            var end = Install(library, db);
            Check(end.Phase == "installed" && PackOf(dir) == 4 && Works(library, db)
                && net.Asked.Any(a => a.EndsWith(SemanticPackReleases.BundleName, StringComparison.Ordinal))
                && new FileInfo(Path.Combine(Model(dir), "tokenizer.json")).Length == new FileInfo(Path.Combine(Data, "pardes-model", "tokenizer.json")).Length,
                $"an update over a damaged file: the whole pack ({end.Phase} {end.Error})");
        }
    }

    private static void CancelStopResume()
    {
        string db = NewLibrary(out string dir);
        string download = Path.Combine(dir, ".download");
        var net = WithPack(3);
        using var http = new HttpClient(net);
        // The service stops in the middle: what was downloaded stays.
        (net.HangAfter, net.Hung) = (100_000, false);
        var stopped = new SemanticSearchLibrary(http);
        stopped.StartInstall(db);
        string part = Path.Combine(download, SemanticPackReleases.BundleName + ".part");
        WaitFor(stopped, _ => net.Hung);
        stopped.Dispose();
        WaitFor(stopped, p => p.Phase == "cancelled");
        long kept = File.Exists(part) ? new FileInfo(part).Length : 0;
        Check(kept > 0, $"a stop keeps the download ({kept} bytes)");
        using (var library = new SemanticSearchLibrary(http))
        {
            Check(library.Status(db) is { CanRemove: true, RemovableBytes: > 0 }, "a half-done download can be deleted from the tab");
            Check(library.Remove(db) >= kept && !Directory.Exists(download), "and is");
        }
        (net.HangAfter, net.Hung) = (100_000, false);
        stopped = new SemanticSearchLibrary(http);
        stopped.StartInstall(db);
        WaitFor(stopped, _ => net.Hung);
        stopped.Dispose();
        WaitFor(stopped, p => p.Phase == "cancelled");
        net.Asked.Clear();
        using (var library = new SemanticSearchLibrary(http))
            Check(Install(library, db).Phase == "installed" && net.Asked.Any(a => a.Contains("bytes=1", StringComparison.Ordinal)) && Works(library, db),
                "the next install goes on from there: " + string.Join(", ", net.Asked));

        // The user cancels: nothing stays.
        db = NewLibrary(out dir);
        (net.HangAfter, net.Hung) = (100_000, false);
        using (var library = new SemanticSearchLibrary(http))
        {
            library.StartInstall(db);
            WaitFor(library, _ => net.Hung);
            library.CancelInstall();
            Check(WaitFor(library, p => p.Phase == "cancelled").Phase == "cancelled" && NoLeftovers(dir) && !library.Status(db).CanRemove, "the user's cancel deletes it");
        }
    }

    private static void ReplacedWhileOpen()
    {
        string db = NewLibrary(out string dir);
        PutPack(dir, 3, ours: false);
        using (var http = new HttpClient(new Net()))
        {
            using var library = new SemanticSearchLibrary(http);
            Check(Works(library, db), "Pardes's pack, open");
            // Pardes puts another pack in place (its folders moved aside, as it does); its model no longer opens.
            string aside = Path.Combine(dir, "aside");
            CopyDir(Model(dir), aside);
            File.Delete(Path.Combine(Model(dir), "tokenizer.json"));
            Check(!Search(library, db).Ready, "a pack replaced by another is not searched on with the old one's files");
            File.Copy(Path.Combine(aside, "tokenizer.json"), Path.Combine(Model(dir), "tokenizer.json"));
            Check(Works(library, db), "and the pack put right is opened, with no restart");
            // The library was updated to another release: still served, and said.
            File.WriteAllText(Path.Combine(dir, "release_info.txt"), "v3-20260202000000");
            Check(Works(library, db) && library.Status(db).Pack is { Fits: true, SameRelease: false }, "the library of another release");
            library.Dispose();
            // Windows deletes no file that is open: Pardes and its library can be uninstalled.
            Exception? held = null;
            try { Directory.Delete(dir, true); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { held = e; }
            Check(held == null, "no file of the library or the pack is held once the app let go: " + held?.Message);
        }
    }

    private static void Offline()
    {
        string db = NewLibrary(out string dir);
        var net = WithPack(3);
        using var http = new HttpClient(net);
        using var library = new SemanticSearchLibrary(http);
        // HttpClient's own timeout is a TaskCanceledException, though nobody cancelled.
        foreach (var fails in new Exception[] { new TaskCanceledException("timeout"), new HttpRequestException("no such host") })
        {
            net.Fails = fails;
            library.CheckForUpdatesAsync(default, db).GetAwaiter().GetResult();
            Check(library.Status(db).CheckErrorCode == "network", fails.GetType().Name + ": the check says there is no network");
            Check(Install(library, db) is { Phase: "failed", ErrorCode: "network" }, fails.GetType().Name + ": so does an install");
        }
        net.Fails = null;
        library.CheckForUpdatesAsync(default, db).GetAwaiter().GetResult();
        Check(library.Status(db) is { CheckErrorCode: null, UpdateAvailable: true }, "back online: offered, the error is gone");
        // A page that is no pack list (a filter's, a hotel's): the network too, and not the reader's own words.
        net.Files.Clear();
        net.NoList = "<html>blocked</html>";
        library.CheckForUpdatesAsync(default, db).GetAwaiter().GetResult();
        Check(library.Status(db).CheckErrorCode == "network" && Install(library, db).ErrorCode == "network", "another page in the list's place");
        Check(SemanticPackInstaller.CodeOf(new SemanticNoSpaceException("x")) == "noSpace"
            && SemanticPackInstaller.CodeOf(new IOException("disk full", unchecked((int)0x80070070))) == "noSpace"
            && SemanticPackInstaller.CodeOf(new InvalidDataException("x")) == "damaged"
            && SemanticPackInstaller.CodeOf(new IOException("x")) == "failed", "a full disk, a damaged file and the rest told apart");
    }

    private static void Remove()
    {
        string db = NewLibrary(out string dir);
        PutPack(dir, 3, ours: true);
        using var http = new HttpClient(WithPack(4));
        using var library = new SemanticSearchLibrary(http);
        Check(Works(library, db), "a pack of ours, open");
        // A search that ends with a damaged file while the removal waits for it: it needs the library's lock.
        using var searching = new ManualResetEventSlim();
        using var fail = new ManualResetEventSlim();
        SemanticSearcher.EmbedStep = () => { searching.Set(); fail.Wait(10_000); throw new InvalidDataException("damaged"); };
        var search = Task.Run(() => Search(library, db));
        searching.Wait(10_000);
        // The page is told with no lock held: what it asks then (another thread) is answered.
        bool? answered = null;
        library.ProgressChanged += p => { if (p.Phase == "removed") answered = Task.Run(() => library.Status(db)).Wait(5_000); };
        var took = System.Diagnostics.Stopwatch.StartNew();
        var removing = Task.Run(() => library.Remove(db));
        Thread.Sleep(300);
        Check(!Search(library, db).Ready, "no search opens the pack while it is being removed");
        fail.Set();
        Check(removing.Wait(TimeSpan.FromSeconds(90)) && removing.Result > 0 && took.Elapsed < TimeSpan.FromSeconds(20), $"removed, with a search ending meanwhile ({took.Elapsed.TotalSeconds:F1} s)");
        SemanticSearcher.EmbedStep = null;
        Check(search.Wait(10_000) && !search.Result.Ready, "that search says it is not ready");
        Check(answered == true, "the page's questions are answered when it is told of the end");
        Check(!Directory.Exists(Index(dir)) && !Directory.Exists(Model(dir)) && NoLeftovers(dir), "nothing of it is left");
        library.CheckForUpdatesAsync(default, db).GetAwaiter().GetResult();
        Check(library.Status(db).UpdateAvailable && !library.ShouldUpdate(db), "offered, not downloaded again by itself");
        // Cut short: the pack was moved aside whole, and a part of it stays.
        CopyDir(Path.Combine(Data, SemanticPackLocation.ModelDirName), Path.Combine(dir, ".removed", SemanticPackLocation.ModelDirName));
        File.Delete(Path.Combine(dir, ".removed", SemanticPackLocation.ModelDirName, "tokenizer.json"));
        SemanticSearchLibrary.ApplyPendingFor(db);
        var s = library.Status(db);
        Check(s is { CanRemove: true, RemovableBytes: > 0, Pack.Installed: false } && !library.ShouldUpdate(db), "a removal cut short: no pack, not downloaded by itself, the rest can be removed");
        Check(library.Remove(db) > 0 && NoLeftovers(dir) && !library.Status(db).CanRemove, "and is");
        // Cut short between the pack's two folders.
        PutPack(dir, 3, ours: true);
        Directory.CreateDirectory(Path.Combine(dir, ".removed"));
        Directory.Move(Model(dir), Path.Combine(dir, ".removed", SemanticPackLocation.ModelDirName));
        Check(library.Status(db).CanRemove && library.Remove(db) > 0 && NoLeftovers(dir) && !Directory.Exists(Index(dir)), "cut short between the model and the index: both go");
        Check(Refusal(library, db) == "notOurs" && Refusal(library, "") == "noLibrary", "nothing of ours, no library: refused, with a code");
        // Windows deletes no file in use: then nothing changes.
        if (!OperatingSystem.IsWindows()) return;
        PutPack(dir, 3, ours: true);
        bool inUse = false;
        using (new FileStream(Directory.GetFiles(Index(dir))[0], FileMode.Open, FileAccess.Read, FileShare.Read))
            try { library.Remove(db); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { inUse = true; }
        Check(inUse && Works(library, db), "a file in use: not removed, and the pack still works whole");
    }

    private static string Refusal(SemanticSearchLibrary library, string db)
    {
        try { library.Remove(db); return ""; }
        catch (SemanticRefusedException e) { return e.Code; }
    }

    private static void FailedRelease()
    {
        static SemanticPackProgress ByItself(SemanticSearchLibrary library, string db)
        {
            library.StartInstall(db, automatic: true);
            return WaitFor(library, p => Ends.Contains(p.Phase));
        }
        static bool Due(HttpClient http, string db)
        {
            using var library = new SemanticSearchLibrary(http); // another start of the app
            library.CheckForUpdatesAsync(default, db).GetAwaiter().GetResult();
            return library.ShouldUpdate(db);
        }
        foreach (var (file, change, code) in new (string, Func<byte[], byte[]>, string)[]
        {
            ("pardes-model/tokenizer.json", b => [.. b, (byte)' '], "damaged"),
            ("pardes-model/pardes-model.json", b => Encoding.UTF8.GetBytes(Encoding.UTF8.GetString(b).Replace("\"format\": 1", "\"format\": 9", StringComparison.Ordinal)), "needsAppUpdate"),
        })
        {
            string db = NewLibrary(out string dir);
            PutPack(dir, 3, ours: true);
            using var http = new HttpClient(WithPack(4, Bundle((name, bytes) => name == file ? change(bytes) : bytes)));
            Check(Due(http, db), code + ": a newer pack is due");
            using (var library = new SemanticSearchLibrary(http))
            {
                var end = ByItself(library, db);
                Check(end.Phase == "failed" && end.ErrorCode == code && PackOf(dir) == 3 && Works(library, db), $"{code}: refused, the pack before it stays ({end.Phase} {end.ErrorCode} {end.Error})");
                Check(library.Status(db).UpdateAvailable, code + ": the user may still try it");
            }
            Check(!Due(http, db), code + ": not downloaded again by itself");
            using var fixedHttp = new HttpClient(WithPack(4));
            Check(Due(fixedHttp, db), code + ": the same tag with other files is due again");
            using (var library = new SemanticSearchLibrary(fixedHttp)) Check(ByItself(library, db).Phase == "installed" && PackOf(dir) == 4, code + ": and installed");
        }
        // A small update over a damaged file: by itself never the whole pack; the user's click downloads it.
        {
            string db = NewLibrary(out string dir);
            PutPack(dir, 3, ours: true);
            File.AppendAllText(Path.Combine(Model(dir), "tokenizer.json"), " ");
            var net = WithPack(4, updateFrom: 3);
            using var http = new HttpClient(net);
            using var library = new SemanticSearchLibrary(http);
            var end = ByItself(library, db);
            bool whole = net.Asked.Any(a => a.EndsWith(SemanticPackReleases.BundleName, StringComparison.Ordinal));
            Check(end is { Phase: "failed", ErrorCode: "damaged" } && !whole && !Due(http, db), $"a damaged small update by itself: no whole download ({end.Phase} {end.ErrorCode}, whole {whole})");
            Check(Install(library, db).Phase == "installed" && PackOf(dir) == 4, "the user's click: the whole pack");
        }
    }

    private static void MomentErrors()
    {
        string db = NewLibrary(out string dir);
        PutPack(dir, 3, ours: true);
        using var http = new HttpClient(new Net());
        using var library = new SemanticSearchLibrary(http);
        Check(Works(library, db), "searched");
        foreach (var e in new Exception[] { new InvalidOperationException("no memory"), new ArgumentException("x"), new NotSupportedException("a character this model does not read") })
        {
            SemanticSearcher.EmbedStep = () => throw e;
            var found = Search(library, db);
            SemanticSearcher.EmbedStep = null;
            Check(!found.Ready && library.Status(db).Pack is { Fits: true, Problem: null } && Works(library, db), $"{e.GetType().Name}: that search fails, the pack is not called damaged, the next one works");
        }
        // The files are read in the background, once: nothing waits for it.
        using var http2 = new HttpClient(new Net());
        db = NewLibrary(out dir);
        PutPack(dir, 3, ours: true);
        using var other = new SemanticSearchLibrary(http2);
        int checks = 0;
        using var checking = new ManualResetEventSlim();
        using var go = new ManualResetEventSlim();
        SemanticPackLocation.CheckStep = ct => { Interlocked.Increment(ref checks); checking.Set(); go.Wait(ct); };
        void Fail() { SemanticSearcher.EmbedStep = () => throw new InvalidOperationException("no memory"); }
        Fail();
        var took = System.Diagnostics.Stopwatch.StartNew();
        var sent = new List<FtsStreamChunk>();
        CombinedSearch.StreamAsync("מילה", null, null, r => other.Search(db, r),
            async emit => await emit(new() { Results = [new() { LineId = 1, BookId = 2 }], Done = true }),
            c => { sent.Add(c); return Task.CompletedTask; }, default).GetAwaiter().GetResult();
        bool words = sent.SelectMany(c => c.Results).Any(h => h.LineId == 1), started = checking.Wait(10_000);
        Search(other, db);
        SemanticSearcher.EmbedStep = null;
        Check(words && started && Works(other, db) && other.Status(db).Pack.Fits && took.Elapsed < TimeSpan.FromSeconds(10) && checks == 1,
            $"answered at once with the word results, and searched on while the files are read ({took.Elapsed.TotalSeconds:F1} s, {checks} reading)");
        go.Set();
        // Read and found sound: the same error does not have them read again.
        for (int i = 0; i < 40; i++) { Fail(); Search(other, db); Thread.Sleep(50); }
        SemanticSearcher.EmbedStep = null;
        Check(checks == 1 && other.Status(db).Pack is { Fits: true, Problem: null }, $"found sound: not marked, not read again ({checks})");
        // The same error when a file is damaged indeed: found by its checksum, and the page is told.
        go.Reset(); checking.Reset();
        File.AppendAllText(Path.Combine(Model(dir), "tokenizer.json"), " ");
        Fail();
        Search(other, db);
        SemanticSearcher.EmbedStep = null;
        Check(checking.Wait(10_000) && other.Status(db).Pack.Fits, "files changed: read again, not marked meanwhile");
        go.Set();
        Check(WaitFor(other, p => p.Phase == "damaged").Phase == "damaged" && other.Status(db).Pack.ProblemCode == SemanticPackLocation.DamagedCode, "a damaged file: said soon after, and the page is told");
        // A removal, and a stop of the app, in the middle of the reading.
        foreach (bool remove in new[] { true, false })
        {
            db = NewLibrary(out dir);
            PutPack(dir, 3, ours: true);
            go.Reset(); checking.Reset();
            var last = new SemanticSearchLibrary(http2);
            Fail();
            Search(last, db);
            SemanticSearcher.EmbedStep = null;
            bool reading = checking.Wait(10_000);
            took.Restart();
            bool ended = Task.Run(() => { if (remove) last.Remove(db); else last.Dispose(); }).Wait(10_000);
            Check(reading && ended && took.Elapsed < TimeSpan.FromSeconds(5) && Directory.Exists(Index(dir)) != remove, $"{(remove ? "a removal" : "a stop")} during the reading ends it ({took.Elapsed.TotalSeconds:F1} s)");
            go.Set();
            last.Dispose();
        }
    }

    private static void ServiceLoop()
    {
        string db = NewLibrary(out string dir);
        PutPack(dir, 3, ours: true);
        var net = WithPack(4, updateFrom: 3);
        using var http = new HttpClient(net);
        int asked = 0;
        using var service = new KitveiHakodeshService.SemanticSearch.SemanticSearchService(http,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<KitveiHakodeshService.SemanticSearch.SemanticSearchService>.Instance)
        {
            StartupDelay = TimeSpan.Zero, LibraryPoll = TimeSpan.FromMilliseconds(20),
            // The library cannot be found out (an error of any kind) at the start, at the first check and after it.
            FindLibrary = () => Interlocked.Increment(ref asked) <= 6 ? throw new UnauthorizedAccessException("no access") : db,
        };
        service.StartAsync(default).GetAwaiter().GetResult();
        WaitFor(service.Library, p => Ends.Contains(p.Phase));
        Check(PackOf(dir) == 4 && service.ExecuteTask is { IsCompleted: false }, $"after {Math.Min(asked, 6)} failures the check ran, updated our pack, and the loop still runs ({service.Library.Progress.Phase} {service.Library.Progress.Error})");
        service.StopAsync(default).GetAwaiter().GetResult();
        Check(service.ExecuteTask is { IsCompletedSuccessfully: true }, "a stop ends it");
        // A folder install and the progress stream at once: neither waits for the other.
        bool both = Task.WaitAll([Task.Run(() => service.StartFolderInstall(Path.Combine(_root, "no such folder"))), Task.Run(() => { try { service.Library.Remove(db); } catch (SemanticRefusedException) { } })], 10_000);
        Check(both, "a folder install and a removal at once both end");
        WaitFor(service.Library, p => Ends.Contains(p.Phase) || p.Phase == "removed");
    }

    private static void FromFolder()
    {
        string db = NewLibrary(out string dir);
        string usb = Path.Combine(_root, "usb");
        Directory.CreateDirectory(usb);
        byte[] bundle = Bundle();
        byte[][] parts = [bundle[..150_000], bundle[150_000..]];
        var manifest = new JsonObject
        {
            ["formatVersion"] = 1, ["pack"] = 6, ["model"] = "tiny-test-model", ["library"] = Release,
            ["sha256"] = Convert.ToHexStringLower(SHA256.HashData(bundle)), ["size"] = bundle.Length,
            ["parts"] = new JsonArray(parts.Select((p, i) => (JsonNode?)new JsonObject
            {
                ["file"] = $"{SemanticPackReleases.BundleName}.part{i + 1:D2}", ["size"] = p.Length, ["sha256"] = Convert.ToHexStringLower(SHA256.HashData(p)),
            }).ToArray()),
        };
        File.WriteAllText(Path.Combine(usb, SemanticPackReleases.BundleName + ".manifest.json"), manifest.ToJsonString());
        File.WriteAllBytes(Path.Combine(usb, SemanticPackReleases.BundleName + ".part01"), parts[0]);
        Check(SemanticSearchLibrary.UsesPardesPack(db), "a Zayit library installs Pardes's pack from a folder");
        Check(SemanticSearchLibrary.CheckPackFolder(db, usb) is { Ok: false, ErrorCode: "noBundle" }, "a part is missing: said");
        File.WriteAllBytes(Path.Combine(usb, SemanticPackReleases.BundleName + ".part02"), parts[1]);
        string before = Snapshot(usb);
        var net = new Net { Fails = new HttpRequestException("offline") };
        using var http = new HttpClient(net);
        using var library = new SemanticSearchLibrary(http);
        Check(SemanticSearchLibrary.CheckPackFolder(db, usb) is { Ok: true, Pack: 6 } plan && plan.Bytes == bundle.Length && !Directory.Exists(Index(dir)), "the plan: pack and size, nothing written");
        Check(Install(library, db, usb).Phase == "installed" && PackOf(dir) == 6 && Works(library, db), "installed with no network: " + library.Progress.Error);
        Check(Snapshot(usb) == before && net.Asked.Count == 0, "the folder unchanged, nothing asked of the network");
        Check(SemanticSearchLibrary.CheckPackFolder(db, usb) is { Ok: false, UpToDate: true }, "the same folder again: up to date");
        db = NewLibrary(out dir);
        File.WriteAllBytes(Path.Combine(usb, SemanticPackReleases.BundleName + ".part02"), parts[1].Select(b => (byte)~b).ToArray());
        Check(Install(library, db, usb) is { Phase: "failed", ErrorCode: "damaged" } && !Directory.Exists(Index(dir)), "a damaged part: refused");
    }

    /// <summary>A set Otzaria installed before the vectors' new format: searched where it lies, by its own model (Meivin keys
    /// the lines from the app's store, Daas from the lines' text), and never written to.</summary>
    private static void OtzariaOldSets()
    {
        string root = Path.Combine(_root, "otzaria-old");
        string db = OtzariaOldSet.PutLibrary(Path.Combine(root, "books"));
        string vectors = OtzariaSemanticPack.VectorsDir(db);
        var lines = OtzariaOldSet.Lines(db);
        using var http = new HttpClient(new Net { Fails = new HttpRequestException("offline") });
        var library = new SemanticSearchLibrary(http);
        SemanticSearchResult Ask(string text)
        {
            // The first search starts the app's chunk-key store; the page asks again until it is built.
            var waited = System.Diagnostics.Stopwatch.StartNew();
            while (true)
            {
                var r = library.Search(db, new SemanticSearchRequest { Query = text, Count = 50 });
                if (r.Error != SemanticSearcher.IndexBuilding || waited.Elapsed > TimeSpan.FromSeconds(60)) return r;
                Thread.Sleep(100);
            }
        }
        // Meivin's, then Otzaria switches to Daas while the app is open.
        foreach (var model in new[] { OtzariaSemanticModel.Meivin, OtzariaSemanticModel.Daas })
        {
            OtzariaOldSet.Put(db, model);
            string before = Snapshot(root);
            var s = library.Status(db);
            Check(s.Pack is { Fits: true, SameRelease: true, InstalledByApp: false, Problem: null } && s.Pack.ModelId == model.FamilyId && !s.CanRemove,
                $"{model.Name}: in place, Otzaria's, not ours to remove ({s.Pack.ProblemCode})");
            string wrong = "";
            foreach (var (id, book, text) in lines)
                if (Ask(text) is not { Ready: true, Results: [var first, ..] } || first.LineId != id || first.BookId != book) wrong += $" {id}";
            Check(wrong.Length == 0, $"{model.Name}: every line finds itself first, in its book{wrong}");
            Check(Ask(lines[0].Text).SnippetTexts.Any(t => t.LineId == lines[0].Id && t.Text.Length > 0), $"{model.Name}: with its text");
            Check(Snapshot(root) == before, $"{model.Name}: Otzaria's files unchanged");
        }
        // Otzaria in the middle of an install: the pointer names a set that is not there yet.
        string current = Path.Combine(vectors, "CURRENT");
        string pointer = File.ReadAllText(current);
        File.WriteAllText(current, """{"set":"gen-000009/set.json"}""");
        Check(!library.Status(db).Pack.Fits && !Ask(lines[0].Text).Ready, "half-written: not usable");
        File.WriteAllText(current, pointer);
        Check(library.Status(db).Pack.Fits && Ask(lines[0].Text).Ready, "whole again: searched, no restart");
        // A damaged segment: said, never repaired or deleted.
        library.Dispose();
        library = new SemanticSearchLibrary(http);
        string segment = Directory.GetFiles(Path.Combine(vectors, "segments"), "801d*.oxv").Single();
        File.WriteAllBytes(segment, File.ReadAllBytes(segment)[..3000]);
        string damaged = Snapshot(root);
        var found = Ask(lines[0].Text);
        var after = library.Status(db);
        Check(!found.Ready && after.Pack.ProblemCode == SemanticPackLocation.DamagedCode && !after.CanRemove, $"damaged: said ({found.Error}; {after.Pack.ProblemCode})");
        Check(Snapshot(root) == damaged, "damaged: Otzaria's files left as they are");
        library.Dispose();
    }
}
