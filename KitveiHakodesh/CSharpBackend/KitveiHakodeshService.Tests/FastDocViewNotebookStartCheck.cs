using KitveiHakodesh.Core.FastDocView;
using KitveiHakodesh.Core.Notebooks;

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
            try { if (documents.ParagraphText(id, b).Text.Length > 3) block = b; } catch (Exception) { }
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

    /// <summary>The blocks an edit in place, its undo or its redo really changed ([first, last] pairs), null: told as whole ranges.</summary>
    private static int[]? Blocks(FastDocViewEditResult result) => result.BlocksChanged is [var only] ? only.ChangedBlocks : null;

    /// <summary>
    ///   --fastdocview-renumber-selftest: SEQ captions on a small .docx. An edit that moves their numbers tells which captions show another one
    ///   (<see cref="FastDocViewBlocksChange.Counted"/>), a letter tells none; what is read right after shows them.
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
        string Shown(int block) => System.Text.RegularExpressions.Regex.Replace(documents.Blocks(opened.DocumentId, block, 1).Blocks.Single().Html, "<[^>]*>", "").Trim();
        // the captions told to show another number, as a page picks them (isReached)
        string Told(FastDocViewEditResult after)
        {
            var told = new SortedSet<int>();
            foreach (FastDocViewBlocksChange change in after.BlocksChanged ?? [])
            {
                Expect(!change.IsWhole && change.RenumbersFrom is null, "told by the captions, not all from here on");
                if (change.Counted is not { } counted) continue;
                for (int block = counted.First; block < Math.Min(counted.End, after.BlockCount); block++)
                    if (documents.Blocks(opened.DocumentId, block, 1).Blocks.Single().ShowsCounter) told.Add(block);
            }
            return string.Join(" ", told);
        }

        Expect(Shown(5) == "Figure 1" && Shown(35) == "Figure 4", $"the captions as opened ({Shown(5)} | {Shown(35)})");
        string told = Told(Edit(new FastDocViewEditArgs { Action = "text", Block = 1, Offset = 0, Length = 0, Text = "q" }));
        Expect(told == "", $"a letter moves no number ({told})");

        told = Told(Edit(new FastDocViewEditArgs { Action = "style", Block = 32, Offset = 0, EndBlock = 32, EndOffset = 0, StyleId = "Heading1" }));
        Expect(Shown(35) == "Figure 1" && Shown(45) == "Figure 2" && Shown(25) == "Figure 3", $"a heading made above captions: they count from it ({Shown(25)} | {Shown(35)} | {Shown(45)})");
        Expect(told == "35 45 55 65 75 85 95", $"the captions after it are told, no other ({told})");

        // the heading deleted with the ends of the lines around it: two blocks fewer, the captions counted on
        told = Told(Edit(new FastDocViewEditArgs { Action = "replace", Block = 31, Offset = 7, EndBlock = 33, EndOffset = 0, Lines = [""] }));
        Expect(Shown(33) == "Figure 4", $"a heading deleted: the captions below count on ({Shown(33)})");
        Expect(told == "33 43 53 63 73 83 93", $"all of them told ({told})");
        told = Told(Edit(new FastDocViewEditArgs { Action = "undo" }));
        Expect(Shown(35) == "Figure 1", $"put back by an undo: counted from it again ({Shown(35)})");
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
        // a new notebook as the app makes it (its styles too), this text in it
        NotebookTemplate.Write(path);
        using (var zip = System.IO.Compression.ZipFile.Open(path, System.IO.Compression.ZipArchiveMode.Update))
        {
            zip.GetEntry("word/document.xml")!.Delete();
            using var writer = new StreamWriter(zip.CreateEntry("word/document.xml").Open(), new System.Text.UTF8Encoding(false));
            writer.Write($"<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>{body}<w:sectPr/></w:body></w:document>");
        }

        using var documents = new FastDocViewOpenDocuments();
        FastDocViewSummary opened = documents.Open(path);
        FastDocViewEditResult started = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "start" });
        Expect(started.BlockCount == 301, $"start: 300 paragraphs and the body's w:sectPr, 301 blocks ({started.BlockCount})");
        FastDocViewEditResult replaced = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "replacePlain", Block = 0, Offset = 0,
            EndBlock = started.BlockCount - 1, EndOffset = int.MaxValue, Query = "ab", Text = "X" });
        int[] expected = Enumerable.Range(0, 300).Where(i => i % 50 == 3 || i % 25 == 9).SelectMany(i => new[] { i, i }).ToArray();
        Expect(Blocks(replaced) is { } c && c.SequenceEqual(expected), $"Replace All tells its {expected.Length / 2} changed blocks ({Blocks(replaced)?.Length ?? -1} numbers)");
        FastDocViewEditResult undone = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo" });
        Expect(Blocks(undone) is { } u && u.SequenceEqual(expected), $"its undo tells the same blocks ({Blocks(undone)?.Length ?? -1} numbers)");
        FastDocViewEditResult redone = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "redo" });
        Expect(Blocks(redone) is { } r && r.SequenceEqual(expected), $"its redo tells them too ({Blocks(redone)?.Length ?? -1} numbers)");

        string? TextOf(int block) => documents.FindTexts(new FastDocViewFindTextsArgs { DocumentId = opened.DocumentId, FromBlock = block, MaxBlocks = 1 }).Texts[0];
        // a typing step, then a second Replace All over the same blocks; undone one by one, each step tells its own blocks
        documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "text", Block = 1, Offset = 0, Length = 0, Text = "q" });
        Expect(TextOf(1) == "qline 1" && TextOf(3) == "part 3 X", $"the typed letter went in ({TextOf(1)}), the replaced heading stays ({TextOf(3)})");
        FastDocViewEditResult second = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "replacePlain", Block = 0, Offset = 0,
            EndBlock = started.BlockCount - 1, EndOffset = int.MaxValue, Query = "X", Text = "Y" });
        Expect(Blocks(second) is { } s2 && s2.SequenceEqual(expected), $"a second Replace All tells the same blocks ({Blocks(second)?.Length ?? -1} numbers)");
        FastDocViewEditResult undoSecond = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo" });
        Expect(Blocks(undoSecond) is { } a && a.SequenceEqual(expected), $"its undo tells them ({Blocks(undoSecond)?.Length ?? -1} numbers)");
        FastDocViewEditResult undoTyping = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo" });
        Expect(Blocks(undoTyping) is null, "the typing step's undo tells no Replace All blocks (its own block is redrawn)");
        Expect(undoTyping.BlocksChanged is [{ First: 1, OldLast: 1, NewLast: 1, Renumbered: null, NotesFrom: null, RenumbersFrom: null, IsReadElsewhere: false, IsWhole: false }], $"it tells its own block, 1 ({undoTyping.BlocksChanged.Length} ranges)");
        FastDocViewEditResult undoFirst = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo" });
        Expect(Blocks(undoFirst) is { } b && b.SequenceEqual(expected), $"then the first Replace All's undo tells its blocks ({Blocks(undoFirst)?.Length ?? -1} numbers)");
        Expect(TextOf(1) == "line 1" && TextOf(3) == "part 3 ab" && TextOf(9) == "line 9 ab" && TextOf(4) == "line 4",
               $"after the last undo the texts are the file's ({TextOf(1)} | {TextOf(3)} | {TextOf(9)} | {TextOf(4)})");
        // a join says where the two paragraphs met: the other views' carets in the second one go there with their letters
        documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "split", Block = 30, Offset = 2 });
        FastDocViewEditResult met = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "join", Block = 30 });
        Expect(met is { CaretBlock: 30, CaretOffset: 2 }, $"a join tells where the paragraphs met ({met.CaretBlock}, {met.CaretOffset})");
        documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo", Steps = 2 });
        // an edit tells itself as its undo does: an Enter its two halves, what else reads otherwise beside them
        FastDocViewEditResult entered = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "split", Block = 7, Offset = 2 });
        Expect(entered.BlocksChanged is [{ First: 7, OldLast: 7, NewLast: 8, Renumbered: null, NotesFrom: null, RenumbersFrom: null, IsWhole: false }], $"an Enter tells its own blocks, 7 ({entered.BlocksChanged.Length} ranges)");
        FastDocViewEditResult joined = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "join", Block = 7 });
        Expect(joined.BlocksChanged is [{ First: 7, OldLast: 8, NewLast: 7, IsWhole: false }], $"and a join ({joined.BlocksChanged.Length} ranges)");
        // two Enters far from each other undone at once: each its own range, in the order undone
        foreach (int block in new[] { 20, 200 }) documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "split", Block = block, Offset = 2 });
        FastDocViewEditResult enters = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo", Steps = 2 });
        Expect(enters.BlockCount == 301 && enters.BlocksChanged is [{ First: 200, OldLast: 201, NewLast: 200 }, { First: 20, OldLast: 21, NewLast: 20 }],
               $"two Enters undone at once: two ranges ({string.Join(" ", enters.BlocksChanged.Select(one => $"{one.First}-{one.OldLast}>{one.NewLast}"))})");
        Expect(enters is { CaretBlock: 20, CaretOffset: 2 }, $"the caret is where the last one undone was ({enters.CaretBlock}, {enters.CaretOffset})");
        FastDocViewEditResult enterAgain = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "redo" });
        Expect(enterAgain is { CaretBlock: 21, CaretOffset: 0 }, $"redone, it is at the new paragraph's start ({enterAgain.CaretBlock}, {enterAgain.CaretOffset})");
        enters = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo" });
        // a deleted selection comes back selected, a Backspace's letter with a bare caret
        documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "replace", Block = 40, Offset = 1, EndBlock = 41, EndOffset = 3, Lines = [""], OfSelection = true });
        FastDocViewEditResult selected = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo" });
        Expect(selected is { SelectionStartBlock: 40, SelectionStartOffset: 1, CaretBlock: 41, CaretOffset: 3 },
               $"an undone deletion of a selection tells it ({selected.SelectionStartBlock}, {selected.SelectionStartOffset} - {selected.CaretBlock}, {selected.CaretOffset})");
        documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "text", Block = 40, Offset = 1, Length = 1, Text = "" });
        enters = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo" });
        Expect(enters is { SelectionStartBlock: null, CaretBlock: 40, CaretOffset: 2 }, $"a key's leaves a bare caret ({enters.SelectionStartBlock}, {enters.CaretBlock}, {enters.CaretOffset})");
        // a selection formatted: selected again when it is undone and when it is made again; at a caret, a bare caret
        foreach (FastDocViewEditArgs format in new[]
        {
            new FastDocViewEditArgs { Action = "format", Bold = true }, new FastDocViewEditArgs { Action = "paragraph", Alignment = "center" }, new FastDocViewEditArgs { Action = "style", StyleId = "Heading1" },
            new FastDocViewEditArgs { Action = "createStyle", StyleName = "Undo caret" }, new FastDocViewEditArgs { Action = "updateStyle", StyleId = "Heading1", Bold = true },
        })
        {
            (format.DocumentId, format.Block, format.Offset, format.EndBlock, format.EndOffset, format.OfSelection) = (opened.DocumentId, 40, 1, 41, 3, true);
            documents.Edit(format);
            foreach (string action in new[] { "undo", "redo", "undo" })
            {
                enters = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = action });
                Expect(enters is { SelectionStartBlock: 40, SelectionStartOffset: 1, CaretBlock: 41, CaretOffset: 3 },
                       $"{action} of \"{format.Action}\" over a selection tells it ({enters.SelectionStartBlock}, {enters.SelectionStartOffset} - {enters.CaretBlock}, {enters.CaretOffset})");
            }
        }
        documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "paragraph", Alignment = "center", Block = 40, Offset = 2, EndBlock = 40, EndOffset = 2 });
        enters = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo" });
        Expect(enters is { SelectionStartBlock: null, CaretBlock: 40, CaretOffset: 2 }, $"one at a caret leaves a bare caret ({enters.SelectionStartBlock}, {enters.CaretBlock}, {enters.CaretOffset})");
        // the version a blocks reply carries: raised by what changed the copy, the edit's own in its result, carried on by a save
        int Version() => documents.Blocks(opened.DocumentId, 0, 1).Version;
        FastDocViewEditResult Edited(string action, int block = 0) => documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = action, Block = block, Offset = 2 });
        int before = Version();
        Expect(before == enters.Version && before > 0 && opened.Version == 0, $"the blocks are of the last edit's version ({before}), an open copy's of 0 ({opened.Version})");
        Expect(Edited("split", 5).Version == before + 1 && Version() == before + 1, "an Enter raises it by one");
        Expect(Edited("undo").Version == before + 2 && Edited("redo").Version == before + 3 && Edited("undo").Version == before + 4, "an undo and a redo raise it too");
        Expect(Edited("flush").Version == before + 4 && Version() == before + 4, "a flush does not");
        while (Edited("undo").BlocksChanged.Length > 0) { }
        int emptied = Version();
        Expect(Edited("undo").Version == emptied && Version() == emptied, "nor an undo with nothing to undo");
        try { Edited("split", 100_000); Expect(false, "a split past the end is refused"); }
        catch (Exception exception) { Expect(Version() - emptied is 0 or 1, $"a split past the end fails, the version {emptied} -> {Version()} ({exception.GetType().Name})"); }
        // reads beside edits: each reply holds exactly the edits of its version (every Enter puts one more paragraph before the last one)
        int start = Version(), startCount = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "flush" }).BlockCount, wrongReplies = 0, replies = 0;
        Task editing = Task.Run(() => { for (int i = 0; i < 50; i++) Edited("split", 5); });
        while (!editing.IsCompleted)
        {
            FastDocViewBlocks read = documents.Blocks(opened.DocumentId, startCount - 10, 100);
            replies++;
            if (read.Blocks.Count != 10 + read.Version - start || read.BlockCount != startCount + read.Version - start) wrongReplies++;
        }
        editing.Wait();
        Expect(wrongReplies == 0 && Version() == start + 50, $"{replies} reads beside 50 Enters: each holds the edits of its version ({wrongReplies} do not)");
        int unsaved = Version();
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
            if (saved?.Summary is { } copy)
                Expect(copy.Version == unsaved + 1 && documents.Blocks(copy.DocumentId, 0, 1).Version == copy.Version, $"the saved file's copy goes on with the count ({unsaved + 1} -> {copy.Version})");
            // closed with an edit only in the journal: opened again it is version 0, and what "start" brings back is one change
            if (saved?.Summary is { } unclosed)
            {
                documents.Edit(new FastDocViewEditArgs { DocumentId = unclosed.DocumentId, Action = "start" });      // as the notebook does after a save: the journal goes on
                documents.Edit(new FastDocViewEditArgs { DocumentId = unclosed.DocumentId, Action = "split", Block = 1, Offset = 1 });
                documents.Edit(new FastDocViewEditArgs { DocumentId = unclosed.DocumentId, Action = "flush" });
                documents.Close(unclosed.DocumentId);
                FastDocViewSummary reopened = documents.Open(path);
                int asOpened = documents.Blocks(reopened.DocumentId, 0, 1).Version;
                FastDocViewEditResult replayed = documents.Edit(new FastDocViewEditArgs { DocumentId = reopened.DocumentId, Action = "start" });
                Expect(replayed.Recovered && reopened.Version == 0 && asOpened == 0 && replayed.Version == 1 && documents.Blocks(reopened.DocumentId, 0, 1).Version == 1,
                       $"edits brought back from the journal: recovered {replayed.Recovered}, version {asOpened} -> {replayed.Version}");
            }
        }
        Console.WriteLine(failures == 0 ? "Replace All undo / redo selftest: all ok" : $"Replace All undo / redo selftest: {failures} FAILED");
        return failures == 0 ? 0 : 1;
    }

    /// <summary>A .docx of <paramref name="body"/>'s paragraphs alone.</summary>
    private static void WriteDocx(string path, string body)
    {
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
    }

    /// <summary>
    ///   --fastdocview-save-as-undo-selftest: Save As goes on with its undo in the new file, whether the old one is closed first or not, and over a file that
    /// another copy had open; a file another program changed is told before an edit when nothing is unsaved, and left to the user when something is.
    /// </summary>
    public static int RunSaveAsUndoSelftest()
    {
        int failures = 0;
        void Expect(bool ok, string what)
        {
            if (!ok) failures++;
            Console.WriteLine((ok ? "  ok:   " : "  FAIL: ") + what);
        }
        string folder = Path.Combine(AppContext.BaseDirectory, "TestOutput", "save-as-undo");
        if (Directory.Exists(folder)) Directory.Delete(folder, recursive: true);
        Directory.CreateDirectory(folder);
        string path = Path.Combine(folder, "first.docx"), target = Path.Combine(folder, "second.docx");
        string Body(string word) => string.Concat(Enumerable.Range(0, 50).Select(i => $"<w:p><w:r><w:t>{word} {i}</w:t></w:r></w:p>"));
        WriteDocx(path, Body("line"));

        using var documents = new FastDocViewOpenDocuments();
        FastDocViewEditResult Edit(string id, string action, int block = 0, string? text = null) =>
            documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = action, Block = block, Text = text });
        string TextOf(string id, int block) => documents.ParagraphText(id, block).Text;
        bool IsChanged(Action action)
        {
            try { action(); return false; }
            catch (FastDocViewSourceChangedException) { return true; }
        }

        string first = documents.Open(path).DocumentId;
        Edit(first, "start");
        Edit(first, "text", 3, "saved ");
        first = documents.SaveEdits(new FastDocViewSaveEditsArgs { DocumentId = first }).Summary!.DocumentId;
        Edit(first, "start");
        Edit(first, "text", 7, "typed ");
        foreach (bool closesFirst in new[] { false, true })
        {
            string of = closesFirst ? "the old file closed first" : "the old file still open";
            FastDocViewSaveCopyResult copied = documents.SaveEditsAsCopy(new FastDocViewSaveCopyArgs { DocumentId = first, TargetPath = target });
            Expect(copied is { TextOnly: false, UndoDropped: false }, $"Save As, {of}: written with its undo");
            if (closesFirst) { Edit(first, "revert"); documents.Close(first); }
            string second = documents.Open(target).DocumentId;
            FastDocViewEditResult started = Edit(second, "start");
            Expect(started is { CanUndo: true, HasEdits: false }, $"{of}: the new file has nothing unsaved, and undo");
            Edit(second, "undo");
            Expect(TextOf(second, 7) == "line 7" && TextOf(second, 3) == "saved line 3", $"{of}: the last edit is undone in it ({TextOf(second, 7)})");
            Expect(!Edit(second, "undo").CanUndo && TextOf(second, 3) == "line 3", $"{of}: and the one before the old file's save ({TextOf(second, 3)})");
            if (!closesFirst) Expect(TextOf(first, 7) == "typed line 7" && Edit(first, "flush") is { HasEdits: true, CanUndo: true }, "the old file keeps its edits and undo");
            Edit(second, "revert");
            documents.Close(second);
        }

        // a reader tab has the target open when it is written over: its copy is told to be old when it is to be edited
        first = documents.Open(path).DocumentId;
        Edit(first, "start");
        Edit(first, "text", 9, "over ");
        string reader = documents.Open(target).DocumentId;
        documents.SaveEditsAsCopy(new FastDocViewSaveCopyArgs { DocumentId = first, TargetPath = target });
        Expect(IsChanged(() => Edit(reader, "start")), "a copy opened before the Save As over its file is told to be old");
        string again = documents.Open(target).DocumentId;
        Edit(again, "start");
        Edit(again, "undo");
        Expect(TextOf(again, 9) == "line 9", $"opened again, it goes on with the undo ({TextOf(again, 9)})");

        // changed by another program: with an edit unsaved it is the user's to decide, with none the copy is old
        WriteDocx(target + ".new", Body("other"));
        File.Move(target + ".new", target, overwrite: true);
        Expect(!IsChanged(() => Edit(again, "text", 1, "a ")) && Edit(again, "flush").HasEdits, "with an undo unsaved, the edit goes on");
        Expect(documents.SaveEdits(new FastDocViewSaveEditsArgs { DocumentId = again }).ChangedOutside, "and the save asks");
        Edit(again, "revert");
        documents.Close(again);
        again = documents.Open(target).DocumentId;
        Edit(again, "start");
        WriteDocx(target + ".new", Body("newer"));
        File.Move(target + ".new", target, overwrite: true);
        Expect(IsChanged(() => Edit(again, "text", 1, "a ")), "with nothing unsaved, an edit tells that the file is another now");
        again = documents.Open(target).DocumentId;
        FastDocViewEditResult anew = Edit(again, "start");
        Expect(anew is { Recovered: false, DroppedEdits: false, CanUndo: false } && TextOf(again, 1) == "newer 1", $"opened again: the file's text, no edits told of ({TextOf(again, 1)})");
        Edit(again, "revert");
        documents.Close(again);

        // changed by another program the moment it stands there: the undo is of the text written, not of this one
        FastDocViewOpenDocuments.SavedAsForTest = file => { WriteDocx(file + ".new", Body("others")); File.Move(file + ".new", file, overwrite: true); };
        try { documents.SaveEditsAsCopy(new FastDocViewSaveCopyArgs { DocumentId = first, TargetPath = target }); }
        finally { FastDocViewOpenDocuments.SavedAsForTest = null; }
        again = documents.Open(target).DocumentId;
        Expect(Edit(again, "start") is { CanUndo: false } && TextOf(again, 9) == "others 9", $"changed by another program right after a Save As: its text, with no undo ({TextOf(again, 9)})");
        Edit(again, "revert");
        documents.Close(again);

        // two files written, neither opened yet: the history held is the last one's
        string other = Path.Combine(folder, "third.docx");
        documents.SaveEditsAsCopy(new FastDocViewSaveCopyArgs { DocumentId = first, TargetPath = target });
        documents.SaveEditsAsCopy(new FastDocViewSaveCopyArgs { DocumentId = first, TargetPath = other });
        foreach ((string file, bool undoes) in new[] { (target, false), (other, true) })
        {
            again = documents.Open(file).DocumentId;
            Expect(Edit(again, "start").CanUndo == undoes, $"two Save As, then opened: {Path.GetFileName(file)} has {(undoes ? "its undo" : "none")}");
            Edit(again, "revert");
            documents.Close(again);
        }
        Edit(first, "revert");

        // a big document (its text is read from the file, over WordIndexPolicy.DefaultSidecarThresholdBytes), changed by another program with an edit unsaved: the edited paragraphs are saved beside it
        string big = Path.Combine(folder, "big.docx"), fill = new string('x', 10_000);
        string BigBody(string word) => string.Concat(Enumerable.Range(0, 1000).Select(i => $"<w:p><w:r><w:t>{word} {i} {fill}</w:t></w:r></w:p>"))
            + "<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w=\"3000\"/></w:tblGrid>" + string.Concat(Enumerable.Range(1, 3).Select(row => $"<w:tr><w:tc><w:p><w:r><w:t>cell {row}</w:t></w:r></w:p></w:tc></w:tr>")) + "</w:tbl><w:p/>";
        WriteDocx(big, BigBody("line"));
        string bigId = documents.Open(big).DocumentId;
        string? stamp = Edit(bigId, "start").FileStamp;
        documents.Close(bigId);
        bigId = documents.Open(big).DocumentId;
        Expect(stamp is not null && Edit(bigId, "start").FileStamp == stamp, "a file opened again as it was: the same file");
        Edit(bigId, "text", 7, "typed ");
        // only deleted: writes nothing into the body, and is as much an edit (a cell's too); one undone is none
        void Delete(int block, int offset, int length) => documents.Edit(new FastDocViewEditArgs { DocumentId = bigId, Action = "text", Block = block, Offset = offset, Length = length, Text = "" });
        Delete(9, 0, 5);
        Delete(11, 0, 5);
        Edit(bigId, "undo");
        Delete(1000, TextOf(bigId, 1000).IndexOf("cell 2", StringComparison.Ordinal), 5);
        WriteDocx(big + ".new", BigBody("other"));
        File.Move(big + ".new", big, overwrite: true);
        FastDocViewSaveCopyResult beside;
        try { beside = documents.SaveEditsAsCopy(new FastDocViewSaveCopyArgs { DocumentId = bigId }); }
        catch (Exception exception) { beside = new FastDocViewSaveCopyResult { Path = exception.GetType().Name }; }
        Expect(beside is { EditedTextOnly: true, TextOnly: false } && File.Exists(beside.Path), $"a big file changed outside: the edits are saved beside it ({Path.GetFileName(beside.Path)})");
        if (File.Exists(beside.Path))
        {
            string besideId = documents.Open(beside.Path).DocumentId;
            FastDocViewEditResult edited = Edit(besideId, "start");
            string texts = string.Join(" | ", Enumerable.Range(0, edited.BlockCount).Select(block => TextOf(besideId, block)).Select(text => text[..Math.Min(13, text.Length)]));
            Expect(texts == $"typed line 7  | 9 {fill[..11]} | 2", $"it holds the paragraph typed in, the one and the cell something was deleted in, no other ({texts})");
            Edit(besideId, "revert");
        }
        Edit(bigId, "revert");
        documents.Close(bigId);
        // nothing but a paragraph emptied: no text of it to save
        bigId = documents.Open(big).DocumentId;
        Edit(bigId, "start");
        Delete(9, 0, TextOf(bigId, 9).Length);
        WriteDocx(big + ".new", BigBody("again"));
        File.Move(big + ".new", big, overwrite: true);
        int files = Directory.GetFiles(folder).Length;
        beside = documents.SaveEditsAsCopy(new FastDocViewSaveCopyArgs { DocumentId = bigId });
        Expect(beside is { EditedTextOnly: true, NothingToKeep: true, Path: "" } && Directory.GetFiles(folder).Length == files, "only text deleted in it: told, and no empty file beside it");
        Edit(bigId, "revert");
        Console.WriteLine(failures == 0 ? "Save As undo selftest: all ok" : $"Save As undo selftest: {failures} FAILED");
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

        // undo / redo of an edit in place tell the blocks the edit changed; several steps at once: those of all
        FastDocViewEditArgs Replace(string query, string text) => new() { DocumentId = opened.DocumentId, Action = "replacePlain", Block = 0, Offset = 0,
            EndBlock = started.BlockCount - 1, EndOffset = int.MaxValue, Query = query, Text = text };
        FastDocViewEditResult replaced = documents.Edit(Replace(" ", "  "));
        if (Blocks(replaced) is { Length: > 0 } changed)
        {
            FastDocViewEditResult undone = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo" });
            Expect(Blocks(undone) is { } u && u.SequenceEqual(changed), $"one undo of a Replace All tells its {changed.Length / 2} block ranges");
            FastDocViewEditResult redone = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "redo" });
            Expect(Blocks(redone) is { } r && r.SequenceEqual(changed), "its redo tells them too");
            documents.Edit(Replace("  ", "   "));
            FastDocViewEditResult twoSteps = documents.Edit(new FastDocViewEditArgs { DocumentId = opened.DocumentId, Action = "undo", Steps = 2 });
            static IEnumerable<int> Each(int[] pairs) => Enumerable.Range(0, pairs.Length / 2).SelectMany(k => Enumerable.Range(pairs[2 * k], pairs[2 * k + 1] - pairs[2 * k] + 1));
            Expect(Blocks(twoSteps) is { } both && Each(both).SequenceEqual(Each(changed)), "two undo steps at once, both in place, tell the blocks of both");
        }
        else Expect(false, $"a Replace All of the spaces changed blocks in place (changed: {Blocks(replaced)?.Length ?? -1})");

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
