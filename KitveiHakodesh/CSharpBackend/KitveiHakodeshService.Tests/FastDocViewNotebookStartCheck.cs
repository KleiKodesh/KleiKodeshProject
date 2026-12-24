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

    /// <summary>
    ///   --fastdocview-renumber-selftest: SEQ captions on a small .docx. An edit that moves their numbers tells from where on (RenumbersFrom), and
    ///   "foldNumbers", asked until nothing waits, tells just the captions showing another number.
    /// </summary>
    public static int RunRenumberSelftest()
    {
        int failures = 0;
        void Expect(bool ok, string what)
        {
            if (!ok) failures++;
            Console.WriteLine((ok ? "  ok:   " : "  FAIL: ") + what);
        }
        string folder = Path.Combine(AppContext.BaseDirectory, "TestOutput", "renumber");
        if (Directory.Exists(folder)) Directory.Delete(folder, recursive: true);
        Directory.CreateDirectory(folder);
        string path = Path.Combine(folder, "captions.docx");
        // a caption every tenth paragraph from 5 on, each counted anew after a heading (\s 1)
        string body = string.Concat(Enumerable.Range(0, 100).Select(i => i % 10 == 5
            ? "<w:p><w:r><w:t xml:space=\"preserve\">Figure </w:t></w:r><w:fldSimple w:instr=\" SEQ Figure \\s 1 \"><w:r><w:t>0</w:t></w:r></w:fldSimple></w:p>"
            : $"<w:p><w:r><w:t>line {i}</w:t></w:r></w:p>"));
        using (var zip = System.IO.Compression.ZipFile.Open(path, System.IO.Compression.ZipArchiveMode.Create))
        {
            void Entry(string entry, string text)
            {
                using var writer = new StreamWriter(zip.CreateEntry(entry).Open(), new System.Text.UTF8Encoding(false));
                writer.Write(text);
            }
            Entry("[Content_Types].xml", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/><Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/></Types>");
            Entry("_rels/.rels", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>");
            Entry("word/_rels/document.xml.rels", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/></Relationships>");
            Entry("word/styles.xml", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:style w:type=\"paragraph\" w:styleId=\"Heading1\"><w:name w:val=\"heading 1\"/><w:pPr><w:outlineLvl w:val=\"0\"/></w:pPr></w:style></w:styles>");
            Entry("word/document.xml", $"<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>{body}<w:sectPr/></w:body></w:document>");
        }

        using var documents = new FastDocViewOpenDocuments();
        FastDocViewSummary opened = documents.Open(path);
        FastDocViewEditResult Edit(FastDocViewEditArgs args) { args.DocumentId = opened.DocumentId; return documents.Edit(args); }
        Edit(new FastDocViewEditArgs { Action = "start" });
        string Shown(int block) => System.Text.RegularExpressions.Regex.Replace(documents.Blocks(opened.DocumentId, block, 1).Single().Html, "<[^>]*>", "").Trim();
        // the blocks told as changed until nothing waits
        string Folded(FastDocViewEditResult after)
        {
            var told = new SortedSet<int>();
            int steps = 0;
            for (bool more = after.NumbersToFold; more && steps < 1000; steps++)
            {
                FastDocViewEditResult step = Edit(new FastDocViewEditArgs { Action = "foldNumbers" });
                for (int k = 0; k + 1 < (step.ChangedBlocks?.Length ?? 0); k += 2) for (int block = step.ChangedBlocks![k]; block <= step.ChangedBlocks[k + 1]; block++) told.Add(block);
                more = step.NumbersToFold;
            }
            Expect(steps < 1000, "the fold comes to an end");
            return string.Join(" ", told);
        }

        Folded(Edit(new FastDocViewEditArgs { Action = "text", Block = 1, Offset = 0, Length = 0, Text = "q" }));
        Expect(Shown(5) == "Figure 1" && Shown(35) == "Figure 4", $"the captions as opened ({Shown(5)} | {Shown(35)})");
        FastDocViewEditResult typed = Edit(new FastDocViewEditArgs { Action = "text", Block = 1, Offset = 0, Length = 0, Text = "q" });
        Expect(typed.RenumbersFrom is null && Folded(typed) == "", $"a letter moves no number ({typed.RenumbersFrom})");

        FastDocViewEditResult heading = Edit(new FastDocViewEditArgs { Action = "style", Block = 32, Offset = 0, EndBlock = 32, EndOffset = 0, StyleId = "Heading1" });
        Expect(heading.CaretBlock == 32 && heading.RenumbersFrom is > 31 and <= 35, $"a heading made above a caption: the numbers from there on ({heading.RenumbersFrom})");
        Expect(Shown(35) == "Figure 1" && Shown(45) == "Figure 2" && Shown(25) == "Figure 3", $"they show it before the fold ({Shown(25)} | {Shown(35)} | {Shown(45)})");
        string told = Folded(heading);
        Expect(told == "35 45 55 65 75 85 95", $"the fold tells the captions after it, nothing else ({told})");

        // the heading deleted with the ends of the lines around it: two blocks fewer, the captions counted on
        FastDocViewEditResult removed = Edit(new FastDocViewEditArgs { Action = "replace", Block = 31, Offset = 7, EndBlock = 33, EndOffset = 0, Lines = [""] });
        Expect(removed.RenumbersFrom is not null && Shown(33) == "Figure 4", $"a heading deleted: the captions below count on ({removed.RenumbersFrom}, {Shown(33)})");
        told = Folded(removed);
        Expect(told == "33 43 53 63 73 83 93", $"all of them told ({told})");
        FastDocViewEditResult undone = Edit(new FastDocViewEditArgs { Action = "undo" });
        Expect(undone.BlocksChanged is [{ RenumbersFrom: not null }] && Shown(35) == "Figure 1", $"put back by an undo: counted from it again ({Shown(35)})");
        told = Folded(undone);
        Expect(told == "35 45 55 65 75 85 95", $"the undo tells the captions below it, no other ({told})");
        Edit(new FastDocViewEditArgs { Action = "revert" });
        Console.WriteLine(failures == 0 ? "ALL PASSED" : $"{failures} FAILURE(S)");
        return failures == 0 ? 0 : 1;
    }

    /// <summary>
    ///   --fastdocview-replace-undo-selftest: a Replace All that renames headings and body lines (the block count kept), on a .docx
    /// written here; its undo and redo through Core tell the same changed blocks as the edit (the page then redraws only them,
    /// never all), as VS Code's textModel._applyUndo / _applyRedo -> _doApplyEdits send the edit's own content changes.
    /// </summary>
    public static int RunReplaceUndoSelftest()
    {
        int failures = 0;
        void Expect(bool ok, string what)
        {
            if (!ok) failures++;
            Console.WriteLine((ok ? "  ok:   " : "  FAIL: ") + what);
        }
        string folder = Path.Combine(AppContext.BaseDirectory, "TestOutput", "replace-undo");
        if (Directory.Exists(folder)) Directory.Delete(folder, recursive: true);
        Directory.CreateDirectory(folder);
        string path = Path.Combine(folder, "notebook.docx");
        string body = string.Concat(Enumerable.Range(0, 300).Select(i => i % 50 == 3
            ? $"<w:p><w:pPr><w:outlineLvl w:val=\"0\"/></w:pPr><w:r><w:t>part {i} ab</w:t></w:r></w:p>"
            : $"<w:p><w:r><w:t>line {i}{(i % 25 == 9 ? " ab" : "")}</w:t></w:r></w:p>"));
        using (var zip = System.IO.Compression.ZipFile.Open(path, System.IO.Compression.ZipArchiveMode.Create))
        {
            void Entry(string entry, string text)
            {
                using var writer = new StreamWriter(zip.CreateEntry(entry).Open(), new System.Text.UTF8Encoding(false));
                writer.Write(text);
            }
            Entry("[Content_Types].xml", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/></Types>");
            Entry("_rels/.rels", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>");
            Entry("word/document.xml", $"<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>{body}<w:sectPr/></w:body></w:document>");
        }

        using var documents = new FastDocViewOpenDocuments();
        FastDocViewSummary opened = documents.Open(path);
        FastDocViewEditResult started = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "start" });
        Expect(started.BlockCount == 301, $"start: 300 paragraphs and the body's w:sectPr, 301 blocks ({started.BlockCount})");
        FastDocViewEditResult replaced = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "replacePlain", Block = 0, Offset = 0,
            EndBlock = started.BlockCount - 1, EndOffset = int.MaxValue, Query = "ab", Text = "X" });
        int[] expected = Enumerable.Range(0, 300).Where(i => i % 50 == 3 || i % 25 == 9).SelectMany(i => new[] { i, i }).ToArray();
        Expect(replaced.ChangedBlocks is { } c && c.SequenceEqual(expected), $"Replace All tells its {expected.Length / 2} changed blocks ({replaced.ChangedBlocks?.Length ?? -1} numbers)");
        FastDocViewEditResult undone = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo" });
        Expect(undone.ChangedBlocks is { } u && u.SequenceEqual(expected), $"its undo tells the same blocks ({undone.ChangedBlocks?.Length ?? -1} numbers)");
        FastDocViewEditResult redone = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "redo" });
        Expect(redone.ChangedBlocks is { } r && r.SequenceEqual(expected), $"its redo tells them too ({redone.ChangedBlocks?.Length ?? -1} numbers)");

        string? TextOf(int block) => documents.FindTexts(new FastDocViewFindTextsArgs { DocumentId = opened.DocumentId, FromBlock = block, MaxBlocks = 1 }).Texts[0];
        // a typing step, then a second Replace All over the same blocks; undone one by one, each step tells its own blocks
        documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "text", Block = 1, Offset = 0, Length = 0, Text = "q" });
        Expect(TextOf(1) == "qline 1" && TextOf(3) == "part 3 X", $"the typed letter went in ({TextOf(1)}), the replaced heading stays ({TextOf(3)})");
        FastDocViewEditResult second = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "replacePlain", Block = 0, Offset = 0,
            EndBlock = started.BlockCount - 1, EndOffset = int.MaxValue, Query = "X", Text = "Y" });
        Expect(second.ChangedBlocks is { } s2 && s2.SequenceEqual(expected), $"a second Replace All tells the same blocks ({second.ChangedBlocks?.Length ?? -1} numbers)");
        FastDocViewEditResult undoSecond = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo" });
        Expect(undoSecond.ChangedBlocks is { } a && a.SequenceEqual(expected), $"its undo tells them ({undoSecond.ChangedBlocks?.Length ?? -1} numbers)");
        FastDocViewEditResult undoTyping = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo" });
        Expect(undoTyping.ChangedBlocks is null, "the typing step's undo tells no Replace All blocks (its own block is redrawn)");
        Expect(undoTyping.BlocksChanged is [{ First: 1, OldLast: 1, NewLast: 1, RenumbersFrom: null, IsWhole: false }], $"it tells its own block, 1 ({undoTyping.BlocksChanged?.Length ?? -1} ranges)");
        FastDocViewEditResult undoFirst = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo" });
        Expect(undoFirst.ChangedBlocks is { } b && b.SequenceEqual(expected), $"then the first Replace All's undo tells its blocks ({undoFirst.ChangedBlocks?.Length ?? -1} numbers)");
        Expect(TextOf(1) == "line 1" && TextOf(3) == "part 3 ab" && TextOf(9) == "line 9 ab" && TextOf(4) == "line 4",
               $"after the last undo the texts are the file's ({TextOf(1)} | {TextOf(3)} | {TextOf(9)} | {TextOf(4)})");
        // two Enters far from each other undone at once: each its own range, in the order undone
        foreach (int block in new[] { 20, 200 }) documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "split", Block = block, Offset = 2 });
        FastDocViewEditResult enters = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo", Steps = 2 });
        Expect(enters.BlockCount == 301 && enters.BlocksChanged is [{ First: 200, OldLast: 201, NewLast: 200 }, { First: 20, OldLast: 21, NewLast: 20 }],
               $"two Enters undone at once: two ranges ({string.Join(" ", enters.BlocksChanged?.Select(one => $"{one.First}-{one.OldLast}>{one.NewLast}") ?? [])})");
        // the original copied beside the journal takes its time (a slow disk): neither the flush that asked for it nor the save after it waits
        using (var go = new System.Threading.ManualResetEventSlim())
        {
            documents.BeforeOriginalForTest = () => go.Wait();
            documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "split", Block = 1, Offset = 2 });
            FastDocViewSaveResult? saved = null;
            Task flushing = Task.Run(() =>
            {
                documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "flush" });
                documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "flush" });
                saved = documents.SaveEdits(new FastDocViewSaveEditsArgs { DocumentId = opened.DocumentId });
            });
            Expect(flushing.Wait(20_000) && saved?.Summary is not null, "two flushes and a save are answered while the original's copy waits");
            go.Set();
            flushing.Wait(20_000);
        }
        Console.WriteLine(failures == 0 ? "Replace All undo / redo selftest: all ok" : $"Replace All undo / redo selftest: {failures} FAILED");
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
