using System.Diagnostics;
using global::KitveiHakodesh.Core.Common;
using global::KitveiHakodesh.Core.LocalFiles;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// --file-index-journal-selftest: the file index follows the NTFS change journal (issue #461). Needs admin (the journal). Crawls the
/// system drive into an index in the data folder, changes files in a scratch folder at the drive's root, and after each round
/// compares what the index finds there with a plain folder walk: first caught up by a reopened index, then live. No round may
/// fall back to a full crawl, which would hide a journal bug.
/// </summary>
internal static class FileIndexJournalCheck
{
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    public static int Run()
    {
        _failures = 0;
        char drive = char.ToUpperInvariant(Environment.SystemDirectory[0]);
        string token = "kkusn" + Guid.NewGuid().ToString("N")[..12];
        string root = drive + @":\" + token;
        string rootFile = drive + @":\" + token + "-rootfile.docx";
        string indexDir = Path.Combine(AppFileLocator.DataRoot, "file-index-journal-selftest");
        if (Directory.Exists(indexDir)) Directory.Delete(indexDir, true);

        string P(string relative) => Path.Combine(root, relative);
        void Write(string relative)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(P(relative))!);
            File.WriteAllText(P(relative), "x");
        }
        List<string> Expected()
        {
            var paths = LocalFileIndexDirectoryCrawler.EnumeratePathsUnder(root).ToList();
            if (File.Exists(rootFile)) paths.Add(rootFile.ToLowerInvariant());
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
            foreach (string path in expected.Except(indexed)) Console.WriteLine("         missing: " + path);
            foreach (string path in indexed.Except(expected)) Console.WriteLine("         not there any more: " + path);
        }

        static void Junction(string link, string target)
        {
            using var process = Process.Start(new ProcessStartInfo("cmd.exe", $"/c mklink /J \"{link}\" \"{target}\"") { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true })!;
            process.WaitForExit();
            if (process.ExitCode != 0) throw new InvalidOperationException("mklink /J failed: " + link);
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
            Prepare("closed");
            Prepare("live");
            var read = Stopwatch.StartNew();
            var snapshot = LocalFileIndexMftCrawler.SnapshotEntries(drive, new HashSet<ulong>());
            Console.WriteLine($"  the volume's root folder is {(snapshot.ContainsKey(LocalFileIndexMftCrawler.RootFrn) ? "" : "NOT ")}in FSCTL_ENUM_USN_DATA's list ({snapshot.Count:N0} folders, read in {read.ElapsedMilliseconds} ms)");

            var crawls = new List<string>();
            void Build(LocalFileIndex index)
            {
                crawls.Clear();
                var watch = Stopwatch.StartNew();
                index.Build(fullCrawlReason: crawls.Add);
                Console.WriteLine($"  build {watch.Elapsed.TotalSeconds:0.0} s, {index.Count():N0} files; full crawls: {(crawls.Count == 0 ? "none" : string.Join("; ", crawls))}");
            }
            bool Crawled() => crawls.Any(reason => char.ToUpperInvariant(reason[0]) == drive);

            using (var index = new LocalFileIndex(indexDir))
            {
                Build(index);
                Check(Crawled(), "first build: a full crawl");
                Compare(index, "first build");
            }

            Change("closed");
            File.WriteAllText(rootFile, "x");
            using (var index = new LocalFileIndex(indexDir))
            {
                Build(index);
                Check(!Crawled(), "changes while closed: caught up from the journal");
                Compare(index, "changes while closed");

                string? error = null;
                index.StartLiveUpdates(CancellationToken.None, (message, exception) => error ??= message + " " + exception);
                Change("live");
                File.Delete(rootFile);
                var wait = Stopwatch.StartNew();
                while (wait.Elapsed < TimeSpan.FromSeconds(90) && error is null && !Expected().SequenceEqual(Indexed(index))) Thread.Sleep(250);
                Console.WriteLine($"  live changes in the index after {wait.Elapsed.TotalSeconds:0.0} s");
                Check(error is null, "live updates run without an error " + error);
                Compare(index, "live changes");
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
            // a scanner may still hold a file: not this test's failure
            try
            {
                if (Directory.Exists(root)) Directory.Delete(root, true);
                File.Delete(rootFile);
                if (Directory.Exists(indexDir)) Directory.Delete(indexDir, true);
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) { Console.WriteLine("  not cleaned up: " + exception.Message); }
        }
        Console.WriteLine(_failures == 0 ? "file-index journal selftest: PASS" : $"file-index journal selftest: {_failures} FAILED");
        return _failures;
    }
}
