using KitveiHakodesh.Core.FastDocView;
using KitveiHakodesh.Core.Notebooks;

namespace KitveiHakodeshService.Tests;

/// <summary>
///   --fastdocview-stop-selftest: what the page stops by its id (fastDocViewCancelOpen), at an expression whose one match never ends: a Replace All (refused as
///   "Stopped", nothing changed or to undo), a find step (it answers with what it has), either also when the stop comes first. A find step gives way
///   to a request for the paragraphs on the screen, and the document is searched and edited on after all of it.
/// </summary>
public static class FastDocViewStopCheck
{
    public static int Run()
    {
        int failures = 0;
        void Expect(bool ok, string what)
        {
            if (!ok) failures++;
            Console.WriteLine((ok ? "  ok:   " : "  FAIL: ") + what);
        }
        string folder = Path.Combine(AppContext.BaseDirectory, "TestOutput", "fastdocview-stop");
        if (Directory.Exists(folder)) Directory.Delete(folder, recursive: true);
        Directory.CreateDirectory(folder);
        string path = Path.Combine(folder, "notebook.docx");
        NotebookTemplate.Write(path);
        string[] texts = ["aab", new string('a', 60) + "!", "aab"];
        using (var zip = System.IO.Compression.ZipFile.Open(path, System.IO.Compression.ZipArchiveMode.Update))
        {
            zip.GetEntry("word/document.xml")!.Delete();
            using var writer = new StreamWriter(zip.CreateEntry("word/document.xml").Open(), new System.Text.UTF8Encoding(false));
            writer.Write("<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>"
                + string.Concat(texts.Select(text => $"<w:p><w:r><w:t>{text}</w:t></w:r></w:p>")) + "<w:sectPr/></w:body></w:document>");
        }

        using var documents = new FastDocViewOpenDocuments();
        string id = documents.Open(path).DocumentId;
        documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "start" });
        // (a reference, and a digit that is no fixed text: nothing tells the engine early that there is no match)
        const string endless = @"(a+)+\d\1|aab";
        FastDocViewEditResult Replace(string query, string text, string? stopId) => documents.Edit(new FastDocViewEditArgs
        {
            DocumentId = id, Action = "replacePlain", Block = 0, Offset = 0, EndBlock = 2, EndOffset = int.MaxValue, Query = query, IsRegex = true, MatchCase = true, Text = text, StopId = stopId,
        });
        FastDocViewPlainMatches Find(string query, string? stopId, int fromBlock = 0) => documents.FindPlain(new FastDocViewFindPlainArgs
        {
            DocumentId = id, Query = query, IsRegex = true, MatchCase = true, FromBlock = fromBlock, EndBlock = 2, EndOffset = int.MaxValue, Limit = 100, StopId = stopId,
        });
        string[] Texts() => [.. documents.FindTexts(new FastDocViewFindTextsArgs { DocumentId = id, FromBlock = 0, MaxBlocks = 3 }).Texts.Select(text => text ?? "")];
        var watch = new System.Diagnostics.Stopwatch();
        long Took(Action stop, Task work)
        {
            Thread.Sleep(2500);      // in the engine's second look at the match, which ends 3.5 s later: who waited for it would be told only then
            Expect(!work.IsCompleted, "it is at the match without an end");
            watch.Restart();
            stop();
            try { work.Wait(10_000); } catch (AggregateException) { }      // looked at by the caller
            return work.IsCompleted ? watch.ElapsedMilliseconds : -1;
        }

        foreach (bool isEarly in new[] { false, true })
        {
            string when = isEarly ? "before it began" : "at work", stopId = $"replace {isEarly}";
            if (isEarly) documents.CancelOpen(stopId);
            Task<FastDocViewEditResult> replacing = Task.Run(() => Replace(endless, "X", stopId));
            long took = isEarly ? (Task.WhenAny(replacing).Wait(10_000) ? 0 : -1) : Took(() => documents.CancelOpen(stopId), replacing);
            var refused = replacing.IsFaulted ? replacing.Exception!.InnerException as FastDocViewEditRefusedException : null;
            Expect(took is >= 0 and < 3000 && (string?)refused?.ErrorData["reason"] == "Stopped", $"a Replace All stopped {when}: {refused?.ErrorData["reason"] ?? "not refused"}, {took} ms after");
            FastDocViewEditResult undone = documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "undo" });
            Expect(Texts().SequenceEqual(texts) && undone is { CanUndo: false, CanRedo: false, HasEdits: false }, "nothing changed, nothing to undo");
        }
        // from the paragraph itself: a step always begins its first one, but another not once its 50 ms are over, as when the threads left behind above keep it waiting for its own
        foreach (bool isEarly in new[] { false, true })
        {
            string when = isEarly ? "before it began" : "at work", stopId = $"find {isEarly}";
            if (isEarly) documents.CancelOpen(stopId);
            Task<FastDocViewPlainMatches> finding = Task.Run(() => Find(endless, stopId, 1));
            long took = isEarly ? (finding.Wait(10_000) ? 0 : -1) : Took(() => documents.CancelOpen(stopId), finding);
            Expect(took is >= 0 and < 3000 && finding.Result is { Places.Length: 0, NextBlock: 1, Refused: null },
                $"a find step stopped {when}: {(finding.IsCompleted ? $"on from block {finding.Result.NextBlock}" : "still at work")}, {took} ms after");
        }
        {
            Task<FastDocViewPlainMatches> finding = Task.Run(() => Find(endless, null, 1));
            long took = Took(() => Expect(documents.Blocks(id, 0, 3).Blocks.Count == 3, "the paragraphs on the screen are given while an endless find runs"), finding);
            Expect(took is >= 0 and < 3000 && finding.Result.NextBlock == 1, $"the find step gave way, {took} ms after");
        }
        // step by step, as the page asks: one may end after its 50 ms with a part of them
        var found = new List<int>();
        int steps = 0;
        watch.Restart();
        for (int next = 0; next >= 0 && steps < 20; steps++)
        {
            FastDocViewPlainMatches step = Find("a+b", null, next);
            found.AddRange(step.Places);
            next = step.NextBlock;
        }
        Expect(found.SequenceEqual([0, 0, 2, 0]) && watch.ElapsedMilliseconds < 5000, $"the next expression finds its matches: {found.Count / 2} in {steps} step(s), {watch.ElapsedMilliseconds} ms");
        Expect(Replace("a(a)b", "$1", "next").Replaced == 2 && Texts().SequenceEqual(["a", texts[1], "a"]), "and is replaced");
        documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "revert" });      // the journal goes too
        Console.WriteLine(failures == 0 ? "ALL PASSED" : $"{failures} FAILURE(S)");
        return failures == 0 ? 0 : 1;
    }
}
