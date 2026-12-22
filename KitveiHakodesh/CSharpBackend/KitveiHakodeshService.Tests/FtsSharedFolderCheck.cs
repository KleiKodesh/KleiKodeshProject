using System.Diagnostics;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using KitveiHakodesh.Search;
using Microsoft.Data.Sqlite;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// The full-text index folder shared with another process (the engine's cross-process lock, engine
/// ENGINE-REFERENCE "Several processes on one index folder"), with a real second process (this
/// program again, --fts-shared-child):
/// - another process holding the update lock: the build waits (busy, nothing changed), searches go
///   on, a reset waits for it and then completes;
/// - a reset while another process has the index open replaces it in place (no folder delete under
///   it); that process sees the new commit after its ReloadIfChanged;
/// - another process committing an index of a different library: the next search notices, the
///   index is reset and rebuilt from this app's library;
/// - another process emptying the index and stopping (an unfinished build): the next search
///   notices and this app builds it again; right after a reset the index is not "ready";
/// - Prepare trusts the commit's own record (its library, finished or not) over the stamp files;
/// - an index handed to the app (external) is opened read-only and never built into.
/// Run: --fts-shared-selftest
/// </summary>
internal static class FtsSharedFolderCheck
{
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    private static readonly List<string> Log = new();

    private static void Logger(FtsIndexLogLevel level, string message, Exception? ex)
    {
        lock (Log) Log.Add(message + (ex == null ? "" : " | " + ex.Message));
    }

    public static int Run()
    {
        _failures = 0;
        string dir = Path.Combine(Path.GetTempPath(), "fts-shared-selftest-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(dir, "a"));
        Directory.CreateDirectory(Path.Combine(dir, "b"));
        try
        {
            string db = IndexBookOrderCheck.CreateDb(Path.Combine(dir, "a"));
            string other = IndexBookOrderCheck.CreateDb(Path.Combine(dir, "b"));
            using (var c = new SqliteConnection("Data Source=" + other + ";Pooling=False"))
            {
                c.Open();
                using var cmd = c.CreateCommand();
                cmd.CommandText = "UPDATE line SET content = 'common zeta' WHERE id = 31";
                cmd.ExecuteNonQuery();
            }
            string index = Path.Combine(dir, "index");

            var coordinator = new SeforimDbFtsIndexCoordinator(db, index, indexIsExternal: false, log: Logger);
            Check(WaitReady(coordinator), "first build");
            Check(Hits(coordinator, "common") == 6, "searches the built index");

            BusyLock(coordinator, db, index, dir);
            ResetWhileOpenElsewhere(coordinator, index, dir);
            ForeignLibrary(coordinator, db, other, index, dir);
            UnfinishedElsewhere(coordinator, db, index, dir);
            coordinator.Shutdown();

            CommitRecordWins(db, other, dir);
            UnfinishedCommitNotReady(db, dir);
            External(db, index);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(dir, true); } catch { /* temp */ }
        }
        Console.WriteLine(_failures == 0 ? "fts shared-folder selftest: PASS" : $"fts shared-folder selftest: {_failures} FAILURES");
        return _failures;
    }

