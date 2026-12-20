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

    /// <summary>
    ///   --fastdocview-edit-timing &lt;a .docx&gt;: Core's edit calls as the service runs them for the page (start, then per
    ///   action the median of 11: a key typed, Enter, Backspace join, undo, and the 30-block fetch that redraws the window).
    ///   In-process: the pipe's own cost is not in these numbers.
    /// </summary>
    public static int RunEditTiming(string source)
    {
        string folder = Path.Combine(AppContext.BaseDirectory, "TestOutput", "notebook-edit-timing");
        if (Directory.Exists(folder)) Directory.Delete(folder, recursive: true);
        Directory.CreateDirectory(folder);
        string path = Path.Combine(folder, "notebook.docx");
        File.Copy(source, path);
        using var documents = new FastDocViewOpenDocuments();
        var watch = System.Diagnostics.Stopwatch.StartNew();
        FastDocViewSummary opened = documents.Open(path);
        FastDocViewEditResult started = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "start" });
        Console.WriteLine($"  open + start: {watch.ElapsedMilliseconds} ms, {started.BlockCount} blocks");
        string id = opened.DocumentId;
        try { return TimeEdits(documents, id, started.BlockCount); }
        finally { documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "revert" }); }   // the journal goes too
    }

    private static int TimeEdits(FastDocViewOpenDocuments documents, string id, int blockCount)
    {
        int block = -1;
        for (int b = blockCount / 2; b < blockCount && block < 0; b++)
            try { if (documents.ParagraphText(id, b).Length > 3) block = b; } catch (Exception) { }
        if (block < 0) { Console.WriteLine("  FAIL: no paragraph to edit"); return 1; }
        double Median(Func<double> one)
        {
            var times = Enumerable.Range(0, 11).Select(_ => one()).OrderBy(t => t).ToList();
            return times[5];
        }
        double Time(Action action)
        {
            var w = System.Diagnostics.Stopwatch.StartNew();
            action();
            return w.Elapsed.TotalMilliseconds;
        }
        int typed = 0;
        Console.WriteLine($"  key typed:      {Median(() => Time(() => documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "text", Block = block, Offset = typed++, Length = 0, Text = "x", ContinuesUndoStep = typed > 1 }))):F2} ms");
        Console.WriteLine($"  Enter:          {Median(() => { double t = Time(() => documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "split", Block = block, Offset = 2 })); documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "undo" }); return t; }):F2} ms");
        Console.WriteLine($"  Backspace join: {Median(() => { double t = Time(() => documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "join", Block = block })); documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "undo" }); return t; }):F2} ms");
        Console.WriteLine($"  undo (a join):  {Median(() => { documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "join", Block = block }); return Time(() => documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "undo" })); }):F2} ms");
        Console.WriteLine($"  30-block fetch after an edit: {Median(() => { documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "split", Block = block, Offset = 2 }); double t = Time(() => documents.Blocks(id, block, 30)); documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "undo" }); return t; }):F2} ms");
        Console.WriteLine("ALL PASSED");
        return 0;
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

        // undo / redo of an edit in place tell the blocks the edit changed; several steps at once: none (their whole range)
        FastDocViewEditArgs Replace(string query, string text) => new() { DocumentId = opened.DocumentId, Action = "replacePlain", Block = 0, Offset = 0,
            EndBlock = started.BlockCount - 1, EndOffset = int.MaxValue, Query = query, Text = text };
        FastDocViewEditResult replaced = documents.Edit(Replace(" ", "  "));
        if (replaced.ChangedBlocks is { Length: > 0 } changed)
        {
            FastDocViewEditResult undone = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo" });
            Expect(undone.ChangedBlocks is { } u && u.SequenceEqual(changed), $"one undo of a Replace All tells its {changed.Length / 2} block ranges");
            FastDocViewEditResult redone = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "redo" });
            Expect(redone.ChangedBlocks is { } r && r.SequenceEqual(changed), "its redo tells them too");
            documents.Edit(Replace("  ", "   "));
            FastDocViewEditResult twoSteps = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo", Steps = 2 });
            Expect(twoSteps.ChangedBlocks is null, "two undo steps at once tell no blocks");
        }
        else Expect(false, $"a Replace All of the spaces changed blocks in place (changed: {replaced.ChangedBlocks?.Length ?? -1})");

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
