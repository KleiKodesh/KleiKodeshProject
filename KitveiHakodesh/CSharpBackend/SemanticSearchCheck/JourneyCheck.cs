using System.Diagnostics;
using System.Text.Json;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using KitveiHakodesh.Core.SeforimLibraryDownload;
using KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// User journeys (CI: semantic-search-journeys.yml): drives <see cref="SemanticSearchLibrary"/> the way the service's
/// Dispatcher does for the tab (semanticStatus, semanticCheckUpdates, semanticInstall + progress, semanticCancelInstall,
/// semanticSearch, semanticRemove) and asserts what the tab shows: the Hebrew texts SemanticSearchTab.vue picks for the
/// status and progress (read from the he locale), and real search hits. Other apps are laid out at the real places the
/// app looks for them (%AppData% of the runner), with their real files. CI only: it writes and deletes those folders.
/// </summary>
static class JourneyCheck
{
    static int _failures;
    static JsonElement _he;
    static readonly Stopwatch Clock = Stopwatch.StartNew();

    static void Check(bool ok, string what)
    {
        if (!ok) _failures++;
        Console.WriteLine($"[{Clock.Elapsed.TotalMinutes,5:F1}] {(ok ? "ok  " : "FAIL")} {what}");
    }

    static void Log(string what) => Console.WriteLine($"[{Clock.Elapsed.TotalMinutes,5:F1}]      {what}");

    /// <summary>A text of the he locale, by its key under fullTextSearch.semantic, with {name} filled in.</summary>
    static string He(string key, params (string name, string value)[] args)
    {
        var e = _he;
        foreach (string part in key.Split('.'))
            if (e.ValueKind != JsonValueKind.Object || !e.TryGetProperty(part, out e)) return $"<missing he text {key}>";
        string s = e.GetString() ?? "";
        foreach (var (name, value) in args) s = s.Replace("{" + name + "}", value);
        return s;
    }

    /// <summary>A size as the tab writes it (SemanticSearchTab.vue mb()).</summary>
    static string Mb(long bytes) => bytes < 0 ? "?" : bytes >= 1L << 30
        ? (bytes / (double)(1L << 30)).ToString("F2", System.Globalization.CultureInfo.InvariantCulture) + " GB"
        : Math.Round(bytes / 1048576.0, MidpointRounding.AwayFromZero).ToString(System.Globalization.CultureInfo.InvariantCulture) + " MB";

    /// <summary>The lines the tab shows for a status and progress (SemanticSearchTab.vue template), in order.</summary>
    static List<string> Tab(SemanticSearchStatus s, SemanticPackProgress? progress = null)
    {
        var p = progress ?? s.Progress;
        bool busy = p.Phase is "listing" or SemanticSearchLibrary.BusyElsewherePhase or "downloading" or "verifying" or "unpacking";
        bool offer = s.Unsupported == null && !busy && s.AvailableTag.Length > 0 && s.UpdateAvailable;
        var lines = new List<string>();
        if (s.Unsupported != null) lines.Add(He("unsupported." + s.Unsupported));
        else if (s.Pack.Problem != null) lines.Add(He("problem." + (s.Pack.ProblemCode == SemanticPackLocation.DamagedCode && offer ? "packDamagedOffer" : s.Pack.ProblemCode)));
        if (s.VectorsBehind) lines.Add(He("vectorsBehind", ("vectors", s.Pack.PackLibrary), ("library", s.Pack.DbLibrary)));
        if (s.CheckErrorCode != null && !busy) lines.Add(He("checkError." + s.CheckErrorCode));
        if (busy) lines.Add(p.Phase == "downloading" && p.Total > 0 ? $"{100 * p.Done / p.Total}% · {Mb(p.Done)} / {Mb(p.Total)}" : He("phase." + p.Phase));
        else
        {
            if (offer)
                lines.Add(He(s.Pack.Fits ? "update" : "download", ("size", Mb(s.UpdateBytes > 0 ? s.UpdateBytes : s.AvailableBytes))));
            if (s.CanRemove) lines.Add(He("remove", ("size", Mb(s.RemovableBytes))));
            if (p.Phase == "failed") lines.Add(He("folder.error." + (p.ErrorCode ?? "failed")));
            else if (p.Phase.Length > 0 && p.Phase is not ("idle" or "damaged")) lines.Add(He("phase." + p.Phase));
        }
        return lines;
    }

