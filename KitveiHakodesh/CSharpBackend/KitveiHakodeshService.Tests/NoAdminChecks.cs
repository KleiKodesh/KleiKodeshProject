using System.Net;
using System.Runtime.InteropServices;
using global::KitveiHakodesh.Core.LocalFiles;
using KitveiHakodeshService.Hosting;
using KitveiHakodeshService.Ipc;
using MessagePack;
using Microsoft.Extensions.Logging.Abstractions;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Selftests for the "never ask for admin" changes (run in GitHub Actions, no-admin-check.yml):
///
///   --crawler-background-selftest --drive R
///       R: must be a non-NTFS volume (the workflow attaches a FAT32 VHD), so the MFT crawl
///       fails and EnumeratePathsWithFallback takes the directory walk. Checks the walk runs in
///       THREAD_MODE_BACKGROUND, the mode ends afterwards (also after cancellation and an
///       exception), a thread already in background mode stays in it, and the paths equal a
///       plain walk and the files written.
///
///   --installed-copy-selftest --expect-installed true|false
///       WindowsServiceMode.IsInstallFolder cases; IsInstalledCopy for THIS exe's folder; the
///       Dispatcher's checkForUpdateNow / installUpdate gates and the UpdaterService gate, with a
///       fake network that records every request.
/// </summary>
internal static class NoAdminChecks
{
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    // ── Thread background mode ────────────────────────────────────────────────

    private const int THREAD_MODE_BACKGROUND_BEGIN = 0x00010000;
    private const int THREAD_MODE_BACKGROUND_END = 0x00020000;
    private const int ERROR_PROCESS_MODE_ALREADY_BACKGROUND = 402;
    private const int ERROR_THREAD_MODE_ALREADY_BACKGROUND = 400;

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetThreadPriority(IntPtr hThread, int nPriority);

    [DllImport("kernel32.dll")]
    private static extern int GetThreadPriority(IntPtr hThread);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentThread();

