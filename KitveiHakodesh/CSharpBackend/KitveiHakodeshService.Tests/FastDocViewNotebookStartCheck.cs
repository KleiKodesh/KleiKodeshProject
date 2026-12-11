using KitveiHakodesh.Core.FastDocView;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Core's notebook "start" and rescue copy, on a copy of a small .docx in a scratch folder:
///   --fastdocview-notebook-start &lt;a .docx&gt;
/// start finishes an incomplete index; start again on the same copy is idempotent; two concurrent starts on two copies
/// end with one editing copy and no error; the rescue copy is named "(my version)", then "(my version 2)".
/// </summary>
public static class FastDocViewNotebookStartCheck
{
    /// <summary>
    ///   --fastdocview-notebook-start-big &lt;a big .docx&gt;: opened with its index incomplete, "start" finishes it in steps;
    /// a reader's blocks call on another thread completes before start returns; the index is complete when it does.
    /// </summary>
    public static int RunBig(string source)
    {
        int failures = 0;
        void Expect(bool ok, string what)
        {
            if (!ok) failures++;
            Console.WriteLine((ok ? "  ok:   " : "  FAIL: ") + what);
        }
        string folder = Path.Combine(AppContext.BaseDirectory, "TestOutput", "notebook-start-big");
        if (Directory.Exists(folder)) Directory.Delete(folder, recursive: true);
        Directory.CreateDirectory(folder);
        string path = Path.Combine(folder, "big-notebook.docx");
        File.Copy(source, path);

        using var documents = new FastDocViewOpenDocuments();
        var total = System.Diagnostics.Stopwatch.StartNew();
        FastDocViewSummary opened = documents.Open(path);
        Expect(!opened.IsIndexComplete, $"opened with the index incomplete ({opened.KnownBlockCount} blocks known, {total.ElapsedMilliseconds} ms)");

        long startDone = 0, readerDone = 0;
        var clock = System.Diagnostics.Stopwatch.StartNew();
        var start = Task.Run(() =>
        {
            documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "start" });
            Interlocked.Exchange(ref startDone, clock.ElapsedTicks);
        });
        var reader = Task.Run(() =>
        {
            Thread.Sleep(20);                       // start is scanning by now
            documents.Blocks(opened.DocumentId, 0, 20);
            Interlocked.Exchange(ref readerDone, clock.ElapsedTicks);
        });
        Task.WaitAll(start, reader);
        double Ms(long ticks) => ticks * 1000.0 / System.Diagnostics.Stopwatch.Frequency;
        Console.WriteLine($"    reader blocks call done at {Ms(readerDone):F0} ms, start done at {Ms(startDone):F0} ms");
        Expect(readerDone < startDone, "the reader's blocks call went between start's scan steps (done before start)");
        FastDocViewScanResult after = documents.Scan(opened.DocumentId, 1);
        Expect(after.IsIndexComplete, $"index complete when start returned ({after.KnownBlockCount} blocks)");
        Console.WriteLine($"    total {total.ElapsedMilliseconds} ms");
        Console.WriteLine(failures == 0 ? "ALL PASSED" : $"{failures} FAILURE(S)");
        return failures == 0 ? 0 : 1;
    }

    public static int Run(string source)
    {
        int failures = 0;
        void Expect(bool ok, string what)
        {
            if (!ok) failures++;
            Console.WriteLine((ok ? "  ok:   " : "  FAIL: ") + what);
        }
        string folder = Path.Combine(AppContext.BaseDirectory, "TestOutput", "notebook-start");
        if (Directory.Exists(folder)) Directory.Delete(folder, recursive: true);
        Directory.CreateDirectory(folder);
        string path = Path.Combine(folder, "notebook.docx");
        File.Copy(source, path);

        using var documents = new FastDocViewOpenDocuments();
        FastDocViewSummary opened = documents.Open(path);
        FastDocViewEditResult started = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "start" });
        Expect(started.BlockCount > 0, $"start finished the index (was complete at open: {opened.IsIndexComplete})");
        FastDocViewEditResult again = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "start" });
        Expect(!again.Recovered && !again.DroppedEdits && again.BlockCount == started.BlockCount, "start again on the same copy: no error, nothing replayed");

        FastDocViewSaveCopyResult first = documents.SaveEditsAsCopy(new FastDocViewSaveCopyArgs { DocumentId = opened.DocumentId });
        FastDocViewSaveCopyResult second = documents.SaveEditsAsCopy(new FastDocViewSaveCopyArgs { DocumentId = opened.DocumentId });
        Expect(Path.GetFileName(first.Path) == "notebook (my version).docx" && File.Exists(first.Path), "first copy: (my version)");
        Expect(Path.GetFileName(second.Path) == "notebook (my version 2).docx" && File.Exists(second.Path), "second copy: (my version 2)");

        FastDocViewSummary a = documents.Open(path), b = documents.Open(path);
        var starts = new[] { a, b }.Select(summary => Task.Run(() =>
        {
            try { documents.Edit(new FastDocViewEditArgs { DocumentId = summary.DocumentId, Action = "start" }); return true; }
            catch (Exception exception) { Console.WriteLine("    " + exception.GetType().Name + ": " + exception.Message); return false; }
        })).ToArray();
        Task.WaitAll(starts);
        Expect(starts.All(t => t.Result), "two concurrent starts on two copies: both succeed (the later one takes the file over)");
        int alive = new[] { opened, a, b }.Count(summary =>
        {
            try { documents.Edit(new FastDocViewEditArgs { DocumentId = summary.DocumentId, Action = "flush" }); return true; }
            catch (FastDocViewSourceChangedException) { return false; }
        });
        Expect(alive == 1, $"one editing copy left ({alive})");
        Console.WriteLine(failures == 0 ? "ALL PASSED" : $"{failures} FAILURE(S)");
        return failures == 0 ? 0 : 1;
    }
}