    /// <summary>The other process holds the folder's update lock.</summary>
    private static void BusyLock(SeforimDbFtsIndexCoordinator coordinator, string db, string index, string dir)
    {
        string ready = Path.Combine(dir, "hold.ready");
        using var child = StartChild("hold", index, ready);
        try
        {
            WaitFile(child, ready);
            var owner = UpdateLock.Owner(index);
            Check(owner != null && owner.Pid == child.Id && !owner.Here && owner.Host == "selftest child", "the update lock names the other process");
            Check(SeforimDbFtsEngine.IsBuildInProgress(index), "an update in another process reads as a build in progress");

            // The build waits: busy (after Core's short retries), nothing changed.
            using (var engine = new SeforimDbFtsEngine(index, db))
            {
                var sw = Stopwatch.StartNew();
                try
                {
                    new SeforimDbFtsIndexer(index, db).Build(engine);
                    Check(false, "a build must be busy while the other process holds the lock");
                }
                catch (SeforimDbFtsIndexLockedException) { Check(sw.Elapsed < TimeSpan.FromSeconds(30), $"the build reports busy ({sw.ElapsedMilliseconds} ms)"); }
            }
            Check(Hits(coordinator, "common") == 6, "searches go on while the other process updates");

            // A reset waits for the other process, then completes.
            coordinator.ResetIndex("selftest reset while busy");
            Check(!coordinator.Status().IsReady && coordinator.Search("common", 0, 5, false, 5).Ready == false,
                  "right after a reset the index is not ready (no empty results)");
            Thread.Sleep(4000);
            var status = coordinator.Status();
            Check(!status.IsReady && status.IsIndexing, "the reset waits while the other process holds the lock");
            lock (Log) Check(Log.Any(l => l.Contains("another program is updating the index")), "the reset says it waits for another program");
        }
        finally
        {
            if (!child.HasExited) child.Kill();
            child.WaitForExit();
        }
        Check(WaitReady(coordinator, 120), "the reset completes once the other process is gone");
        Check(Hits(coordinator, "common") == 6, "searches the rebuilt index");
        Check(UpdateLock.Owner(index) == null, "the lock is free after the rebuild");
    }

    /// <summary>A reset while the other process has the index open: replaced in place.</summary>
    private static void ResetWhileOpenElsewhere(SeforimDbFtsIndexCoordinator coordinator, string index, string dir)
    {
        string ready = Path.Combine(dir, "open.ready"), go = Path.Combine(dir, "open.go"), result = Path.Combine(dir, "open.result");
        using var child = StartChild("open", index, ready, go, result);
        try
        {
            WaitFile(child, ready);
            Check(File.ReadAllText(ready).Trim() == "6", "the other process searches the index");
            coordinator.ResetIndex("selftest reset while open elsewhere");
            Check(WaitReady(coordinator, 120), "the reset completes while the other process has the index open");
            Check(Hits(coordinator, "common") == 6, "searches the index replaced in place");
            lock (Log) Check(!Log.Any(l => l.Contains("could not empty")), "nothing failed to delete");
            File.WriteAllText(go, "1");
            WaitFile(child, result);
            Check(File.ReadAllText(result).Trim() == "reloaded 6", "the other process reloads the new commit (" + File.ReadAllText(result).Trim() + ")");
        }
        finally
        {
            if (!child.HasExited) child.Kill();
            child.WaitForExit();
        }
    }

    /// <summary>The other process builds the index from another library: the next searches notice
    /// the commit, the index is reset and rebuilt from this app's library.</summary>
    private static void ForeignLibrary(SeforimDbFtsIndexCoordinator coordinator, string db, string other, string index, string dir)
    {
        string ready = Path.Combine(dir, "build.ready");
        using (var child = StartChild("build", index, ready, other))
        {
            WaitFile(child, ready);
            Check(child.WaitForExit(60_000) && child.ExitCode == 0, "the other process built the index from its library");
        }
        string ours = new SeforimDbFtsIndexer(index, db).CurrentStamp();
        var committed = FtsLib.Index.FtsSeforimIndex.ReadCommittedRecord(index);
        Check(committed != null && committed.Complete && committed.Source != null && committed.Source != ours,
              "the other process's commit records its own library");

        // Searches follow other processes' commits (at most every 2 s), then the check resets.
        bool noticed = false;
        for (var until = DateTime.UtcNow.AddSeconds(30); DateTime.UtcNow < until && !noticed; Thread.Sleep(250))
        {
            coordinator.Search("common", 0, 5, false, 5);
            lock (Log) noticed = Log.Any(l => l.Contains("committed an index of a different library"));
        }
        Check(noticed, "a search noticed another library's commit");
        bool rebuilt = false;
        for (var until = DateTime.UtcNow.AddSeconds(120); DateTime.UtcNow < until && !rebuilt; Thread.Sleep(250))
        {
            try { rebuilt = FtsLib.Index.FtsSeforimIndex.ReadCommittedRecord(index) is { Complete: true } again && again.Source == ours; }
            catch (Exception) { }   // being replaced right now
        }
        Check(rebuilt, "the index records this app's library again");
        Check(WaitReady(coordinator, 120), "rebuilt");
        Check(Hits(coordinator, "zeta") == 0 && Hits(coordinator, "six") == 1, "the index holds this app's library");
    }