    static List<string> Show(SemanticSearchLibrary lib, string db, string when)
    {
        var s = lib.Status(db);
        var lines = Tab(s);
        Log($"tab {when}: [{string.Join(" | ", lines)}] fits {s.Pack.Fits} source '{s.Pack.Source}' kind {s.LibraryKind} folder {s.Folder}");
        return lines;
    }

    static bool Offers(List<string> tab) => tab.Any(l => l.StartsWith(He("download", ("size", "")).Split('(')[0], StringComparison.Ordinal));

    static readonly string[] Terminal = ["installed", "staged", "failed", "none", "uptodate", "cancelled"];

    /// <summary>Starts an install (the tab's download button) and waits for its end; never takes the last install's end for it.</summary>
    static async Task<SemanticPackProgress> Install(SemanticSearchLibrary lib, string db, TimeSpan limit)
    {
        bool started = false;
        void Started(SemanticPackProgress p) => started = true;
        lib.ProgressChanged += Started;
        lib.StartInstall(db);
        var sw = Stopwatch.StartNew();
        while (!(started && Terminal.Contains(lib.Progress.Phase)) && sw.Elapsed < limit) await Task.Delay(500);
        lib.ProgressChanged -= Started;
        Log($"install ended: {lib.Progress.Phase} {lib.Progress.Error}");
        return lib.Progress;
    }

    static SemanticSearchResult Search(SemanticSearchLibrary lib, string db, string query, string when)
    {
        SemanticSearchResult r;
        var waited = System.Diagnostics.Stopwatch.StartNew();
        while (true)
        {
            try { r = lib.Search(db, new SemanticSearchRequest { Query = query, Count = 50 }); }
            catch (Exception e) { Check(false, $"search {when} threw {e.GetType().Name}: {e.Message}"); return new SemanticSearchResult(); }
            // As the user does: Otzaria's chunk keys are built in the background the first time (and after the library
            // changed); the page says the index is being built, and the search is asked again.
            if (r.Error != SemanticSearcher.IndexBuilding || waited.Elapsed > TimeSpan.FromMinutes(15)) break;
            Thread.Sleep(2000);
        }
        if (waited.Elapsed > TimeSpan.FromSeconds(5)) Log($"search {when}: waited {waited.Elapsed.TotalSeconds:F0} s for the index");
        Log($"search {when}: ready {r.Ready}, {r.Results.Count} hits, {r.SnippetTexts.Count} texts, error {r.Error ?? "-"}");
        return r;
    }

    static bool GoodHits(SemanticSearchResult r) =>
        r.Ready && r.Results.Count > 0 && r.Results.All(h => r.SnippetTexts.Any(t => t.LineId == h.LineId && t.Text.Length > 0));

    static HttpClient Online()
    {
        var http = new HttpClient { Timeout = Timeout.InfiniteTimeSpan };
        http.DefaultRequestHeaders.UserAgent.ParseAdd("KitveiHakodesh-check");
        return http;
    }

    /// <summary>No network: every request goes to a proxy that is not there.</summary>
    static HttpClient Offline() => new(new HttpClientHandler { Proxy = new System.Net.WebProxy("http://127.0.0.1:9"), UseProxy = true }) { Timeout = TimeSpan.FromSeconds(20) };

    static string AppData => KitveiHakodesh.Core.Settings.UserProfile.RoamingAppData;
    static string ZayitDir => Path.Combine(AppData, "io.github.kdroidfilter.seforimapp", "databases");
    static string PardesDir => Path.Combine(AppData, "io.github.efrul.pardes", "databases");
    static string OtzariaBooks => Path.Combine(AppData, "otzaria", "books");