    /// <summary>Is the calling thread in background mode? BEGIN fails with 402 exactly then
    /// (SetThreadPriority docs); when it succeeds we were not, and END undoes it at once.</summary>
    private static bool InBackgroundMode()
    {
        if (SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN))
        {
            SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_END);
            return false;
        }
        int error = Marshal.GetLastWin32Error();
        // 400 ERROR_THREAD_MODE_ALREADY_BACKGROUND is what a thread in the mode gets (402 is the process-mode code)
        if (error != ERROR_THREAD_MODE_ALREADY_BACKGROUND && error != ERROR_PROCESS_MODE_ALREADY_BACKGROUND)
            throw new InvalidOperationException($"background probe: unexpected error {error}");
        return true;
    }

    // ── Resumable folder walk + drive walk gate ───────────────────────────────

    /// <summary>
    /// --resumable-walk-selftest --root DIR: builds a small tree under DIR (an empty scratch folder), walks it into a fresh
    /// index beside it, then checks: a full pass indexes every file; a deleted file and a deleted folder leave the index and a
    /// new file enters it on the next pass; a pass cancelled after a checkpoint resumes there (walks only the rest) and ends
    /// with the same documents; the walk runs in background mode and leaves it; the drive gate lets a folder listing in at a
    /// long walk's checkpoint.
    /// </summary>
    public static int RunResumableWalk(string scratch)
    {
        _failures = 0;
        string root = Path.Combine(Path.GetFullPath(scratch), "tree");
        string indexDir = Path.Combine(Path.GetFullPath(scratch), "index");
        if (Directory.Exists(root)) Directory.Delete(root, true);
        if (Directory.Exists(indexDir)) Directory.Delete(indexDir, true);
        int total = 0;
        for (int d = 0; d < 6; d++)
            for (int s = 0; s < 3; s++)
            {
                string dir = Path.Combine(root, "dir" + d, "sub" + s);
                Directory.CreateDirectory(dir);
                for (int f = 0; f < 5; f++) { File.WriteAllText(Path.Combine(dir, $"walkfile{d}{s}{f}.pdf"), "x"); total++; }
            }
        File.WriteAllText(Path.Combine(root, "rootfile.pdf"), "x"); total++;
        File.WriteAllText(Path.Combine(root, "ignored.xyz"), "x");
        char drive = char.ToUpperInvariant(root[0]);
        string lowerRoot = root.ToLowerInvariant().TrimEnd('\\');

        using (var index = new LocalFileIndex(indexDir))
        {
            bool backgroundSeen = false;
            long written = index.WalkDriveResumable(drive, true, null, _ => backgroundSeen |= InBackgroundMode(), CancellationToken.None, lowerRoot);
            Check(written == total, $"full pass wrote every file ({written} of {total})");
            Check(index.Count() == total, $"index holds every file ({index.Count()})");
            Check(backgroundSeen, "walk ran in background mode");
            Check(!InBackgroundMode(), "background mode left after the walk");
            var state = LocalFileIndex.LoadWalkState(indexDir, drive);
            Check(state.ResumeAfter is null && state.LastCompletedUtcTicks > 0, "completed pass recorded on disk");
            Check(index.WalkNeedOf(drive, false) == LocalFileIndex.DriveWalkNeed.None, "no new pass due right after one completed");

            File.Delete(Path.Combine(root, "dir0", "sub0", "walkfile000.pdf"));
            Directory.Delete(Path.Combine(root, "dir1"), true);
            File.WriteAllText(Path.Combine(root, "dir2", "newfile.pdf"), "x");
            int expected = total - 1 - 15 + 1;
            index.WalkDriveResumable(drive, true, null, null, CancellationToken.None, lowerRoot);
            Check(index.Count() == expected, $"after delete/add the index holds {expected} ({index.Count()})");
            Check(index.Search("walkfile000").Count == 0, "deleted file left the index");
            Check(index.Search("walkfile100").Count == 0, "files of a deleted folder left the index");
            Check(index.Search("newfile").Count == 1, "new file entered the index");

            // resume: checkpoint every 5 files, cancel once 30 are written
            int saved = LocalFileIndex.WalkCommitEveryFiles;
            LocalFileIndex.WalkCommitEveryFiles = 5;
            try
            {
                using var cts = new CancellationTokenSource();
                try
                {
                    index.WalkDriveResumable(drive, true, null, n => { if (n >= 30) cts.Cancel(); }, cts.Token, lowerRoot);
                    Check(false, "cancelled walk threw");
                }
                catch (OperationCanceledException) { }
                state = LocalFileIndex.LoadWalkState(indexDir, drive);
                Check(!string.IsNullOrEmpty(state.ResumeAfter), $"checkpoint saved: {state.ResumeAfter}");
                Check(index.WalkNeedOf(drive, false) == LocalFileIndex.DriveWalkNeed.Resume, "next time resumes");
                long rest = index.WalkDriveResumable(drive, false, null, null, CancellationToken.None, lowerRoot);
                Check(rest > 0 && rest < expected, $"resume walked only the rest ({rest} of {expected})");
                Check(index.Count() == expected, $"after resume the index holds {expected} ({index.Count()})");
            }
            finally { LocalFileIndex.WalkCommitEveryFiles = saved; }
        }

        // gate, fair both ways: a waiting listing gets in at the long walk's checkpoint; one arriving meanwhile waits for the
        // NEXT checkpoint (the long walk goes on first), so neither side starves
        using (var hold = LocalDriveWalkGate.EnterLong('Q', CancellationToken.None))
        {
            var order = new List<string>();
            var aIn = new ManualResetEventSlim();
            var t1 = new Thread(() => { using (LocalDriveWalkGate.EnterShort('Q', CancellationToken.None)) { lock (order) order.Add("A"); aIn.Set(); Thread.Sleep(400); } });
            t1.Start();
            Thread.Sleep(300);
            lock (order) Check(order.Count == 0, "listing A waits while the long walk holds the drive");
            var t2 = new Thread(() =>
            {
                aIn.Wait();
                using (LocalDriveWalkGate.EnterShort('Q', CancellationToken.None)) lock (order) order.Add("B");
            });
            t2.Start();
            hold.YieldIfWanted(CancellationToken.None);   // A goes in; B arrives while A holds
            lock (order) order.Add("long");
            Thread.Sleep(300);
            lock (order) Check(string.Join(",", order) == "A,long", $"B (came after the checkpoint) waits for the long walk: {string.Join(",", order)}");
            hold.YieldIfWanted(CancellationToken.None);   // next checkpoint: B goes in
            t1.Join(); t2.Join();
            lock (order) Check(string.Join(",", order) == "A,long,B", $"B got in at the next checkpoint: {string.Join(",", order)}");
        }

        RunUserSpaceMovedInAndFailed(Path.GetFullPath(scratch));
        RunUserSpaceOldLayoutCheck(Path.GetFullPath(scratch));
        RunUserSpaceTextVersionCheck(Path.GetFullPath(scratch));
        RunPdfWordOrderCheck(Path.GetFullPath(scratch));
        RunUserSpaceChangedFileCheck(Path.GetFullPath(scratch));
        RunFingerprintCheck(Path.GetFullPath(scratch));
        RunFormatUpgradeCheck(Path.GetFullPath(scratch));

        Console.WriteLine(_failures == 0 ? "resumable walk selftest: all ok" : $"resumable walk selftest: {_failures} FAILED");
        return _failures;
    }

    /// <summary>
    /// --walk-measure --drive C --index DIR --wide DIR: numbers for the resumable walk (run as a standard user):
    /// a full pass over the drive into an empty index, a second full pass over the filled index (every folder's
    /// delete query now hits documents: the difference is their commit cost), peak memory, and a folder with
    /// 5000 subfolders (one file each) under DIR wide. Prints numbers; fails only on wrong counts.
    /// </summary>
    public static int RunWalkMeasure(char drive, string indexDir, string wideDir)
    {
        _failures = 0;
        var proc = System.Diagnostics.Process.GetCurrentProcess();
        Console.WriteLine($"[walk-measure] user {Environment.UserName}, drive {drive}:, index {indexDir}");
        if (Directory.Exists(indexDir)) Directory.Delete(indexDir, true);
        using (var index = new LocalFileIndex(indexDir))
        {
            int folders = 0;
            var sw = System.Diagnostics.Stopwatch.StartNew();
            long first = index.WalkDriveResumable(drive, true, s => { if (s.Contains("background", StringComparison.Ordinal)) Console.WriteLine("  " + s); }, _ => folders++, CancellationToken.None);
            double firstSec = sw.Elapsed.TotalSeconds;
            proc.Refresh();
            Console.WriteLine($"  pass 1 (empty index): {first:N0} files, {folders:N0} folders walked, {firstSec:F1} s, index count {index.Count():N0}, peak working set {proc.PeakWorkingSet64 / 1048576} MB, peak private {proc.PeakPagedMemorySize64 / 1048576} MB");
            // Memory: the walk holds one folder listing and the pending folder stack; the index writer flushes at each
            // checkpoint. Anything near the machine's RAM means something accumulates per folder.
            Check(proc.PeakPagedMemorySize64 < 2048L * 1048576, $"peak private memory under 2 GB ({proc.PeakPagedMemorySize64 / 1048576} MB)");
            Check(index.Count() == first, "index holds every file written");
            Check(index.WalkNeedOf(drive, false) == LocalFileIndex.DriveWalkNeed.None, "no walk due right after a completed pass (the service asks WalkNeedOf first)");
        }

        string wide = Path.Combine(Path.GetFullPath(wideDir), "wide");
        if (Directory.Exists(wide)) Directory.Delete(wide, true);
        for (int i = 0; i < 5000; i++)
        {
            string d = Path.Combine(wide, "folder" + i.ToString("D5"));
            Directory.CreateDirectory(d);
            File.WriteAllText(Path.Combine(d, "widefile.pdf"), "x");
        }
        string wideIndex = indexDir + "-wide";
        if (Directory.Exists(wideIndex)) Directory.Delete(wideIndex, true);
        using (var index = new LocalFileIndex(wideIndex))
        {
            char wd = char.ToUpperInvariant(wide[0]);
            var sw = System.Diagnostics.Stopwatch.StartNew();
            long n = index.WalkDriveResumable(wd, true, null, null, CancellationToken.None, wide.ToLowerInvariant().TrimEnd('\\'));
            double a = sw.Elapsed.TotalSeconds;
            sw.Restart();
            long n2 = index.WalkDriveResumable(wd, true, null, null, CancellationToken.None, wide.ToLowerInvariant().TrimEnd('\\'));
            Console.WriteLine($"  5000 subfolders: pass 1 {n:N0} files {a:F2} s, pass 2 {n2:N0} files {sw.Elapsed.TotalSeconds:F2} s, index count {index.Count():N0}");
            Check(n == 5000 && n2 == 5000 && index.Count() == 5000, "wide folder: every file once");
        }
        proc.Refresh();
        Console.WriteLine($"  final peak working set {proc.PeakWorkingSet64 / 1048576} MB");
        Console.WriteLine(_failures == 0 ? "[walk-measure] PASS" : $"[walk-measure] FAIL ({_failures})");
        return _failures;
    }

    /// <summary>
    /// --walk-tree-measure --root DIR --folders N: builds a scratch tree of N folders (3 levels; a file in every third folder) under DIR,
    /// walks it twice into a fresh index (pass 1 empty index, pass 2 over a full one) and prints time and process memory, next to a
    /// plain directory walk of the same tree. Memory must stay flat: the walk holds one folder listing and the stack.
    /// </summary>
    public static int RunWalkTreeMeasure(string scratch, int folderCount)
    {
        _failures = 0;
        string tree = Path.Combine(Path.GetFullPath(scratch), "tree");
        string indexDir = Path.Combine(Path.GetFullPath(scratch), "tree-index");
        if (!Directory.Exists(tree) || Directory.GetDirectories(tree).Length == 0)
        {
            int made = 0, files = 0;
            for (int a = 0; made < folderCount; a++)
                for (int b = 0; b < 50 && made < folderCount; b++)
                    for (int c = 0; c < 20 && made < folderCount; c++, made++)
                    {
                        string d = Path.Combine(tree, "a" + a, "b" + b, "c" + c);
                        Directory.CreateDirectory(d);
                        if (made % 3 == 0) { File.WriteAllText(Path.Combine(d, $"treefile{made}.pdf"), "x"); files++; }
                    }
            Console.WriteLine($"  tree: {made:N0} folders, {files:N0} files");
        }
        if (Directory.Exists(indexDir)) Directory.Delete(indexDir, true);
        var proc = System.Diagnostics.Process.GetCurrentProcess();
        var sw = System.Diagnostics.Stopwatch.StartNew();
        long plain = 0;
        foreach (var _ in Directory.EnumerateFileSystemEntries(tree, "*", SearchOption.AllDirectories)) plain++;
        Console.WriteLine($"  plain directory walk: {plain:N0} entries, {sw.Elapsed.TotalSeconds:F2} s");
        string lowerTree = tree.ToLowerInvariant().TrimEnd('\\');
        char drive = char.ToUpperInvariant(tree[0]);
        using (var index = new LocalFileIndex(indexDir))
        {
            for (int pass = 1; pass <= 2; pass++)
            {
                proc.Refresh();
                long before = proc.PrivateMemorySize64;
                long peak = before;
                using var sampler = new Timer(_ => { proc.Refresh(); peak = Math.Max(peak, proc.PrivateMemorySize64); }, null, 0, 50);
                sw.Restart();
                LocalFileIndex.WalkDiffReadTicks = 0;
                long n = index.WalkDriveResumable(drive, true, null, null, CancellationToken.None, lowerTree);
                double sec = sw.Elapsed.TotalSeconds;
                Console.WriteLine($"  (reading what the index holds: {LocalFileIndex.WalkDiffReadTicks / (double)System.Diagnostics.Stopwatch.Frequency:F2} s)");
                sampler.Dispose();
                proc.Refresh();
                peak = Math.Max(peak, proc.PrivateMemorySize64);
                Console.WriteLine($"  walk pass {pass}: {n:N0} files, {sec:F2} s, private before {before / 1048576} MB, peak {peak / 1048576} MB (+{(peak - before) / 1048576} MB), after {proc.PrivateMemorySize64 / 1048576} MB, count {index.Count():N0}");
                Check(peak - before < 300L * 1048576, $"pass {pass}: extra memory under 300 MB (+{(peak - before) / 1048576} MB)");
            }
        }
        Console.WriteLine(_failures == 0 ? "[walk-tree-measure] PASS" : $"[walk-tree-measure] FAIL ({_failures})");
        return _failures;
    }

    /// <summary>User-space folder index pass by file times (no USN journal here unless elevated): a file moved in with old times
    /// is indexed; a file that fails to index is not read again until it changes.</summary>
    private static void RunUserSpaceMovedInAndFailed(string scratch)
    {
        string folder = Path.Combine(scratch, "userspace");
        string outside = Path.Combine(scratch, "outside");
        string indexDir = Path.Combine(scratch, "userspace-index");
        foreach (string d in new[] { folder, outside, indexDir }) { if (Directory.Exists(d)) Directory.Delete(d, true); Directory.CreateDirectory(d); }
        // old times: a file written within the scan's 2 s slack of a marker counts as changed again, by design
        string first = Path.Combine(folder, "first.txt");
        File.WriteAllText(first, "alpha beta");
        File.SetCreationTimeUtc(first, new DateTime(2020, 1, 1, 0, 0, 0, DateTimeKind.Utc));
        File.SetLastWriteTimeUtc(first, new DateTime(2020, 1, 1, 0, 0, 0, DateTimeKind.Utc));

        global::KitveiHakodesh.Search.NativeAbi.UseMessagePack();
        using var engine = global::KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch.UserSpaceIndex.Create(Path.Combine(indexDir, "engine"));
        var meta = new global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexMeta { Folder = folder };
        var entry = new global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexEntry(folder, indexDir, engine, meta);
        bool Holds(string name) => engine.Documents().Any(doc => doc.Path.EndsWith(name, StringComparison.OrdinalIgnoreCase));
        int Pass()
        {
            global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexPass.Run(entry, Array.Empty<string>(), () => { }, _ => true, CancellationToken.None);
            entry.CloseWriter();   // the app's PDF thread closes it after the pass
            lock (entry.State) return entry.State.FilesToCheck;
        }

        Pass();
        Check(Holds("first.txt"), "user space: first pass indexed the folder");
        Check(meta.Marker is not null, "user space: change marker stored");

        // moved in with old times (a move keeps them): the scan by file times must still find it
        string moved = Path.Combine(outside, "movedin.txt");
        File.WriteAllText(moved, "gamma delta");
        var old = new DateTime(2020, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        File.SetCreationTimeUtc(moved, old);
        File.SetLastWriteTimeUtc(moved, old);
        File.Move(moved, Path.Combine(folder, "movedin.txt"));
        // a file that cannot be indexed (not a docx inside), old times too
        string bad = Path.Combine(folder, "broken.docx");
        File.WriteAllText(bad, "not a zip");
        File.SetCreationTimeUtc(bad, old);
        File.SetLastWriteTimeUtc(bad, old);
        Pass();
        Check(Holds("movedin.txt"), "user space: file moved in with old times is indexed");
        bool failedRecorded = meta.FailedFiles.ContainsKey(bad);
        Check(failedRecorded || Holds("broken.docx"), "user space: the broken file was handled (failed and recorded, or indexed)");
        if (failedRecorded)
        {
            int again = Pass();
            Check(again == 0, $"user space: failed file not read again while unchanged ({again} to check)");
            File.WriteAllText(bad, "still not a zip, longer");
            File.SetLastWriteTimeUtc(bad, old.AddDays(1));
            int changed = Pass();
            Check(changed == 1, $"user space: failed file read again once it changed ({changed} to check)");
        }
        else Console.WriteLine("  note the broken docx indexed without failing: FailedFiles retry not exercised");
    }

    /// <summary>A folder index written before the documents registry moved into the app's commit payload (engine 3ff5dd2:
    /// lines, no registry in the payload) is rebuilt on open with no user action: the new index is empty and the meta's change
    /// marker is cleared, so the next pass indexes every file again; a second open keeps it.</summary>
    private static void RunUserSpaceOldLayoutCheck(string scratch)
    {
        string directory = Path.Combine(scratch, "userspace-old-layout");
        if (Directory.Exists(directory)) Directory.Delete(directory, true);
        string engineDir = global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexPaths.EngineDirectory(directory);
        global::KitveiHakodesh.Search.NativeAbi.UseMessagePack();
        using (var old = global::KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch.UserSpaceIndex.Create(engineDir))
        using (var raw = old.Index.OpenWriter(32L << 20, 1))
        {
            long id = global::KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch.UserSpaceIndex.IdBase + 7;
            raw.Add(new global::KitveiHakodesh.Search.LineDocument { LineId = id, Position = id, BookId = id - 7, Text = "alpha beta" });
            raw.Commit();
        }
        var meta = new global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexMeta
        {
            Folder = Path.Combine(scratch, "userspace"),
            Marker = new global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderChangeMarker { UtcMs = 1 },
            LastPassUtcMs = 1,
        };
        using (var engine = global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexes.OpenOrRebuild(directory, meta))
            Check(engine.Documents().Count == 0 && engine.Index.GetInfo().NumLines == 0 && meta.Marker is null && meta.LastPassUtcMs == 0,
                "user space: an index of the older layout is rebuilt empty and its folder is listed again");
        meta.Marker = new global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderChangeMarker { UtcMs = 2 };
        using (var engine = global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexes.OpenOrRebuild(directory, meta))
            Check(meta.Marker is not null, "user space: the rebuilt index opens plainly (no second rebuild)");
    }

    /// <summary>FastDocView came to read a file type with other blocks (an OpenDocument index title is a block now): a folder index of the
    /// version before reads those files again and no others, its hits then open the right block and the title is found; a search's
    /// stored results are told the same files.</summary>
    private static void RunUserSpaceTextVersionCheck(string scratch)
    {
        string folder = Path.Combine(scratch, "userspace-text-version");
        string indexDir = Path.Combine(scratch, "userspace-text-version-index");
        foreach (string d in new[] { folder, indexDir }) { if (Directory.Exists(d)) Directory.Delete(d, true); Directory.CreateDirectory(d); }
        string document = Path.Combine(folder, "book.fodt"), other = Path.Combine(folder, "other.txt");
        File.WriteAllText(document, "<?xml version=\"1.0\" encoding=\"UTF-8\"?><office:document xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\""
            + " xmlns:text=\"urn:oasis:names:tc:opendocument:xmlns:text:1.0\" office:version=\"1.3\" office:mimetype=\"application/vnd.oasis.opendocument.text\">"
            + "<office:body><office:text><text:p>first words</text:p><text:table-of-content text:name=\"contents\"><text:table-of-content-source text:outline-level=\"1\"/>"
            + "<text:index-body><text:index-title text:name=\"title\"><text:p>titleword</text:p></text:index-title><text:p>entry</text:p></text:index-body></text:table-of-content>"
            + "<text:p>afterword</text:p></office:text></office:body></office:document>");
        File.WriteAllText(other, "plain words");
        var old = new DateTime(2020, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        foreach (string path in new[] { document, other }) { File.SetCreationTimeUtc(path, old); File.SetLastWriteTimeUtc(path, old); }

        global::KitveiHakodesh.Search.NativeAbi.UseMessagePack();
        using var engine = global::KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch.UserSpaceIndex.Create(Path.Combine(indexDir, "engine"));
        var meta = new global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexMeta { Folder = folder };
        var entry = new global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexEntry(folder, indexDir, engine, meta);
        (int Checked, int Indexed) Pass()
        {
            int before;
            lock (entry.State) before = entry.State.FilesIndexed;
            global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexPass.Run(entry, Array.Empty<string>(), () => { }, _ => true, CancellationToken.None);
            entry.CloseWriter();   // the app's PDF thread closes it after the pass
            lock (entry.State) return (entry.State.FilesToCheck, entry.State.FilesIndexed - before);
        }
        // the block the word's one hit opens at, and that block's text as the page reads it
        (int Block, string Text) Find(string word)
        {
            using var found = engine.Index.SearchStreaming(new global::KitveiHakodesh.Search.SearchOptions(FtsLib.Index.FtsQuerySyntax.Terms(word)));
            found.Pull(10);
            var hits = found.GetHits(0, 10);
            if (hits.Length != 1) return (-1, $"{hits.Length} hits");
            int block = global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexLocator.Decode(engine.LineSources(new[] { hits[0].LineId })[0]!.Locator).Block;
            using var opened = global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexFastDocViewText.OpenWithKeptIndex(document,
                global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexPaths.FastDocViewSidecarDirectory(indexDir, document), CancellationToken.None);
            return (block, global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexFastDocViewText.ReadBlock(opened, block));
        }

        Pass();
        // the document as the version before left it: no title, so every later block one number lower, and a stamp of size and time only
        string enginePath = global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexPaths.EngineForm(document);
        using (var writer = engine.OpenWriter(0, threads: 1, lowPriority: true))
        {
            writer.PutDocument(enginePath, $"{new FileInfo(document).Length}:{old.Ticks}", new[] { "first words", "entry", "afterword" }
                .Select((text, block) => new global::KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch.UserDocumentLine(text, block, 0)).ToList(), storeText: false);
            writer.Commit();
        }
        meta.Marker!.TextVersion = 0;
        var stored = new global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderChangeMarker { Cursors = meta.Marker.Cursors, UtcMs = meta.Marker.UtcMs };
        (int Block, string Text) before = Find("afterword"), title = Find("titleword");
        Check(before == (2, "entry") && title.Block == -1, $"user space: the index of the version before opens the wrong block ({before}) and has no title ({title.Text})");

        var changes = global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderChangeScan.Scan(new[] { folder }, Array.Empty<string>(), stored, Array.Empty<string>());
        Check(changes.Changed.Count == 1 && changes.Changed[0].EndsWith("book.fodt", StringComparison.OrdinalIgnoreCase)
            && global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderChangeScan.Scan(new[] { folder }, Array.Empty<string>(), changes.Marker, Array.Empty<string>()).Changed.Count == 0,
            $"user space: a search's stored results read the .fodt again, once, and nothing else ({string.Join(", ", changes.Changed)}; journal {changes.UsedJournal})");

        (int Checked, int Indexed) update = Pass();
        Check(update == (1, 1), $"user space: after the update only the .fodt is read again {update}");
        (int Block, string Text) after = Find("afterword");
        title = Find("titleword");
        Check(after == (3, "afterword") && title == (1, "titleword"), $"user space: hits open the right block after an index title, and the title is found ({after}, {title})");
        Check(Pass() == (0, 0), "user space: the next pass has nothing to read");
    }

    /// <summary>A PDF line whose Hebrew words are shown from right to left, the letters inside each word from left to right (OCR text
    /// layers): read in order, so a phrase is found (Pdfium/README.md). A folder index that read its PDFs before that reads them again
    /// once; until then what it holds of an unchanged PDF stays, a changed one's goes. Catches: words in reverse order, PDFs never read
    /// again or at every pass, all PDFs gone from the search while they are read again.</summary>
    private static void RunPdfWordOrderCheck(string scratch)
    {
        string folder = Path.Combine(scratch, "pdf-word-order"), indexDir = Path.Combine(scratch, "pdf-word-order-index");
        foreach (string d in new[] { folder, indexDir }) { if (Directory.Exists(d)) Directory.Delete(d, true); Directory.CreateDirectory(d); }
        string pdf = Path.Combine(folder, "order.pdf"), other = Path.Combine(folder, "other.txt");
        // Courier (every letter 600 wide), its codes A.. read as the letters from alef on; the first word at the right
        string[] words = ["\u05D0\u05D7\u05D3", "\u05E9\u05E0\u05D9\u05DD", "\u05E9\u05DC\u05D5\u05E9", "\u05D0\u05E8\u05D1\u05E2"];
        static string Shown(string word) => new(word.Reverse().Select(c => (char)('A' + c - '\u05D0')).ToArray());
        var line = new System.Text.StringBuilder();
        for (int i = 0; i < words.Length; i++)
            line.Append(i == 0 ? "" : $" {(words[i - 1].Length + 1 + words[i].Length + 1) * 600} ").Append($"({Shown(words[i])} )");
        // a mostly English line, whose words PDFium leaves as they are shown: its two Hebrew words, right to left too, stay in order
        string mixed = $"(the book was ) -{(words[1].Length + 1) * 600} ({Shown(words[0])} ) {(words[0].Length + 1 + words[1].Length + 1) * 600} ({Shown(words[1])} )";
        string content = $"BT /F 12 Tf 400 700 Td [{line}] TJ -300 -100 Td [{mixed}] TJ ET";
        const string map = "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange "
            + "3 beginbfrange <20> <20> <0020> <41> <5B> <05D0> <61> <7A> <0061> endbfrange endcmap end end";
        string[] objects = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
            "<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>",
            $"<</Length {content.Length}>>stream\n{content}\nendstream", "<</Type/Font/Subtype/Type1/BaseFont/Courier/ToUnicode 6 0 R>>",
            $"<</Length {map.Length}>>stream\n{map}\nendstream"];
        var file = new System.Text.StringBuilder("%PDF-1.4\n");
        var offsets = new List<int>();
        for (int i = 0; i < objects.Length; i++) { offsets.Add(file.Length); file.Append($"{i + 1} 0 obj\n{objects[i]}\nendobj\n"); }
        int xref = file.Length;
        file.Append($"xref\n0 {objects.Length + 1}\n0000000000 65535 f \n").Append(string.Concat(offsets.Select(o => $"{o:D10} 00000 n \n")))
            .Append($"trailer<</Size {objects.Length + 1}/Root 1 0 R>>\nstartxref\n{xref}\n%%EOF");
        File.WriteAllText(pdf, file.ToString(), System.Text.Encoding.Latin1);
        File.WriteAllText(other, "plain words");
        var old = new DateTime(2020, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        foreach (string path in new[] { pdf, other }) { File.SetCreationTimeUtc(path, old); File.SetLastWriteTimeUtc(path, old); }

        string shown = Path.Combine(indexDir, "order.pdf");   // a copy: a PDF read here stays open a while, and the one below is locked
        File.Copy(pdf, shown);
        string[] text = (global::KitveiHakodesh.Core.PdfText.PdfiumTextExtractor.ExtractPages(shown, [1])[0] ?? "").Split("\r\n", StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        static string Codes(string s) => string.Join(" ", s.Select(c => ((int)c).ToString("X4")));
        Check(text.Length == 2 && text[0] == string.Join(" ", words), $"pdf: Hebrew words shown from right to left keep their order ({text.Length} lines: {Codes(text.FirstOrDefault() ?? "")})");
        Check(text.Length == 2 && text[1] == $"the book was {words[0]} {words[1]}", $"pdf: so do two of them in a mostly English line ({Codes(text.LastOrDefault() ?? "")})");
        int Count(string query) => global::KitveiHakodesh.Core.PdfText.PdfDocumentSearch.Search(shown, query, false, 0, 1, false, 0, false).HitCounts.Sum();
        Check(Count($"{words[1]} {words[2]}") == 1 && Count($"{words[2]} {words[1]}") == 0, "pdf: a phrase is found as it reads, not reversed");

        global::KitveiHakodesh.Search.NativeAbi.UseMessagePack();
        using var engine = global::KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch.UserSpaceIndex.Create(Path.Combine(indexDir, "engine"));
        var meta = new global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexMeta { Folder = folder };
        var entry = new global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexEntry(folder, indexDir, engine, meta);
        int Pass()
        {
            global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexPass.Run(entry, Array.Empty<string>(), () => { }, _ => true, CancellationToken.None);
            entry.CloseWriter();   // the app's PDF thread closes it after the pass
            lock (entry.State) return entry.State.FilesToCheck;
        }
        string enginePath = global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexPaths.EngineForm(pdf);
        void Put(string stamp)   // the PDF's text, as the app's PDF thread puts it
        {
            using var writer = engine.OpenWriter(0, threads: 1, lowPriority: true);
            writer.PutDocument(enginePath, stamp, new[] { new global::KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch.UserDocumentLine("words", 0, 0) }.ToList(), storeText: false);
            writer.Commit();
            meta.PdfsWaitingForText.Clear();
        }
        bool IsHeld() => engine.Documents().Any(d => d.Path == enginePath);
        bool IsChanged() => new global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexSearch.OpenDocuments(new[] { entry }).IsFileChanged(pdf);

        // the app's PDF thread, over what waits
        void ReadWaiting()
        {
            using var thread = new global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexPdfText(() => { });
            thread.QueueWaiting(entry);
            var clock = System.Diagnostics.Stopwatch.StartNew();
            while (thread.IsBusy && clock.Elapsed < TimeSpan.FromSeconds(30)) Thread.Sleep(20);
        }
        int Documents() { lock (entry.State) return entry.State.Documents; }
        long Lines() => engine.Documents().Single(d => d.Path == enginePath).Lines;
        string olderStamp = $"{new FileInfo(pdf).Length}:{old.Ticks}";   // as the version before left it

        Pass();
        Put(olderStamp);
        meta.Marker!.PdfTextVersion = 0;
        int read = Pass();
        Check(read == 1 && meta.PdfsWaitingForText.Count == 1, $"user space: after the update only the PDF is read again ({read} files)");
        Check(IsHeld() && !IsChanged() && Documents() == 2, $"user space: until then what the index holds of it is found, counted ({Documents()}) and not marked as changed");
        read = Pass();
        Check(read == 0, $"user space: a pass meanwhile does not look at the waiting PDF again ({read} files)");
        using (new FileStream(pdf, FileMode.Open, FileAccess.Read, FileShare.None)) ReadWaiting();
        Check(IsHeld() && Lines() == 1 && Documents() == 2 && meta.PdfsWaitingForText.Count == 0, $"user space: a PDF locked just then keeps the text it has ({Documents()} documents)");
        read = Pass();
        Check(read == 0, $"user space: and is not tried again at every pass ({read} files)");
        meta.Marker!.PdfTextVersion = 0;
        Pass();
        ReadWaiting();
        Check(engine.Documents().Single(d => d.Path == enginePath).Stamp == global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexPass.StampOf(new FileInfo(pdf))
            && Documents() == 2 && meta.PdfsWaitingForText.Count == 0, $"user space: read again, its new text takes the old one's place ({Documents()} documents)");
        read = Pass();
        Check(read == 0 && meta.PdfsWaitingForText.Count == 0, $"user space: read once, the PDF is not read again ({read} files)");
        File.AppendAllText(pdf, "\n");
        Check(IsChanged(), "user space: a PDF that did change counts as changed");
        Pass();
        Check(!IsHeld() && meta.PdfsWaitingForText.Count == 1, "user space: and its old pages go at once");
    }

    /// <summary>A search's hit in a file changed since it was indexed is marked so and gets no text; a hit in another file keeps its
    /// snippet. The stamp of what the index holds stays over a pass that found nothing and differs once a file was indexed again.
    /// Catches: the row left empty with no word why, a snippet cut from the new text, every hit marked, a stamp that moves with every
    /// pass (each restored tab would search again) or never (kept results shown for good).</summary>
    private static void RunUserSpaceChangedFileCheck(string scratch)
    {
        string folder = Path.Combine(scratch, "userspace-changed"), indexDir = Path.Combine(scratch, "userspace-changed-index");
        foreach (string d in new[] { folder, indexDir }) { if (Directory.Exists(d)) Directory.Delete(d, true); Directory.CreateDirectory(d); }
        string changing = Path.Combine(folder, "changing.txt"), steady = Path.Combine(folder, "steady.txt");
        File.WriteAllText(changing, "needle in the first text");
        File.WriteAllText(steady, "needle in the steady text");
        var old = new DateTime(2020, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        foreach (string path in new[] { changing, steady }) { File.SetCreationTimeUtc(path, old); File.SetLastWriteTimeUtc(path, old); }

        global::KitveiHakodesh.Search.NativeAbi.UseMessagePack();
        using var engine = global::KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch.UserSpaceIndex.Create(Path.Combine(indexDir, "engine"));
        var meta = new global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexMeta { Folder = folder };
        var entry = new global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexEntry(folder, indexDir, engine, meta);
        void Pass()
        {
            global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexPass.Run(entry, Array.Empty<string>(), () => { }, _ => true, CancellationToken.None);
            entry.CloseWriter();   // the app's PDF thread closes it after the pass
        }
        var set = new global::KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch.UserSpaceIndexSet(new[] { engine });
        global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexSearch.Live Open() => global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexSearch.Live.Open(
            set, new[] { entry }, new[] { global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexPaths.EngineForm(folder) },
            new global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexSearchOptions { Query = "needle" }, CancellationToken.None);
        // each file's hit: its flags and the text its row shows
        Dictionary<string, (bool Changed, string Text)> Rows(global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexSearch.Live live)
        {
            live.Session.Pull(10);
            var hits = live.Session.GetHits(0, 10);
            var chunk = global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexSearch.Snippets(live,
                Enumerable.Range(0, hits.Length).Select(i => (long)i).ToArray(), hits.Select(h => h.LineId).ToArray())!;
            string text = System.Text.Encoding.UTF8.GetString(chunk.Text);
            return Enumerable.Range(0, hits.Length).ToDictionary(i => Path.GetFileName(live.PathOfBook[hits[i].BookId]), i =>
                ((chunk.Flags[i] & global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderTextSearchChunk.FlagFileChanged) != 0,
                 text[(i > 0 ? chunk.TextEnds[i - 1] : 0)..chunk.TextEnds[i]].TrimStart(global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderTextSearchChunk.LabelSeparator)));
        }

        Pass();
        using var before = Open();
        Pass();
        using (var same = Open())
            Check(before.IndexStamp.Length > 0 && same.IndexStamp == before.IndexStamp, "user space: a pass that found nothing leaves the index stamp as it was");

        File.WriteAllText(changing, "needle in another, longer text");
        var rows = Rows(before);
        Check(rows.Count == 2 && rows["changing.txt"] == (true, ""), $"user space: the hit of a file changed since its pass says so, with no text ({string.Join(", ", rows)})");
        Check(rows.Count == 2 && rows["steady.txt"].Changed == false && rows["steady.txt"].Text.Contains("steady"), "user space: the other file's hit keeps its snippet");

        Pass();
        rows = Rows(before);
        Check(rows.Count == 2 && rows["changing.txt"] == (true, ""), "user space: an open search's hit stays marked once the changed file was indexed again");
        using var after = Open();
        rows = Rows(after);
        Check(after.IndexStamp != before.IndexStamp, "user space: a file indexed again changes the index stamp");
        Check(rows.Count == 2 && rows["changing.txt"].Changed == false && rows["changing.txt"].Text.Contains("another"), "user space: a new search shows the changed file's new text");
    }

    /// <summary>DbFileFingerprint: FSCTL_READ_FILE_USN_DATA on a file handle (documented as needing no administrator rights).</summary>
    /// <summary>The shared file index written by an older format (8: no "parent" term) is started over once on open: the old
    /// documents, USN cursors and walk state go, the new stamp is written, search works, and a second open keeps it.</summary>
    private static void RunFormatUpgradeCheck(string scratch)
    {
        string dir = Path.Combine(scratch, "format-upgrade");
        if (Directory.Exists(dir)) Directory.Delete(dir, true);
        string engineDir = Path.Combine(dir, "engine");
        Directory.CreateDirectory(engineDir);
        // a format-8 index: the schema without the "parent" field, one document, stamped "local-files-format=8"
        string oldSchema = string.Join("\n", LocalFileIndex.EngineSchemaSpec.Split('\n').Where(l => !l.Contains("\"parent\"", StringComparison.Ordinal)));
        using (var old = global::KitveiHakodesh.Search.DocumentsIndex.Create(engineDir, oldSchema))
        using (var writer = old.OpenWriter(32L << 20, 1))
        {
            writer.Add(new[] { new[] { new KeyValuePair<string, object?>("path", @"c:\old\stalefmtfile.pdf"), new KeyValuePair<string, object?>("date", 1L) } });
            writer.Commit(LocalFileIndex.EnginePayloadPrefix + "8");
        }
        string cursor = LocalFileIndexUsnJournal.CursorPath(dir, 'C');
        string walkState = LocalFileIndex.WalkStatePath(dir, 'C');
        File.WriteAllText(cursor, "old");
        File.WriteAllText(walkState, "old");
        using (var index = new LocalFileIndex(dir))
        {
            Check(index.Count() == 0, $"format 8 -> 9: the old documents are gone ({index.Count()})");
            // emptied, not deleted: the names still say which letters are in the index (LocalFileIndex.RequireFullCrawl)
            Check(new FileInfo(cursor) is { Exists: true, Length: 0 } && new FileInfo(walkState) is { Exists: true, Length: 0 }, "format 8 -> 9: the old USN cursor and walk state are emptied (every drive is crawled afresh)");
            using (var reopened = global::KitveiHakodesh.Search.DocumentsIndex.Open(engineDir))
                Check(reopened.Info().Payload == LocalFileIndex.EnginePayload, $"format 8 -> 9: stamped {reopened.Info().Payload}");
            index.AddOrUpdate(@"C:\new\freshfmtfile.pdf");
            Check(index.Search("freshfmtfile", null, 10, out int found).Count == 1 && found == 1, "format 8 -> 9: search works on the new index");
        }
        using (var again = new LocalFileIndex(dir))
            Check(again.Count() == 1, "format 9: a second open keeps the index (no second rebuild)");
    }

    private static void RunFingerprintCheck(string scratch)
    {
        string file = Path.Combine(scratch, "fingerprint.db");
        File.WriteAllText(file, "one");
        string[] first = global::KitveiHakodesh.Core.Common.DbFileFingerprint.Compute(file).Split('|');
        bool ntfs = new DriveInfo(Path.GetPathRoot(file)!).DriveFormat.Equals("NTFS", StringComparison.OrdinalIgnoreCase);
        bool admin = new System.Security.Principal.WindowsPrincipal(System.Security.Principal.WindowsIdentity.GetCurrent())
            .IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator);
        Console.WriteLine($"  info fingerprint run elevated={admin} ntfs={ntfs}: usn={first[4]} fileId={first[5]}");
        if (ntfs)
        {
            // a fresh NTFS volume (or one whose journal was deleted) has no USN journal: every file's USN is 0 there, and the
            // fingerprint rests on size + times + file id (checked below: a write still changes it)
            bool? journal = VolumeHasUsnJournal(Path.GetPathRoot(Path.GetFullPath(file))!);
            Console.WriteLine($"  info fingerprint volume USN journal: {(journal is null ? "unknown" : journal.Value ? "active" : "none")}");
            Check(first[5] != "0", "fingerprint: file id read on NTFS");
            if (journal == false) Check(first[4] == "0", "fingerprint: no USN journal on the volume - the per-file USN is 0 (size + times + file id carry it)");
            else Check(first[4] != "0", "fingerprint: per-file USN read on NTFS with a journal");
        }
        File.AppendAllText(file, "two");
        Check(global::KitveiHakodesh.Core.Common.DbFileFingerprint.Compute(file) != string.Join("|", first), "fingerprint: a write changes it");
        // the same size, its write time put back: the change time (and the USN, with a journal) still moves it. NTFS only:
        // FAT/exFAT keep no change time, so there the fingerprint is size + write time and this rewrite is not visible
        // (a file-system limit; only hashing the content would catch it).
        if (!ntfs)
        {
            Console.WriteLine("  info fingerprint: same-size rewrite with restored write time not checked (no change time on this file system)");
            return;
        }
        string before = global::KitveiHakodesh.Core.Common.DbFileFingerprint.Compute(file);
        DateTime written = File.GetLastWriteTimeUtc(file);
        Thread.Sleep(20);
        File.WriteAllText(file, "onesix");   // the same 6 bytes long as "onetwo"
        File.SetLastWriteTimeUtc(file, written);
        Check(global::KitveiHakodesh.Core.Common.DbFileFingerprint.Compute(file) != before, "fingerprint: a same-size write with its write time restored still changes it");
    }

    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)]
    private static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

    [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool DeviceIoControl(Microsoft.Win32.SafeHandles.SafeFileHandle device, uint code, IntPtr inBuffer, int inSize,
        byte[] outBuffer, int outSize, out int returned, IntPtr overlapped);

    /// <summary>FSCTL_QUERY_USN_JOURNAL on the volume's root folder (no administrator needed): true = active, false = none
    /// (ERROR_JOURNAL_NOT_ACTIVE / deletion in progress), null = could not ask.</summary>
    private static bool? VolumeHasUsnJournal(string root)
    {
        using var handle = CreateFileW(root.TrimEnd('\\') + "\\", 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);   // FILE_FLAG_BACKUP_SEMANTICS
        if (handle.IsInvalid) return null;
        var data = new byte[80];
        if (DeviceIoControl(handle, 0x000900f4, IntPtr.Zero, 0, data, data.Length, out _, IntPtr.Zero)) return true;
        int error = System.Runtime.InteropServices.Marshal.GetLastWin32Error();
        return error is 1179 or 1178 ? false : null;
    }

    public static int RunCrawler(char drive)
    {
        _failures = 0;
        string root = drive + ":\\";
        var info = new DriveInfo(root);
        Console.WriteLine($"[crawler-background] {root} format {info.DriveFormat}");
        Check(!string.Equals(info.DriveFormat, "NTFS", StringComparison.OrdinalIgnoreCase), "test volume is not NTFS (MFT crawl must fail)");

        // 60 folders x 50 files, every 5th not indexed; plus a skipped system folder name.
        var expected = new HashSet<string>(StringComparer.Ordinal);
        for (int d = 0; d < 60; d++)
        {
            string dir = Path.Combine(root, "tree", "d" + d, "sub");
            Directory.CreateDirectory(dir);
            for (int f = 0; f < 50; f++)
            {
                string name = Path.Combine(dir, $"f{f}" + (f % 5 == 0 ? ".bin" : f % 2 == 0 ? ".pdf" : ".docx"));
                File.WriteAllBytes(name, []);
                if (LocalFileIndexMftCrawler.IsAllowedExtension(name)) expected.Add(name.ToLowerInvariant());
            }
        }
        Directory.CreateDirectory(Path.Combine(root, "tree", "Windows"));
        File.WriteAllBytes(Path.Combine(root, "tree", "Windows", "skipped.pdf"), []);
        Console.WriteLine($"  wrote {expected.Count} indexable files");

        int before = GetThreadPriority(GetCurrentThread());
        Check(!InBackgroundMode(), $"test thread starts in normal mode (priority {before})");

        // 1. A full walk: background inside, normal after, same paths as a plain walk.
        var statuses = new List<string>();
        int insideChecks = 0, insideBackground = 0, insidePriority = int.MinValue;
        List<string> paths = LocalFileIndexDirectoryCrawler.EnumeratePathsWithFallback(drive, statuses.Add, _ =>
        {
            insideChecks++;
            if (InBackgroundMode()) insideBackground++;
            insidePriority = GetThreadPriority(GetCurrentThread());
        });
        foreach (string s in statuses) Console.WriteLine("  status: " + s);
        Check(statuses.Any(s => s.Contains("falling back to directory walk", StringComparison.Ordinal)), "MFT crawl failed and the walk ran");
        Check(insideChecks >= 2 && insideBackground == insideChecks, $"background mode during the walk ({insideBackground}/{insideChecks} progress callbacks; GetThreadPriority inside = {insidePriority})");
        Check(!InBackgroundMode(), "normal mode after the walk");
        Check(GetThreadPriority(GetCurrentThread()) == before, $"priority restored ({GetThreadPriority(GetCurrentThread())} == {before})");
        var plain = LocalFileIndexDirectoryCrawler.EnumeratePaths(drive).ToList();
        Check(paths.Count == plain.Count && new HashSet<string>(paths).SetEquals(plain), $"paths equal a plain walk ({paths.Count} vs {plain.Count})");
        Check(new HashSet<string>(paths).SetEquals(expected), $"paths equal the files written ({paths.Count} vs {expected.Count}; skipped folder and .bin left out)");
        Check(!InBackgroundMode(), "plain EnumeratePaths does not enter background mode");

        // 2. Cancelled mid-walk.
        using (var cts = new CancellationTokenSource())
        {
            bool cancelled = false, wasBackground = false;
            try
            {
                LocalFileIndexDirectoryCrawler.EnumeratePathsWithFallback(drive, null, _ => { wasBackground = InBackgroundMode(); cts.Cancel(); }, cts.Token);
            }
            catch (OperationCanceledException) { cancelled = true; }
            Check(cancelled && wasBackground, "cancellation mid-walk throws OperationCanceledException (walk was in background mode)");
            Check(!InBackgroundMode(), "normal mode after cancellation");
        }

        // 3. An exception out of the walk (a throwing progress callback).
        bool threw = false;
        try
        {
            LocalFileIndexDirectoryCrawler.EnumeratePathsWithFallback(drive, null, _ => throw new InvalidOperationException("test failure"));
        }
        catch (InvalidOperationException) { threw = true; }
        Check(threw, "an exception propagates out of the walk");
        Check(!InBackgroundMode(), "normal mode after an exception");

        // 4. Already in background mode: walks in it and leaves it on (the caller's mode).
        Check(SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN), "outer caller enters background mode");
        statuses.Clear();
        int nestedInside = 0, nestedChecks = 0;
        List<string> nested = LocalFileIndexDirectoryCrawler.EnumeratePathsWithFallback(drive, statuses.Add, _ => { nestedChecks++; if (InBackgroundMode()) nestedInside++; });
        Check(statuses.Any(s => s.Contains("already in background mode", StringComparison.Ordinal)), "nested call reports error 402 (already background)");
        Check(nestedChecks > 0 && nestedInside == nestedChecks, "nested walk ran in background mode");
        Check(InBackgroundMode(), "outer background mode kept after the nested walk");
        Check(nested.Count == expected.Count, "nested walk found the same paths");
        SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_END);
        Check(!InBackgroundMode(), "outer caller left background mode");

        Console.WriteLine(_failures == 0 ? "[crawler-background] PASS" : $"[crawler-background] FAIL ({_failures})");
        return _failures;
    }

    // ── Installed copy ────────────────────────────────────────────────────────

    private sealed class FakeNetwork : HttpMessageHandler
    {
        public int Requests;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Interlocked.Increment(ref Requests);
            Console.WriteLine($"  fake network: {request.Method} {request.RequestUri}");
            throw new HttpRequestException("fake network: offline");
        }
    }

    public static int RunInstalledCopy(bool expectInstalled)
    {
        _failures = 0;
        Console.WriteLine($"[installed-copy] exe {Environment.ProcessPath}");

        string local = @"C:\Users\u\AppData\Local";
        string inst = local + @"\KleiKodesh\KitveiHakodeshService";
        (string? dir, string? lad, bool want, string what)[] cases =
        [
            (inst, local, true, "exact install folder"),
            (inst.ToUpperInvariant(), local, true, "upper case"),
            (inst.ToLowerInvariant(), local.ToUpperInvariant(), true, "mixed case on both sides"),
            (inst + @"\", local, true, "trailing backslash on the exe folder"),
            (inst + @"\\", local + @"\", true, "doubled trailing backslash / LocalAppData with a trailing one"),
            (inst.Replace('\\', '/'), local, true, "forward slashes"),
            (local + @"\KleiKodesh\X\..\KitveiHakodeshService", local, true, ".. segment"),
            (local + @"\KleiKodesh\.\KitveiHakodeshService", local, true, ". segment"),
            (inst + @"\bin", local, false, "subfolder of the install folder"),
            (local + @"\KleiKodesh", local, false, "the parent folder"),
            (inst + "2", local, false, "sibling with a longer name"),
            (local + @"\KleiKodesh\KitveiHakodeshServic", local, false, "sibling with a shorter name"),
            (@"C:\src\KitveiHakodeshService\bin\Debug\net10.0-windows", local, false, "dev build output"),
            (@"C:\Users\other\AppData\Local\KleiKodesh\KitveiHakodeshService", local, false, "another user's install folder"),
            (@"D:\Portable\KleiKodesh\KitveiHakodeshService", local, false, "unzipped copy with the same folder names"),
            (null, local, false, "no exe folder"),
            ("", local, false, "empty exe folder"),
            (inst, null, false, "no LocalAppData"),
            (inst, "", false, "empty LocalAppData"),
        ];
        foreach (var c in cases)
            Check(WindowsServiceMode.IsInstallFolder(c.dir, c.lad) == c.want, $"IsInstallFolder {c.what} -> {c.want}");

        bool installed = WindowsServiceMode.IsInstalledCopy;
        Console.WriteLine($"  IsWindowsService={WindowsServiceMode.IsWindowsService} IsInstalledCopy={installed} LocalAppData={Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)}");
        Check(installed == expectInstalled, $"IsInstalledCopy == {expectInstalled} for this exe");

        var network = new FakeNetwork();
        var updater = new KitveiHakodeshService.KitveiHakodesh.Updater(new HttpClient(network), NullLogger<KitveiHakodeshService.KitveiHakodesh.Updater>.Instance);
        var dispatcher = new Dispatcher(null!, null!, null!, null!, null!, null!, null!, null!, null!, null!, null!,
            null!, null!, null!, null!, updater, null!, null!, null!, NullLogger<Dispatcher>.Instance);

        Console.WriteLine($"  installed version stamp: {KitveiHakodeshService.KitveiHakodesh.Updater.InstalledVersion() ?? "(none)"}; updates turned off: {TurnedOff()}");
        var check = Call(dispatcher, "checkForUpdateNow");
        string checkError = check.Result?.GetValueOrDefault("CheckError") as string ?? "";
        Console.WriteLine($"  checkForUpdateNow: CheckError='{checkError}', network requests={network.Requests}");
        if (expectInstalled)
            Check(network.Requests > 0 && checkError.Contains("fake network", StringComparison.Ordinal), "checkForUpdateNow ran the update check (reached the network)");
        else
            Check(network.Requests == 0 && checkError == "updates are checked only by the installed copy", "checkForUpdateNow refused, no network");

        var install = Call(dispatcher, "installUpdate");
        string installError = install.Result?.GetValueOrDefault("Error") as string ?? "";
        bool installOk = install.Result?.GetValueOrDefault("Ok") is true;
        Console.WriteLine($"  installUpdate: Ok={installOk} Error='{installError}'");
        if (expectInstalled)
            Check(!installOk && installError == "no update is ready", "installUpdate passes the gate (no update ready on the runner)");
        else
            Check(!installOk && installError == "updates are installed only by the installed copy", "installUpdate refused for a non-installed copy");

        int before = network.Requests;
        var service = new KitveiHakodeshService.KitveiHakodesh.UpdaterService(updater, null!, NullLogger<KitveiHakodeshService.KitveiHakodesh.UpdaterService>.Instance);
        service.StartAsync(CancellationToken.None).GetAwaiter().GetResult();
        Thread.Sleep(1000);
        bool finished = service.ExecuteTask?.IsCompleted ?? true;
        service.StopAsync(CancellationToken.None).GetAwaiter().GetResult();
        Check(finished == !expectInstalled, expectInstalled ? "UpdaterService keeps running (waits its startup delay)" : "UpdaterService ends at once");
        Check(network.Requests == before, "UpdaterService made no request within 1 s");

        Console.WriteLine(_failures == 0 ? "[installed-copy] PASS" : $"[installed-copy] FAIL ({_failures})");
        return _failures;
    }

    private static bool TurnedOff() => global::KitveiHakodesh.Core.Settings.AppSettingsRegistry.GetTurnOffUpdates();

    private sealed record Reply(bool Ok, string? Error, Dictionary<string, object?>? Result);

    private static Reply Call(Dispatcher dispatcher, string op)
    {
        byte[] request = MessagePackSerializer.Serialize(new Dictionary<string, object> { ["Op"] = op });
        byte[] response = dispatcher.DispatchAsync(request, CancellationToken.None).GetAwaiter().GetResult();
        var envelope = MessagePackSerializer.Deserialize<Dictionary<string, object?>>(response);
        bool ok = envelope.TryGetValue("Ok", out object? okValue) && okValue is true;
        string? error = envelope.TryGetValue("Error", out object? e) ? e as string : null;
        byte[]? result = envelope.TryGetValue("Result", out object? r) ? r as byte[] : null;
        var decoded = result is { Length: > 0 } ? MessagePackSerializer.Deserialize<Dictionary<string, object?>>(result) : null;
        return new Reply(ok, error, decoded);
    }
}