    /// <summary>The other process empties the index (its reset) and stops before building: the next
    /// searches notice the unfinished index and this app builds it again.</summary>
    private static void UnfinishedElsewhere(SeforimDbFtsIndexCoordinator coordinator, string db, string index, string dir)
    {
        string ready = Path.Combine(dir, "reset.ready");
        using (var child = StartChild("reset", index, ready, db))
        {
            WaitFile(child, ready);
            Check(child.WaitForExit(60_000) && child.ExitCode == 0, "the other process emptied the index");
        }
        var emptied = FtsLib.Index.FtsSeforimIndex.ReadCommittedRecord(index);
        Check(emptied != null && !emptied.Complete && emptied.Lines == 0, "the index is empty and unfinished");
        bool rebuilt = false;
        for (var until = DateTime.UtcNow.AddSeconds(60); DateTime.UtcNow < until && !rebuilt; Thread.Sleep(250))
        {
            try
            {
                rebuilt = Hits(coordinator, "common") == 6
                          && FtsLib.Index.FtsSeforimIndex.ReadCommittedRecord(index) is { Complete: true };
            }
            catch (Exception) { }   // being replaced right now
        }
        Check(rebuilt, "this app built the index again");
        Check(WaitReady(coordinator), "ready again");
    }

    /// <summary>Prepare: stamp files that claim a finished build, a last commit that is not finished:
    /// not ready.</summary>
    private static void UnfinishedCommitNotReady(string db, string dir)
    {
        string index = Path.Combine(dir, "unfinished");
        using (var engine = new SeforimDbFtsEngine(index, db))
        {
            var indexer = new SeforimDbFtsIndexer(index, db);
            indexer.Prepare();
            Check(indexer.Build(engine), "built");
        }
        string stamp = File.ReadAllText(Path.Combine(index, "fts.ver"));
        new SeforimDbFtsIndexer(index, db).ResetIndexFolder();   // empty, unfinished commit
        File.WriteAllText(Path.Combine(index, "fts.ver"), stamp);
        File.WriteAllText(Path.Combine(index, "fts.src"), stamp);
        var plan = new SeforimDbFtsIndexer(index, db).Prepare();
        Check(!plan.IsReady, "stamps claiming a finished build over an unfinished commit: not ready (" + plan.BuildReason + ")");
    }

    /// <summary>Prepare: stamp files that match, a last commit of another library: not trusted.</summary>
    private static void CommitRecordWins(string db, string other, string dir)
    {
        string index = Path.Combine(dir, "commit-record");
        using (var engine = new SeforimDbFtsEngine(index, other))
        {
            var otherIndexer = new SeforimDbFtsIndexer(index, other);
            otherIndexer.Prepare();
            Check(otherIndexer.Build(engine), "built from the other library");
        }
        GC.Collect();
        GC.WaitForPendingFinalizers();
        var ours = new SeforimDbFtsIndexer(index, db);
        // stamp files claiming this app's library, as a half-finished write by another program could leave
        File.WriteAllText(Path.Combine(index, "fts.ver"), ours.CurrentStamp());
        File.Delete(Path.Combine(index, "fts.src"));
        var plan = ours.Prepare();
        Check(plan.WipedStaleState && !plan.IsReady && (plan.BuildReason ?? "").Contains("another library"),
              "the commit's record of another library wins over the stamp files (" + plan.BuildReason + ")");
    }