    /// <summary>A library at <paramref name="dir"/>: the downloaded seforim.db hard-linked there (same file, no copy;
    /// the workflow keeps it on the system drive, where %AppData% is),
    /// with the release stamp Zayit / Pardes write beside it (none for Otzaria).</summary>
    static string Library(string dir, string sourceDb, string? release)
    {
        Directory.CreateDirectory(dir);
        string db = Path.Combine(dir, "seforim.db");
        if (!File.Exists(db) && !CreateHardLink(db, sourceDb, IntPtr.Zero))
            throw new IOException($"no hard link {db} -> {sourceDb} (error {System.Runtime.InteropServices.Marshal.GetLastWin32Error()})");
        if (release != null) File.WriteAllText(Path.Combine(dir, "release_info.txt"), release);
        return db;
    }

    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)]
    static extern bool CreateHardLink(string newFile, string existingFile, IntPtr security);

    /// <summary>Deletes what it can, as an uninstaller does (open files stay); returns the files that stayed.</summary>
    static int Uninstall(string dir)
    {
        if (!Directory.Exists(dir)) return 0;
        int left = 0;
        foreach (var f in new DirectoryInfo(dir).EnumerateFiles("*", SearchOption.AllDirectories).ToList())
            try { f.Delete(); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { left++; }
        try { Directory.Delete(dir, true); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        Log($"uninstalled {dir}: {left} file(s) in use stayed");
        return left;
    }

    static void Extract(string zipsDir, string target)
    {
        Directory.CreateDirectory(target);
        foreach (var z in Directory.GetFiles(zipsDir, "*.zip")) System.IO.Compression.ZipFile.ExtractToDirectory(z, target, true);
    }

    public static async Task<int> Run(string leg, string[] a)
    {
        // It deletes and damages the other apps' real folders in %AppData%: only on a CI runner.
        if (Environment.GetEnvironmentVariable("GITHUB_ACTIONS") != "true") throw new InvalidOperationException("journeys run only in GitHub Actions");
        _he = JsonDocument.Parse(File.ReadAllBytes(a[0])).RootElement.GetProperty("semantic");
        Log($"app root {KitveiHakodesh.Core.Common.AppFileLocator.AppRoot}; our folder {SemanticPackLocation.AppFolder}");
        switch (leg)
        {
            case "new-user": await NewUser(a[1], a[2], a[3]); break;
            case "apps": await Apps(a[1], a[2], a[3], a[4]); break;
            case "otzaria": await Otzaria(a[1], a[2], a[3]); break;
            default: throw new ArgumentException("leg: new-user | apps | otzaria");
        }
        Console.WriteLine(_failures == 0 ? "ALL OK" : $"{_failures} FAILED");
        return _failures == 0 ? 0 : 1;
    }

    /// <summary>Child process of <see cref="NewUser"/>: another window of the app downloading (or one killed mid-download).</summary>
    public static async Task<int> Child(string db, long killAt)
    {
        using var http = Online();
        using var lib = new SemanticSearchLibrary(http);
        lib.StartInstall(db);
        bool told = false;
        while (!Terminal.Contains(lib.Progress.Phase))
        {
            if (!told && lib.Progress.Phase == "downloading") { told = true; Console.WriteLine("CHILD downloading"); }
            if (killAt > 0 && lib.Progress.Phase == "downloading" && lib.Progress.Done >= killAt)
            {
                Console.WriteLine($"CHILD killed at {lib.Progress.Done}");
                Environment.Exit(99); // as a crash: no cleanup
            }
            await Task.Delay(200);
        }
        Console.WriteLine($"CHILD {lib.Progress.Phase} {lib.Progress.Error}");
        return lib.Progress.Phase == "installed" ? 0 : 1;
    }

    static Process StartChild(string db, long killAt, TaskCompletionSource? downloading = null)
    {
        var psi = new ProcessStartInfo(Environment.ProcessPath!, $"journey-child \"{db}\" {killAt}")
            { RedirectStandardOutput = true, UseShellExecute = false };
        var child = Process.Start(psi)!;
        child.OutputDataReceived += (_, e) =>
        {
            if (e.Data == null) return;
            Log("  child: " + e.Data);
            if (e.Data == "CHILD downloading") downloading?.TrySetResult();
        };
        child.BeginOutputReadLine();
        return child;
    }

    /// <summary>
    /// A new user with Zayit's library and nothing else: the offer, download with progress, cancel, a crash in the
    /// middle and the resume, installed, searches, a restart offline, a second window downloading at the same time,
    /// remove, then Zayit uninstalled while the app runs and while it is closed.
    /// </summary>
    static async Task NewUser(string sourceDb, string release, string queries)
    {
        string db = Library(ZayitDir, sourceDb, release);
        string query = File.ReadLines(queries).First(q => q.Trim().Length > 0);
        using var http = Online();
        var lib = new SemanticSearchLibrary(http);

        var tab = Show(lib, db, "first open (local status)");
        Check(!lib.Status(db).Pack.Installed && tab.Count == 0, "nothing installed: no pack, nothing offered before the check");
        Check(lib.Status(db).LibraryKind == "zayit", "Zayit's library is seen as Zayit's");
        Check(Search(lib, db, query, "before any pack") is { Ready: false }, "a search before any pack: not ready, no crash");
        await lib.CheckForUpdatesAsync(default, db);
        tab = Show(lib, db, "after the update check");
        var st = lib.Status(db);
        Check(Offers(tab) && st.AvailableBytes > 0, "the tab offers the download with its size");
        Check(SemanticSearchLibrary.FolderFor(db) == ZayitDir, "the pack goes beside Zayit's library (user, 2026-12-08)");

        // Download, progress, cancel.
        lib.StartInstall(db);
        var sw = Stopwatch.StartNew();
        while (!(lib.Progress.Phase == "downloading" && lib.Progress.Done > 0) && sw.Elapsed < TimeSpan.FromMinutes(5)) await Task.Delay(100);
        tab = Tab(lib.Status(db), lib.Progress);
        Log($"tab downloading: [{string.Join(" | ", tab)}]");
        Check(tab.Any(l => l.Contains('%') && l.Contains(" / ")), "while downloading the tab shows percent and MB done / total");
        lib.CancelInstall();
        var limit = Stopwatch.StartNew();
        while (!Terminal.Contains(lib.Progress.Phase) && limit.Elapsed < TimeSpan.FromMinutes(2)) await Task.Delay(200);
        var end = lib.Progress;
        Check(end.Phase == "cancelled" && Tab(lib.Status(db), end).Contains(He("phase.cancelled")), "cancel: the tab says cancelled");
        Check(!Directory.EnumerateFiles(ZayitDir, "*.part", SearchOption.AllDirectories).Any(),
            "cancel leaves no partial file");
        Check(Offers(Show(lib, db, "after cancel")), "after cancel the download is offered again");

        // A crash in the middle of the download (another process, killed), then the download again: it resumes.
        var crashed = StartChild(db, 64L << 20);
        await crashed.WaitForExitAsync();
        Check(crashed.ExitCode == 99, "the app was killed in the middle of the download");
        // The part is preallocated (parallel slices), so its length says nothing: the resume record beside it names the
        // slices written in full, which is what a restart may keep.
        var records = Directory.Exists(ZayitDir)
            ? Directory.EnumerateFiles(ZayitDir, "*.part.resume.json", SearchOption.AllDirectories).ToList() : [];
        var record = records.Count == 1 ? SeforimLibraryDownloadResumeRecord.Load(records[0]) : null;
        // as the downloader counts them: the last slice may be shorter
        long left = record?.DoneChunks is { } doneChunks && record.ChunkBytes > 0
            ? doneChunks.Sum(i => Math.Min(record.ChunkBytes, record.Size - i * record.ChunkBytes)) : 0;
        Log($"left by the crash: {records.Count} resume record(s), {record?.DoneChunks?.Count ?? 0} slices of {Mb(record?.ChunkBytes ?? 0)} done = {Mb(left)}, etag {(record?.ETag == null ? "none" : "kept")}");
        Check(left > 0, "the crash left a readable resume record with the slices done");
        lib.Dispose();
        lib = new SemanticSearchLibrary(http); // the app started again
        await lib.CheckForUpdatesAsync(default, db);
        Check(Offers(Show(lib, db, "after the crash and restart")), "after a crash the download is offered again");
        long firstReport = -1;
        lib.ProgressChanged += p => { if (firstReport < 0 && p.Phase == "downloading" && p.Done > 0) firstReport = p.Done; };
        end = await Install(lib, db, TimeSpan.FromMinutes(40));
        Log($"first progress after the restart: {Mb(firstReport)}");
        // The first report after the restart counts the kept slices; a fresh start would first report 8 MB.
        Check(left > 0 && firstReport >= left, "the download resumed where the crash left it");
        Check(end.Phase == "installed" && Tab(lib.Status(db), end).Contains(He("phase.installed")), "installed: the tab says installed");
        tab = Show(lib, db, "installed");
        st = lib.Status(db);
        Check(st.Pack is { Fits: true, InstalledByApp: true } && st.CanRemove && !Offers(tab) && tab.Any(l => l.StartsWith(He("remove", ("size", "")).Split('(')[0])),
            "installed: no download offered, remove offered");
        var hits = Search(lib, db, query, "with the installed pack");
        Check(GoodHits(hits), "a search gives hits, each with its text");
        Check(GoodHits(Search(lib, db, query + " ", "again")), "the second search too");

        // Restart with no network: the installed pack still searches; the update check fails quietly.
        lib.Dispose();
        using (var offline = Offline())
        {
            var off = new SemanticSearchLibrary(offline);
            Check(Show(lib: off, db, "offline start").Count >= 1 && off.Status(db).Pack.Fits, "offline start: the pack is there");
            await off.CheckForUpdatesAsync(default, db);
            tab = Show(off, db, "offline, after the update check");
            Check(off.Status(db) is { CheckErrorCode: "network", Pack.Fits: true } && tab.Contains(He("checkError.network")), "offline update check: the tab says there is no connection, the pack stays");
            Check(GoodHits(Search(off, db, query, "offline")), "offline: searches work");
            off.Dispose();
        }
        lib = new SemanticSearchLibrary(http);

        // Remove, then two windows download at once into the same folder.
        long freed = lib.Remove(db);
        Show(lib, db, "after remove");
        Check(freed > 0 && !lib.Status(db).Pack.Installed, "remove frees the disk and the pack is gone");
        await lib.CheckForUpdatesAsync(default, db);
        Check(Offers(Show(lib, db, "after remove")), "after remove the download is offered again");
        var downloading = new TaskCompletionSource();
        var second = StartChild(db, 0, downloading);
        // The other window holds the folder once it downloads.
        await Task.WhenAny(downloading.Task, second.WaitForExitAsync(), Task.Delay(TimeSpan.FromMinutes(5)));
        Check(downloading.Task.IsCompleted, "the other window is downloading");
        string? waitingText = null;
        void Waiting(SemanticPackProgress p) { if (p.Phase == SemanticSearchLibrary.BusyElsewherePhase) waitingText ??= string.Join(" | ", Tab(lib.Status(db), p)); }
        lib.ProgressChanged += Waiting;
        end = await Install(lib, db, TimeSpan.FromMinutes(40));
        lib.ProgressChanged -= Waiting;
        await second.WaitForExitAsync();
        Log($"tab while the other window downloads: [{waitingText}]");
        Check(waitingText == He("phase.busyElsewhere"), "the second window says it waits for the download in the other window");
        Log($"two windows: this one {end.Phase} {end.Error}; the other exit {second.ExitCode}");
        tab = Tab(lib.Status(db), end);
        Check(end.Phase is "uptodate" or "installed" && second.ExitCode == 0 && !tab.Any(l => l.Contains("<missing")),
            "two windows downloading: the first installs, the second then finds it up to date");
        Check(lib.Status(db).Pack.Fits, "two windows downloading: one good pack in the end");
        Check(GoodHits(Search(lib, db, query, "after two windows downloaded")), "a search after two windows downloaded");

        // Zayit uninstalled while the app runs (and a search has the pack open), then the app closed and opened.
        Uninstall(ZayitDir);
        var during = Search(lib, db, query, "Zayit uninstalled, app still open");
        Check(during.Ready || during.Error != null, "a search after Zayit was uninstalled answers (results or a reason), no crash");
        // The app then finds no library (the service passes ""): the search says not ready and lets go of what it held open.
        Check(Search(lib, "", query, "Zayit uninstalled, no library found") is { Ready: false },
            "Zayit uninstalled, no library found: a search says not ready");
        Check(Uninstall(ZayitDir) == 0, "Zayit uninstalled, no library found: nothing of Zayit's is held open any more");
        tab = Show(lib, db, "Zayit uninstalled, app open");
        Check(tab.All(l => !l.Contains("<missing")) && (lib.Status(db).Pack.Fits == (File.Exists(db) && Directory.Exists(lib.Status(db).Pack.IndexDir))),
            "Zayit uninstalled while open: the tab shows the pack usable only while its files are there");
        lib.Dispose();
        Uninstall(ZayitDir); // what stayed in use goes once the app closed
        lib = new SemanticSearchLibrary(http);
        string gone = Path.Combine(ZayitDir, "seforim.db");
        tab = Show(lib, gone, "Zayit gone, app restarted");
        Check(!lib.Status(gone).Pack.Installed, "Zayit gone: no stale pack");
        Check(Search(lib, gone, query, "Zayit gone") is { Ready: false }, "Zayit gone: a search says not ready, no crash");
        var none = lib.Status("");
        Check(!none.Pack.Installed, "no library at all: status works");
        Check(Search(lib, "", query, "no library at all") is { Ready: false }, "no library at all: a search says not ready, no crash");
        try { lib.Remove(""); Check(false, "no library at all: Remove refuses"); }
        catch (InvalidOperationException) { Check(true, "no library at all: Remove refuses"); }
        Check((await Install(lib, "", TimeSpan.FromMinutes(1))).Phase == "none", "no library at all: nothing to download");
        // Zayit installed again: the download is offered again and works.
        db = Library(ZayitDir, sourceDb, release);
        await lib.CheckForUpdatesAsync(default, db);
        Check(Offers(Show(lib, db, "Zayit installed again")), "Zayit installed again: the download is offered");
        lib.Dispose();
    }

    /// <summary>
    /// Several apps: Pardes (its own pack and library), Zayit, our own download. Which pack wins, switching the open
    /// library between them and back, removing them one by one and installing again.
    /// </summary>
    static async Task Apps(string sourceDb, string release, string pardesZips, string queries)
    {
        string query = File.ReadLines(queries).First(q => q.Trim().Length > 0);
        string pardesDb = Library(PardesDir, sourceDb, release);
        Extract(pardesZips, PardesDir);
        string zayitDb = Library(ZayitDir, sourceDb, release);
        using var http = Online();
        var lib = new SemanticSearchLibrary(http);

        var s = lib.Status(pardesDb);
        Show(lib, pardesDb, "Pardes's library");
        Check(s.LibraryKind == "pardes" && s.Pack is { Fits: true, Source: "library", InstalledByApp: false } && !s.CanRemove, "Pardes: its own pack used in place, not ours to remove");
        Check(GoodHits(Search(lib, pardesDb, query, "Pardes")), "Pardes: search");
        s = lib.Status(zayitDb);
        Show(lib, zayitDb, "Zayit's library, Pardes installed");
        Check(s.LibraryKind == "zayit" && s.Pack is { Fits: true, Source: "pardes" }, "Zayit with Pardes installed: Pardes's pack serves Zayit's library");
        // Pardes -> Zayit -> Pardes on one running app.
        Check(GoodHits(Search(lib, zayitDb, query, "Zayit")), "switch to Zayit: search");
        Check(GoodHits(Search(lib, pardesDb, query, "back to Pardes")), "back to Pardes: search");
        Check(GoodHits(Search(lib, zayitDb, query, "Zayit again")), "Zayit again: search");

        // Our own download for Zayit (beside Zayit's library): ours wins over Pardes's.
        await lib.CheckForUpdatesAsync(default, zayitDb);
        var end = await Install(lib, zayitDb, TimeSpan.FromMinutes(40));
        s = lib.Status(zayitDb);
        Show(lib, zayitDb, "our download for Zayit");
        Check(end.Phase == "installed" && s.Pack is { Fits: true, InstalledByApp: true } && s.CanRemove, "our download installed; ours is used and ours to remove");
        Check(GoodHits(Search(lib, zayitDb, query, "Zayit, our pack")), "Zayit with our pack: search");
        Check(lib.Status(pardesDb).Pack.Source == "library", "Pardes's library still uses Pardes's own pack");

        // Pardes uninstalled (app open): Zayit keeps our pack; Pardes's library is gone.
        Uninstall(PardesDir);
        Check(GoodHits(Search(lib, zayitDb, query, "Pardes uninstalled")), "Pardes uninstalled: Zayit still searches with our pack");
        Show(lib, Path.Combine(PardesDir, "seforim.db"), "Pardes's library gone");
        Check(!lib.Status(Path.Combine(PardesDir, "seforim.db")).Pack.Fits, "Pardes's library gone: no stale pack for it");
        // Pardes installed again: its pack serves its library again.
        pardesDb = Library(PardesDir, sourceDb, release);
        Extract(pardesZips, PardesDir);
        Check(lib.Status(pardesDb).Pack is { Fits: true, Source: "library" } && GoodHits(Search(lib, pardesDb, query, "Pardes installed again")), "Pardes installed again: its pack searches");

        // Our pack removed: Zayit falls back to Pardes's.
        lib.Remove(zayitDb);
        Show(lib, zayitDb, "our pack removed");
        Check(lib.Status(zayitDb).Pack is { Fits: true, Source: "pardes" } && GoodHits(Search(lib, zayitDb, query, "ours removed")), "ours removed: Zayit falls back to Pardes's pack");
        // Remove of another app's pack is refused.
        bool refused = false;
        try { lib.Remove(pardesDb); } catch (InvalidOperationException) { refused = true; }
        Check(refused && lib.Status(pardesDb).Pack.Fits, "Remove of Pardes's own pack is refused, it stays");
        // Zayit uninstalled with the app closed; Pardes stays.
        lib.Dispose();
        Uninstall(ZayitDir);
        lib = new SemanticSearchLibrary(http);
        Check(GoodHits(Search(lib, pardesDb, query, "Zayit gone")), "Zayit gone: Pardes searches");
        // A library of another release: Pardes's pack still serves it (Pardes's rule), not the same release.
        zayitDb = Library(ZayitDir, sourceDb, "v3-20270101000000");
        s = lib.Status(zayitDb);
        Check(s.Pack is { Fits: true, SameRelease: false } && GoodHits(Search(lib, zayitDb, query, "library newer than the vectors")),
            "library updated after the vectors were made: still searches");
        // A damaged pack of Pardes's: a vectors file cut short. Nothing was checked for yet, so no download is offered with it.
        var biggest = new DirectoryInfo(Path.Combine(PardesDir, SemanticPackLocation.IndexDirName)).EnumerateFiles("*", SearchOption.AllDirectories).OrderByDescending(f => f.Length).First();
        lib.Dispose();
        using (var f = biggest.Open(FileMode.Open)) f.SetLength(f.Length / 2);
        lib = new SemanticSearchLibrary(http);
        var r = Search(lib, pardesDb, query, "damaged pack");
        var tab = Show(lib, pardesDb, "damaged pack");
        Check(!r.Ready && lib.Status(pardesDb).Pack.ProblemCode == SemanticPackLocation.DamagedCode && tab.Contains(He("problem.packDamaged")), "a damaged pack: the search is not ready, the tab says a file is damaged");
        await lib.CheckForUpdatesAsync(default, pardesDb);
        tab = Show(lib, pardesDb, "damaged pack, after the check");
        Check(Offers(tab) && tab.Contains(He("problem.packDamagedOffer")), "a damaged pack: once a download is there, the tab says to download it here");
        Check(biggest.Exists && Directory.Exists(Path.Combine(PardesDir, SemanticPackLocation.ModelDirName)), "Pardes's files are left as they are");
        lib.Dispose();
    }

    /// <summary>
    /// Otzaria installed, with a set of its earlier format as Otzaria left it (<see cref="OtzariaOldSet"/>: small, with its own
    /// small library): Meivin's searches; Otzaria switches to Daas while the app is open; an install over Otzaria's set is
    /// refused with the tab's text; the library updated; Zayit -> Otzaria -> Zayit. The vectors of the engine's format, real
    /// ones, are the by-hand job otzaria-vectors of semantic-search-check.yml.
    /// </summary>
    /// <param name="zayitDb">Zayit's library of <paramref name="zayitRelease"/>, the release the Pardes pack is built on (its line ids).</param>
    static async Task Otzaria(string zayitDb, string zayitRelease, string queries)
    {
        string query = File.ReadLines(queries).First(q => q.Trim().Length > 0);
        string db = OtzariaOldSet.PutLibrary(OtzariaBooks);
        var line = OtzariaOldSet.Lines(db)[0]; // a line of that library, asked for by its own words
        // No full-text index: Otzaria's earlier sets are searched by the library's lines themselves (the app's chunk-key store).
        using var http = Online();
        var lib = new SemanticSearchLibrary(http);
        Check(SemanticSearchLibrary.IsOtzariaLibrary(db) && lib.Status(db).LibraryKind == "otzaria", "Otzaria's library is seen as Otzaria's");
        bool Finds(SemanticSearchResult found) => GoodHits(found) && found.Results[0].LineId == line.Id;

        OtzariaOldSet.Put(db, OtzariaSemanticModel.Meivin);
        var s = lib.Status(db);
        var tab = Show(lib, db, "Otzaria's Meivin set");
        Check(s.Pack is { Fits: true, InstalledByApp: false } && !s.CanRemove && s.Pack.ModelId == OtzariaSemanticModel.Meivin.FamilyId, "Otzaria's set used in place, not ours to remove");
        Check(Finds(Search(lib, db, line.Text, "Otzaria Meivin")), "Otzaria Meivin: a line's words find that line");
        // Install over Otzaria's set: refused, the tab says why.
        var end = await Install(lib, db, TimeSpan.FromMinutes(2));
        tab = Tab(lib.Status(db), end);
        Log($"tab after install over Otzaria's set: [{string.Join(" | ", tab)}]");
        Check(end.Phase == "failed" && lib.Status(db).Pack.Fits && tab.Contains(He("folder.error.otzariasOwn")), "install over Otzaria's set is refused, the tab says Otzaria keeps it, its set stays");
        // Otzaria switches to Daas while the app is open.
        OtzariaOldSet.Put(db, OtzariaSemanticModel.Daas);
        s = lib.Status(db);
        Show(lib, db, "Otzaria switched to Daas");
        Check(s.Pack.ModelId == OtzariaSemanticModel.Daas.FamilyId && s.Pack.Fits, "Otzaria switched to Daas: the tab shows Daas");
        Check(Finds(Search(lib, db, line.Text, "Otzaria Daas")), "after Otzaria's switch the open app searches with Daas, no restart");
        // The library updated by Otzaria (a newer version) while the set stays: still searches, no download offered.
        SetDbVersion(db, OtzariaSemanticPack.LibraryVersion(db) + 1);
        s = lib.Status(db);
        tab = Show(lib, db, "library updated");
        Check(s is { VectorsBehind: true, UpdateAvailable: false, Pack: { Fits: true, SameRelease: false } } && Finds(Search(lib, db, line.Text, "library updated")),
            "library updated after the vectors: still searches, nothing offered over Otzaria's set");
        Check(tab.Contains(He("vectorsBehind", ("vectors", s.Pack.PackLibrary), ("library", s.Pack.DbLibrary))), "the tab says the vectors are of an older library");
        SetDbVersion(db, OtzariaSemanticPack.LibraryVersion(db) - 1);
        // Otzaria's set half-written (CURRENT points at a set that is not there).
        string cur = Path.Combine(OtzariaSemanticPack.VectorsDir(db), "CURRENT");
        string saved = File.ReadAllText(cur);
        File.WriteAllText(cur, "{\"set\":\"missing-set.json\"}");
        Search(lib, db, line.Text, "Otzaria's set half-written");
        Show(lib, db, "Otzaria's set half-written");
        Check(!lib.Status(db).Pack.Fits, "Otzaria's set half-written: not shown as usable, no crash");
        File.WriteAllText(cur, saved);
        Check(Finds(Search(lib, db, line.Text, "Otzaria's set whole again")), "Otzaria's set whole again: searches");
        // Zayit -> Otzaria -> Zayit (Zayit's library beside, searched with the Pardes pack we download).
        string zayit = Library(ZayitDir, zayitDb, zayitRelease);
        await lib.CheckForUpdatesAsync(default, zayit);
        end = await Install(lib, zayit, TimeSpan.FromMinutes(40));
        Check(end.Phase == "installed", "Zayit's pack downloaded");
        Check(GoodHits(Search(lib, zayit, query, "Zayit")), "Zayit: search");
        Check(Finds(Search(lib, db, line.Text, "Otzaria")), "switch to Otzaria: search");
        Check(GoodHits(Search(lib, zayit, query, "Zayit again")), "back to Zayit: search");
        // Otzaria uninstalled while open.
        lib.Dispose();
        lib = new SemanticSearchLibrary(http);
        Uninstall(Path.Combine(AppData, "otzaria"));
        string gone = Path.Combine(OtzariaBooks, "seforim.db");
        Show(lib, gone, "Otzaria uninstalled");
        Check(!lib.Status(gone).Pack.Installed && lib.Search(gone, new SemanticSearchRequest { Query = query }) is { Ready: false }, "Otzaria uninstalled: nothing stale, no crash");
        Check(GoodHits(Search(lib, zayit, query, "Zayit after Otzaria went")), "Zayit still searches after Otzaria went");
        lib.Dispose();
    }

    static void SetDbVersion(string db, int version)
    {
        using var c = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={db};Pooling=False");
        c.Open();
        using var cmd = c.CreateCommand();
        cmd.CommandText = "UPDATE schema_meta SET value = $v WHERE key = 'db_version'";
        cmd.Parameters.AddWithValue("$v", version.ToString(System.Globalization.CultureInfo.InvariantCulture));
        Log($"db_version -> {version}: {cmd.ExecuteNonQuery()} row(s)");
    }
}
