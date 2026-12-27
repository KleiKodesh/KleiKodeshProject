using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
using global::KitveiHakodesh.Core.Common;
using global::KitveiHakodesh.Core.LocalFiles;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// --file-index-journal-selftest: the file index follows the NTFS change journal (issue #461). Needs admin (the journal, the drives).
/// Crawls two small NTFS drives of its own (one VHD, attached for the test) into an index in the data folder, changes files in a scratch
/// folder at the first one's root, and after each round compares what the index finds there with a plain folder walk: first caught up by
/// a reopened index, then live. No round may fall back to a full crawl, which would hide a journal bug. The second drive has no journal,
/// so every build crawls it beside the first. Not the computer's own drives: every crawl and every caught-up change reads a drive's
/// whole file table, which took 3 to 51 seconds on the runner's system drive, five times or more in a run.
/// </summary>
internal static class FileIndexJournalCheck
{
    private static int _failures;
    private static readonly Stopwatch Clock = Stopwatch.StartNew();

    /// <summary>Files on the first drive beside the scratch folder's: more than one read of the file table holds (512 KB), and enough that
    /// a round's changes stay under the share of the index from which a full crawl is taken instead (a fifth).</summary>
    private const int OtherFiles = 3000;

    private static void Check(bool ok, string what)
    {
        Say((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    private static void Say(string line) => Console.WriteLine($"{Clock.Elapsed.TotalSeconds,6:0.0} s{line}");

    private static int Command(string program, string arguments, out string said)
    {
        using var process = Process.Start(new ProcessStartInfo(program, arguments) { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true })!;
        Task<string> reading = process.StandardOutput.ReadToEndAsync();
        if (!process.WaitForExit(60_000))
        {
            process.Kill(entireProcessTree: true);
            throw new InvalidOperationException($"{program} {arguments}: not done after a minute");
        }
        said = reading.Result;
        return process.ExitCode;
    }

    /// <summary>Runs <paramref name="action"/> on a thread of its own: true when it ended within <paramref name="limit"/>. One that did
    /// not is left behind on its background thread.</summary>
    private static bool EndsWithin(TimeSpan limit, Action action, out Thread thread, out TimeSpan took)
    {
        var watch = Stopwatch.StartNew();
        thread = new Thread(() => action()) { IsBackground = true };
        thread.Start();
        bool ended = thread.Join(limit);
        took = watch.Elapsed;
        return ended;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

    /// <summary>A file or folder held open as another program may: whatever is done to it meanwhile is allowed.</summary>
    private static SafeFileHandle Hold(string path)
    {
        SafeFileHandle handle = CreateFileW(path, 0x80000000, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
        return handle.IsInvalid ? throw new IOException($"{path}: cannot be opened: {Marshal.GetLastWin32Error()}") : handle;
    }

    private static void Records(char drive, LocalFileIndexUsnJournal.Cursor from, string what)
    {
        Say($"         the journal, {what}:");
        foreach (var record in LocalFileIndexUsnJournal.ReadChanges(drive, from, out _))
            Say($"           {record.Frn:X} in {record.ParentFrn:X} {record.Name} {record.Reason}{(record.IsDirectory ? " folder" : "")}{(record.JustCreated ? " new" : "")}{(record.LinkChanged ? " link" : "")}");
    }

    private static readonly TimeSpan StopsWithin = TimeSpan.FromSeconds(1);

    /// <summary>A reader that waits on a drive where nothing is written can be stopped, five times over (something else may write there
    /// once). Each part on its own, so that a failure says which one stands: the cancelling, or the waiting call.</summary>
    private static void StopsOnAQuietDrive(char drive, string wakeFile)
    {
        for (int round = 1; round <= 5; round++)
        {
            LocalFileIndexUsnJournal.Cursor cursor = LocalFileIndexUsnJournal.GetCurrentCursor(drive);
            using var cancel = new CancellationTokenSource();
            var waiting = new Thread(() => LocalFileIndexUsnJournal.WaitForChanges(drive, cursor, cancel.Token)) { IsBackground = true };
            waiting.Start();
            bool waits = !waiting.Join(300);
            bool cancelled = EndsWithin(StopsWithin, cancel.Cancel, out Thread cancelling, out TimeSpan took);
            bool stopped = waiting.Join(StopsWithin);
            Check(waits && cancelled && stopped, $"a reader on a quiet drive, round {round}: {(waits ? "waits" : "did not wait")}; cancelling {(cancelled ? $"took {took.TotalMilliseconds:0} ms" : "does not come back")}; the wait {(stopped ? "ended" : "goes on")}");
            if (cancelled && stopped) continue;
            var watch = Stopwatch.StartNew();
            File.WriteAllText(wakeFile, "x");
            bool freed = cancelling.Join(10_000) && waiting.Join(10_000);
            Say($"         a file written on the drive: {(freed ? $"both came back after {watch.ElapsedMilliseconds} ms" : "still stands")}");
            File.Delete(wakeFile);
            return;
        }
    }

    private static void Diskpart(string folder, params string[] lines)
    {
        string script = Path.Combine(folder, "diskpart.txt");
        File.WriteAllLines(script, lines);
        if (Command("diskpart.exe", $"/s \"{script}\"", out string said) != 0) throw new InvalidOperationException("diskpart failed: " + string.Join("; ", lines) + "\n" + said);
    }

    /// <summary>One VHD with two NTFS drives: <paramref name="journaled"/> with a change journal, <paramref name="other"/> without.</summary>
    private static void AttachDrives(string folder, string vhd, char journaled, char other)
    {
        Diskpart(folder, $"create vdisk file=\"{vhd}\" maximum=320 type=expandable", $"select vdisk file=\"{vhd}\"", "attach vdisk", "convert mbr",
            "create partition primary size=224", "format fs=ntfs quick label=KKUSN", $"assign letter={journaled}",
            "create partition primary", "format fs=ntfs quick label=KKOTHER", $"assign letter={other}");
        foreach (char letter in new[] { journaled, other })
            if (!SpinWait.SpinUntil(() => new DriveInfo(letter.ToString()).IsReady, TimeSpan.FromSeconds(30))) throw new InvalidOperationException($"{letter}: is not ready");
        for (int i = 0; i < OtherFiles; i++)
        {
            string at = $@"{journaled}:\other files\{i / 100}";
            if (i % 100 == 0) Directory.CreateDirectory(at);
            File.WriteAllText($@"{at}\{new string('n', 100)}{i}.txt", "");
        }
        // the journal after them: a round's records are its own
        if (Command("fsutil.exe", $"usn createjournal m=8388608 a=1048576 {journaled}:", out string said) != 0) throw new InvalidOperationException("no change journal: " + said);
        Command("fsutil.exe", $"usn deletejournal /d {other}:", out _);   // it may have none: then this fails, and that is right
    }

    public static int Run()
    {
        _failures = 0;
        char system = char.ToUpperInvariant(Environment.SystemDirectory[0]);
        Check(LocalFileIndexMftCrawler.GetNtfsDrives().Any(d => char.ToUpperInvariant(d.Name[0]) == system), $"the system drive {system}: is one of the drives the index crawls");
        string used = string.Concat(Environment.GetLogicalDrives().Select(name => char.ToUpperInvariant(name[0])));
        string free = string.Concat("ZYXWVUTSRQPONMLKJIHGFED".Except(used));
        char drive = free[0], otherDrive = free[1];
        string token = "kkusn" + Guid.NewGuid().ToString("N")[..12];
        string root = drive + @":\" + token;
        string rootFile = drive + @":\" + token + "-rootfile.docx";
        string indexDir = Path.Combine(AppFileLocator.DataRoot, "file-index-journal-selftest");
        if (Directory.Exists(indexDir)) Directory.Delete(indexDir, true);
        string otherDriveFile = otherDrive + @":\" + token + "-otherdrive.docx";
        string vhdFolder = Path.Combine(AppFileLocator.DataRoot, "file-index-journal-drives"), vhd = Path.Combine(vhdFolder, token + ".vhdx");
        string wakeFile = drive + @":\" + "wake.tmp";
        Directory.CreateDirectory(vhdFolder);

        string P(string relative) => Path.Combine(root, relative);
        void Write(string relative)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(P(relative))!);
            File.WriteAllText(P(relative), "x");
        }
        List<string> Expected()
        {
            var paths = LocalFileIndexDirectoryCrawler.EnumeratePathsUnder(root).ToList();
            foreach (string file in new[] { rootFile, otherDriveFile })
                if (File.Exists(file)) paths.Add(file.ToLowerInvariant());
            paths.Sort(StringComparer.Ordinal);
            return paths;
        }
        List<string> Indexed(LocalFileIndex index)
        {
            var paths = index.Search(token, null, 0, out _).Select(entry => entry.Path.ToLowerInvariant()).ToList();
            paths.Sort(StringComparer.Ordinal);
            return paths;
        }
        void Compare(LocalFileIndex index, string what)
        {
            var expected = Expected();
            var indexed = Indexed(index);
            Check(expected.SequenceEqual(indexed), $"{what}: the index holds the {expected.Count} files that are there ({indexed.Count})");
            foreach (string path in expected.Except(indexed)) Say("         missing: " + path);
            foreach (string path in indexed.Except(expected)) Say("         not there any more: " + path);
        }

        static void Junction(string link, string target)
        {
            if (Command("cmd.exe", $"/c mklink /J \"{link}\" \"{target}\"", out _) != 0) throw new InvalidOperationException("mklink /J failed: " + link);
        }

        // Every kind of change, in names of the round's own.
        void Prepare(string r)
        {
            Write($@"{r}\shaad''a.docx");
            Write($@"{r}\samename\one.docx");
            Write($@"{r}\other\samename\two.docx");
            Write($@"{r}\del\twin.pdf");
            Write($@"{r}\keep\twin.pdf");
            Write($@"{r}\folder\deep\inside.pdf");
            Write($@"{r}\folder\top.txt");
            Write($@"{r}\gone\a\b.pdf");
            Write($@"{r}\moved\m.pdf");
            Write($@"{r}\saved.docx");
            Write($@"{r}\chain\x\c.pdf");
            Write($@"{r}\Temp\hidden.pdf");
            Write($@"{r}\tohide\h.pdf");
            Write($@"{r}\from\carried.pdf");
            Write($@"{r}\case.pdf");
            Write($@"{r}\held.pdf");
            Write($@"{r}\linktarget\t.pdf");
            Junction(P($@"{r}\link"), P($@"{r}\linktarget"));
        }
        void Change(string r)
        {
            // the issue: a rename, and a new file beside it
            File.Move(P($@"{r}\shaad''a.docx"), P($@"{r}\shaad''a (a').docx"));
            Write($@"{r}\shaad''a (b').docx");
            Write($@"{r}\newfolder\new.docx");
            // one of two files / folders of the same name goes, the other stays
            File.Delete(P($@"{r}\del\twin.pdf"));
            Directory.Delete(P($@"{r}\samename"), true);
            // folders renamed, moved, deleted
            Directory.Move(P($@"{r}\folder"), P($@"{r}\folder renamed"));
            Directory.CreateDirectory(P($@"{r}\target"));
            Directory.Move(P($@"{r}\moved"), P($@"{r}\target\moved"));
            Directory.Delete(P($@"{r}\gone"), true);
            // a file renamed inside a folder that is then renamed, twice
            File.Move(P($@"{r}\chain\x\c.pdf"), P($@"{r}\chain\x\d.pdf"));
            Directory.Move(P($@"{r}\chain"), P($@"{r}\chain2"));
            Directory.Move(P($@"{r}\chain2\x"), P($@"{r}\chain2\y"));
            // created and gone again; created under one name and kept under another
            Write($@"{r}\short.pdf"); File.Delete(P($@"{r}\short.pdf"));
            Write($@"{r}\draft.docx"); File.Move(P($@"{r}\draft.docx"), P($@"{r}\final.docx"));
            Write($@"{r}\totype.docx"); File.Move(P($@"{r}\totype.docx"), P($@"{r}\totype.xyz"));
            // Word's way of saving
            Write($@"{r}\~WRD0001.tmp");
            File.Move(P($@"{r}\saved.docx"), P($@"{r}\~WRL0002.tmp"));
            File.Move(P($@"{r}\~WRD0001.tmp"), P($@"{r}\saved.docx"));
            File.Delete(P($@"{r}\~WRL0002.tmp"));
            // out of a skipped folder, by renaming it
            Directory.Move(P($@"{r}\Temp"), P($@"{r}\visible"));
            Directory.Move(P($@"{r}\tohide"), P($@"{r}\cache"));
            // moved to another folder; only the letters' case; a junction (its target's files are not its own)
            File.Move(P($@"{r}\from\carried.pdf"), P($@"{r}\keep\carried.pdf"));
            File.Move(P($@"{r}\case.pdf"), P($@"{r}\CASE.pdf"));
            Directory.Move(P($@"{r}\link"), P($@"{r}\link2"));
            // deleted while another program holds it open
            using (new FileStream(P($@"{r}\held.pdf"), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                File.Delete(P($@"{r}\held.pdf"));
        }

        try
        {
            AttachDrives(vhdFolder, vhd, drive, otherDrive);
            LocalFileIndexMftCrawler.TestDrives = () => new List<DriveInfo> { new(drive.ToString()), new(otherDrive.ToString()) };
            File.WriteAllText(otherDriveFile, "x");
            Say($"  drives {drive}: (with a journal, {OtherFiles} files) and {otherDrive}: (without) attached");
            Prepare("closed");
            Prepare("live");
            var crawls = new List<string>();
            void Build(LocalFileIndex index)
            {
                crawls.Clear();
                var watch = Stopwatch.StartNew();
                index.Build(fullCrawlReason: crawls.Add);
                Say($"  build {watch.Elapsed.TotalSeconds:0.0} s, {index.Count():N0} files; full crawls: {(crawls.Count == 0 ? "none" : string.Join("; ", crawls))}");
            }
            bool Crawled()
            {
                Check(crawls.Any(reason => char.ToUpperInvariant(reason[0]) == otherDrive), $"{otherDrive}:, without a journal, crawled in full beside it");
                return crawls.Any(reason => char.ToUpperInvariant(reason[0]) == drive);
            }

            using (var index = new LocalFileIndex(indexDir))
            {
                Build(index);
                Check(Crawled(), "first build: a full crawl");
                Compare(index, "first build");
            }

            Change("closed");
            File.WriteAllText(rootFile, "x");
            {
                var index = new LocalFileIndex(indexDir);
                Build(index);
                Check(!Crawled(), "changes while closed: caught up from the journal");
                Compare(index, "changes while closed");

                string? error = null;
                index.StartLiveUpdates(CancellationToken.None, (message, exception) => error ??= message + " " + exception);
                Change("live");
                File.Delete(rootFile);
                var wait = Stopwatch.StartNew();
                while (wait.Elapsed < TimeSpan.FromSeconds(90) && error is null && !Expected().SequenceEqual(Indexed(index))) Thread.Sleep(50);
                Say($"  live changes in the index after {wait.Elapsed.TotalSeconds:0.0} s");
                Check(error is null, "live updates run without an error " + error);
                Compare(index, "live changes");

                // closed while its reader waits on a drive where nothing is written any more (as a second drive may be for hours)
                Thread.Sleep(500);
                bool closed = EndsWithin(StopsWithin, index.Dispose, out Thread closing, out TimeSpan took);
                Check(closed, $"the index closes while its live reader waits: {(closed ? $"{took.TotalMilliseconds:0} ms" : "not within a second")}");
                if (!closed)
                {
                    File.WriteAllText(wakeFile, "x");
                    if (!closing.Join(30_000)) throw new InvalidOperationException("the index does not close, even after a file was written on the drive");
                    File.Delete(wakeFile);
                }
            }
            StopsOnAQuietDrive(drive, wakeFile);
            LiveRounds();
            VolumeRounds();

            // the index of single folders of one volume (LocalVolumeFileIndexes): this drive as one that can be pulled out
            void VolumeRounds()
            {
                LocalVolume real = LocalVolumes.Current().First(v => v.Letter == drive);
                var volume = new LocalVolume { Id = real.Id, Serial = real.Serial, Label = real.Label, Format = real.Format, Type = real.Type, MountRoot = real.MountRoot, AliasRoot = real.AliasRoot, IsHotPluggable = true };
                var volumes = new List<LocalVolume>();
                string volumeIndexes = Path.Combine(AppFileLocator.DataRoot, "file-index-journal-volumes");
                if (Directory.Exists(volumeIndexes)) Directory.Delete(volumeIndexes, true);
                LocalVolumes.TestVolumes = () => volumes.ToList();
                LocalVolumeFileIndexes.TestIndexesRoot = volumeIndexes;
                string[] chosen = { P(@"volume\chosen"), P(@"volume\Temp\chosen") };
                try
                {
                    using var indexes = new LocalVolumeFileIndexes();
                    void Connected(bool connected)
                    {
                        volumes = connected ? new List<LocalVolume> { volume } : new List<LocalVolume>();
                        indexes.RefreshForTest(reconnect: true);
                        indexes.WaitIdle();
                    }
                    void VolumeRound(string what, Action change, bool walks = false)
                    {
                        Connected(false);
                        change();
                        LocalVolumeFileIndexes.LastWalkFiles = -1;
                        Connected(true);
                        bool walked = LocalVolumeFileIndexes.LastWalkFiles != -1;
                        var expected = chosen.Where(Directory.Exists).SelectMany(folder => LocalFileIndexDirectoryCrawler.EnumeratePathsUnder(folder)).Order(StringComparer.Ordinal).ToList();
                        var found = indexes.Search(token, 0, out _).Select(hit => hit.Path.ToLowerInvariant()).Order(StringComparer.Ordinal).ToList();
                        Check(walked == walks && expected.SequenceEqual(found), $"a volume's folders, {what}{(walked ? " (walked)" : "")}: the index holds the {expected.Count} files that are there ({found.Count})");
                        foreach (string path in expected.Except(found)) Say("         missing: " + path);
                        foreach (string path in found.Except(expected)) Say("         not there any more: " + path);
                    }
                    void Files(string folder, int count) { for (int i = 0; i < count; i++) Write($@"volume\{folder}\v{i}.txt"); }

                    foreach (string folder in new[] { "one", "two", "three", @"four\deep", "five" }) Files($@"chosen\{folder}", 3);
                    Files(@"Temp\chosen\inside", 3);
                    Files("outside", 3);
                    indexes.Start();
                    Connected(true);
                    VolumeRound("the first time", () => indexes.AddFolders(new[] { @"volume\chosen", @"volume\Temp\chosen" }
                        .Select(folder => new LocalVolumeFolder { VolumeId = volume.Id, VolumeSerial = volume.Serial, VolumeLabel = volume.Label, RelativePath = $@"{token}\{folder}" }).ToList()), walks: true);
                    VolumeRound("a file deleted and one renamed, then their folder renamed", () =>
                    {
                        File.Delete(P(@"volume\chosen\one\v0.txt"));
                        File.Move(P(@"volume\chosen\one\v1.txt"), P(@"volume\chosen\one\named.txt"));
                        Directory.Move(P(@"volume\chosen\one"), P(@"volume\chosen\one new"));
                    });
                    VolumeRound("a folder deleted in one that is then renamed", () =>
                    {
                        Directory.Delete(P(@"volume\chosen\four\deep"), true);
                        Files(@"chosen\four\other", 2);
                        Directory.Move(P(@"volume\chosen\four"), P(@"volume\chosen\four new"));
                    });
                    VolumeRound("two folders change names", () =>
                    {
                        Directory.Move(P(@"volume\chosen\two"), P(@"volume\chosen\x"));
                        Directory.Move(P(@"volume\chosen\three"), P(@"volume\chosen\two"));
                        Directory.Move(P(@"volume\chosen\x"), P(@"volume\chosen\three"));
                        File.Delete(P(@"volume\chosen\three\v2.txt"));
                    });
                    VolumeRound("one folder out of the chosen ones and one into them", () =>
                    {
                        Directory.Move(P(@"volume\chosen\five"), P(@"volume\five"));
                        Directory.Move(P(@"volume\outside"), P(@"volume\chosen\was outside"));
                    });
                    VolumeRound("a chosen folder in one that is not indexed otherwise", () =>
                    {
                        File.Delete(P(@"volume\Temp\chosen\inside\v0.txt"));
                        Files(@"Temp\chosen\more", 1);
                    });
                    VolumeRound("the folder above a chosen one renamed", () => Directory.Move(P(@"volume\Temp"), P(@"volume\not Temp")));
                    VolumeRound("and named back", () => Directory.Move(P(@"volume\not Temp"), P(@"volume\Temp")));
                    VolumeRound("nothing", () => { });
                }
                finally
                {
                    LocalVolumes.TestVolumes = null;
                    LocalVolumeFileIndexes.TestIndexesRoot = null;
                    Directory.Delete(P("volume"), true);
                    if (Directory.Exists(volumeIndexes)) Directory.Delete(volumeIndexes, true);
                }
            }

            void LiveRounds()
            {
                string? error = null;
                var index = new LocalFileIndex(indexDir);
                Build(index);
                index.StartLiveUpdates(CancellationToken.None, (message, exception) => error ??= message + " " + exception);
                long Round(string what, Action change)
                {
                    long before = LocalFileIndexNtfsEntries.Lookups;
                    change();
                    var wait = Stopwatch.StartNew();
                    while (wait.Elapsed < TimeSpan.FromSeconds(30) && error is null && !Expected().SequenceEqual(Indexed(index))) Thread.Sleep(20);
                    double seconds = wait.Elapsed.TotalSeconds;
                    Thread.Sleep(100);   // the records of closing the files come after them
                    Compare(index, $"live, {what} ({seconds:0.00} s, {LocalFileIndexNtfsEntries.Lookups - before} lookups)");
                    return LocalFileIndexNtfsEntries.Lookups - before;
                }
                void Files(string folder, int count) { for (int i = 0; i < count; i++) Write($@"{folder}\r{i}.txt"); }

                Round("folders with files", () => { Files("swap one", 4); Files("swap two", 6); Files(@"Temp\out", 5); });
                Round("two folders change names", () =>
                {
                    Directory.Move(P("swap one"), P("swap x"));
                    Directory.Move(P("swap two"), P("swap one"));
                    Directory.Move(P("swap x"), P("swap two"));
                });
                Round("a folder comes out of one that is not indexed", () => Directory.Move(P(@"Temp\out"), P("came out")));
                Round("a folder goes into one that is not indexed", () => Directory.Move(P("came out"), P(@"Temp\back")));
                Round("a folder moves into one that is renamed, and a new one takes its name", () =>
                {
                    Directory.Move(P("swap one"), P(@"swap two\inside"));
                    Directory.Move(P("swap two"), P("swap three"));
                    Files("swap two", 3);
                    File.Delete(P(@"swap three\inside\r1.txt"));
                });
                Round("many folders made and deleted", () =>
                {
                    for (int i = 0; i < 200; i++) { Write($@"passing\{i}\x.txt"); Directory.Delete(P($@"passing\{i}"), true); }
                });

                // deleted while a program holds them open: Windows may keep them in NTFS's own $Extend\$Deleted until they are closed
                Round("a folder and files to hold", () => { Files("held folder", 2); Files("held files", 3); });
                LocalFileIndexUsnJournal.Cursor from = LocalFileIndexUsnJournal.GetCurrentCursor(drive);
                using (Hold(P("held folder")))
                    Round("a folder deleted while it is held open", () => { Directory.Delete(P("held folder"), true); Records(drive, from, "the folder still open"); });
                Round("and closed", () => Records(drive, from, "after closing"));
                from = LocalFileIndexUsnJournal.GetCurrentCursor(drive);
                using (Hold(P(@"held files\r1.txt")))
                    Round("a file deleted while it is held open", () => { File.Delete(P(@"held files\r1.txt")); Records(drive, from, "the file still open"); });
                Round("and closed too", () => Records(drive, from, "after closing"));

                // the records of a handle that was opened before the rename must not bring the old name back
                from = LocalFileIndexUsnJournal.GetCurrentCursor(drive);
                Round("a file and a folder renamed while they are open, written after that and closed", () =>
                {
                    using (Hold(P("held files")))
                    using (var open = new FileStream(P(@"held files\r2.txt"), FileMode.Open, FileAccess.ReadWrite, FileShare.ReadWrite | FileShare.Delete))
                    {
                        File.Move(P(@"held files\r2.txt"), P(@"held files\renamed.txt"));
                        open.Write(new byte[100]);
                        open.Flush(true);
                    }
                    using (Hold(P("held files"))) Directory.Move(P("held files"), P("held files 2"));
                });
                Records(drive, from, "renamed while open");

                // a file with two names
                from = LocalFileIndexUsnJournal.GetCurrentCursor(drive);
                Round("a file gets a second name", () =>
                {
                    Directory.CreateDirectory(P("links"));
                    if (Command("cmd.exe", $"/c mklink /H \"{P(@"links\second.txt")}\" \"{P(@"held files 2\renamed.txt")}\"", out string said) != 0) throw new InvalidOperationException("mklink /H failed: " + said);
                });
                Round("and loses it", () => File.Delete(P(@"links\second.txt")));
                Records(drive, from, "a second name");

                // a folder that this account may not list, out of a place that is not indexed; the last full crawl is not a day old
                Round("a folder to refuse", () => { Files(@"Temp\refused", 2); Files("refused later", 2); });
                foreach (string folder in new[] { @"Temp\refused", "refused later" })
                    if (Command("icacls.exe", $"\"{P(folder)}\" /deny *S-1-1-0:(RD)", out string told) != 0) throw new InvalidOperationException("icacls failed: " + told);
                Directory.Move(P(@"Temp\refused"), P("refused"));
                SpinWait.SpinUntil(() => State() == (LocalFileIndexUsnJournal.CursorState.Exact | LocalFileIndexUsnJournal.CursorState.CrawlDue), 10_000);
                Check(State().HasFlag(LocalFileIndexUsnJournal.CursorState.CrawlDue), $"a folder that cannot be listed: a crawl is due ({State()})");
                index.Dispose();
                Directory.Move(P("refused later"), P("refused later 2"));   // while closed: its files are known, so it is not listed
                foreach (bool dayOld in new[] { false, true })
                {
                    if (dayOld) File.Delete(LocalFileIndex.WalkStatePath(indexDir, drive));
                    index = new LocalFileIndex(indexDir);
                    Check(LocalFileIndex.IsBuilt(indexDir), "the index is still a built one");
                    Build(index);
                    Check(Crawled() == dayOld, dayOld ? "the last full crawl a day old: a full crawl" : "the last full crawl not a day old: the journal, no full crawl");
                    int refused = index.Search(token + " refused", null, 0, out _).Count, later = index.Search(token + " later 2", null, 0, out _).Count;
                    Check(refused == (dayOld ? 4 : 2) && later == 2, $"files of the refused folders in the index: {refused}, of the one renamed while closed: {later}");
                    if (!dayOld) index.Dispose();
                }
                foreach (string folder in new[] { "refused", "refused later 2" }) Command("icacls.exe", $"\"{P(folder)}\" /remove:d *S-1-1-0", out _);
                index.StartLiveUpdates(CancellationToken.None, (message, exception) => error ??= message + " " + exception);
                Round("both can be listed again", () => Directory.Delete(P("refused"), true));

                LocalFileIndexUsnJournal.CursorState State() => LocalFileIndexUsnJournal.TryLoadCursor(indexDir, drive, out _, out var state) ? state : LocalFileIndexUsnJournal.CursorState.None;

                // the same changes on 3,000 and on 23,000 files
                long Ordinary(string size)
                {
                    long all = Round($"{size}: a new file", () => Write(@"ordinary\new.txt"));
                    all += Round($"{size}: a renamed file", () => File.Move(P(@"ordinary\new.txt"), P(@"ordinary\named.txt")));
                    all += Round($"{size}: a renamed folder", () => Directory.Move(P("ordinary"), P("ordinary 2")));
                    all += Round($"{size}: a deleted folder", () => Directory.Delete(P("ordinary 2"), true));
                    return all;
                }
                long few = Ordinary("3,000 files");
                for (int i = 0; i < 20_000; i++)
                {
                    string at = $@"{drive}:\more files\{i / 100}";
                    if (i % 100 == 0) Directory.CreateDirectory(at);
                    File.WriteAllText($@"{at}\more {i}.txt", "");
                }
                // more than a fifth of the index at once: the live reader may ask for a full crawl, as it should
                index.Dispose();
                error = null;
                index = new LocalFileIndex(indexDir);
                Build(index);
                index.StartLiveUpdates(CancellationToken.None, (message, exception) => error ??= message + " " + exception);
                long many = Ordinary("23,000 files");
                // the records of one change may come in one or in several batches, so not one number: a bound that a table of the drive is far above
                Check(few <= 200 && many <= 200, $"the lookups of four small changes do not follow the drive: {few} with 3,000 files, {many} with 23,000");

                // stopped after the index was written and before the position was saved: the same records once more
                string position = LocalFileIndexUsnJournal.CursorPath(indexDir, drive);
                byte[] older = File.ReadAllBytes(position)[..20];   // marked before the first write: the index may be further
                Round("changes whose position is then lost", () =>
                {
                    Directory.Move(P("swap three"), P("swap four"));
                    Files("swap three", 2);
                    Directory.Move(P(@"Temp\back"), P("out again"));
                });
                Check(error is null, "live rounds run without an error " + error);
                index.Dispose();
                File.WriteAllBytes(position, older);
                using (index = new LocalFileIndex(indexDir))
                {
                    Build(index);
                    Check(!Crawled(), "the older position: the journal, no full crawl");
                    Compare(index, "the same records once more");
                }
            }

            // a cursor saved before issue #461 was fixed (no version after it) is not trusted: the drive is crawled again, once
            string cursorFile = LocalFileIndexUsnJournal.CursorPath(indexDir, drive);
            File.WriteAllBytes(cursorFile, File.ReadAllBytes(cursorFile)[..16]);
            using (var index = new LocalFileIndex(indexDir))
            {
                Build(index);
                Check(Crawled(), "a cursor of an older version: a full crawl");
                Compare(index, "after the older cursor");
            }
            using (var index = new LocalFileIndex(indexDir))
            {
                Build(index);
                Check(!Crawled(), "the next time: the journal again");
            }
            LocalFileIndex.RequireFullCrawl(indexDir);
            using (var index = new LocalFileIndex(indexDir))
            {
                Check(index.Count() > 0, "a reset keeps the indexed files searchable until the crawl ends");
                Build(index);
                Check(Crawled(), "a reset: a full crawl");
                Compare(index, "after a reset");
            }
        }
        finally
        {
            LocalFileIndexMftCrawler.TestDrives = null;
            // a scanner may still hold a file: not this test's failure
            try
            {
                if (File.Exists(vhd)) Diskpart(vhdFolder, $"select vdisk file=\"{vhd}\"", "detach vdisk");
                Say("  drives detached");
                Directory.Delete(vhdFolder, true);
                if (Directory.Exists(indexDir)) Directory.Delete(indexDir, true);
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or InvalidOperationException) { Say("  not cleaned up: " + exception.Message); }
        }
        Console.WriteLine(_failures == 0 ? "file-index journal selftest: PASS" : $"file-index journal selftest: {_failures} FAILED");
        return _failures;
    }
}