    /// <summary>An index handed to the app: read-only, never built into.</summary>
    private static void External(string db, string index)
    {
        using var engine = new SeforimDbFtsEngine(index, db, readOnly: true);
        try
        {
            new SeforimDbFtsIndexer(index, db).Build(engine);
            Check(false, "a read-only index refuses a build");
        }
        catch (InvalidOperationException) { Check(true, "a read-only index refuses a build"); }
        var external = new SeforimDbFtsIndexCoordinator(db, index, indexIsExternal: true, log: Logger);
        Check(WaitReady(external) && Hits(external, "common") == 6, "an external index searches read-only");
        external.Shutdown();
    }

    // ── the other process ──────────────────────────────────────────────

    /// <summary>--fts-shared-child hold|open|build|reset ...: the other process of <see cref="Run"/>.</summary>
    public static int Child(string[] args)
    {
        string mode = args[0], index = args[1], ready = args[2];
        switch (mode)
        {
            case "hold":
            {
                using var hold = UpdateLock.Take(index, "selftest child");
                WriteAtomically(ready, "1");
                while (true) Thread.Sleep(1000);
            }
            case "reset":
            {
                WriteAtomically(ready, "1");
                new SeforimDbFtsIndexer(index, args[3]).ResetIndexFolder();
                return 0;
            }
            case "open":
            {
                string go = args[3], result = args[4];
                using var reader = SeforimIndex.Open(index);
                WriteAtomically(ready, Count(reader).ToString());
                while (!File.Exists(go)) Thread.Sleep(50);
                bool reloaded = reader.ReloadIfChanged();
                WriteAtomically(result, (reloaded ? "reloaded " : "same ") + Count(reader));
                return 0;
            }
            case "build":
            {
                string db = args[3];
                WriteAtomically(ready, "1");
                using var engine = new SeforimDbFtsEngine(index, db);
                var indexer = new SeforimDbFtsIndexer(index, db);
                indexer.Prepare();
                return indexer.Build(engine) ? 0 : 1;
            }
            default:
                Console.Error.WriteLine("unknown mode " + mode);
                return 2;
        }
    }

    /// <summary>The whole file appears at once (the parent reads it as soon as it exists).</summary>
    private static void WriteAtomically(string path, string text)
    {
        File.WriteAllText(path + ".tmp", text);
        File.Move(path + ".tmp", path);
    }

    private static int Count(SeforimIndex index)
    {
        using var s = index.Search(new SearchOptions(FtsLib.Index.FtsQuerySyntax.Terms("common")));
        return s.AllHits().Count();
    }

    private static Process StartChild(params string[] args)
    {
        // this program again: the apphost, or dotnet with this assembly
        string self = Process.GetCurrentProcess().MainModule!.FileName!;
        static string Quote(string s) => "\"" + s + "\"";
        string arguments = "--fts-shared-child " + string.Join(" ", args.Select(Quote));
        if (Path.GetFileNameWithoutExtension(self).Equals("dotnet", StringComparison.OrdinalIgnoreCase))
            arguments = Quote(typeof(FtsSharedFolderCheck).Assembly.Location) + " " + arguments;
        return Process.Start(new ProcessStartInfo(self, arguments) { UseShellExecute = false })!;
    }

    private static void WaitFile(Process child, string path)
    {
        var waited = Stopwatch.StartNew();
        while (!File.Exists(path))
        {
            if (child.HasExited) throw new InvalidOperationException($"the other process ended early (exit {child.ExitCode})");
            if (waited.Elapsed > TimeSpan.FromSeconds(60)) throw new TimeoutException("the other process never got ready");
            Thread.Sleep(20);
        }
    }

    private static int Hits(SeforimDbFtsIndexCoordinator c, string query) =>
        c.Search(query, 0, 5, false, 5).Results.Count;

    private static bool WaitReady(SeforimDbFtsIndexCoordinator c, int seconds = 60)
    {
        var until = DateTime.UtcNow.AddSeconds(seconds);
        while (DateTime.UtcNow < until)
        {
            var s = c.Status();
            if (s.IsReady && !s.IsIndexing) return true;
            if (s.Failed) return false;
            Thread.Sleep(100);
        }
        return false;
    }
}
