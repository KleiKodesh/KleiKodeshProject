using KitveiHakodesh.Core.FastDocView;
using KitveiHakodesh.Core.Notebooks;

namespace KitveiHakodeshService.Tests;

/// <summary>
///   --fastdocview-file-watch-selftest: fastDocViewWatch tells of a file another program changed (written in place, or replaced as Word does), of a small
///   document held in memory too; not of another file in the folder, of the same file written again, of one that is gone or still written, and not while there are unsaved edits.
/// </summary>
public static class FastDocViewFileWatchCheck
{
    public static int Run()
    {
        int failures = 0;
        void Expect(bool ok, string what)
        {
            if (!ok) failures++;
            Console.WriteLine((ok ? "  ok:   " : "  FAIL: ") + what);
        }
        string folder = Path.Combine(AppContext.BaseDirectory, "TestOutput", "fastdocview-file-watch");
        if (Directory.Exists(folder)) Directory.Delete(folder, recursive: true);
        Directory.CreateDirectory(folder);
        string At(string name) => Path.Combine(folder, name);
        void Write(string path, string text)
        {
            string made = At("~made.docx");
            File.Delete(made);
            NotebookTemplate.Write(made);
            using (var zip = System.IO.Compression.ZipFile.Open(made, System.IO.Compression.ZipArchiveMode.Update))
            {
                zip.GetEntry("word/document.xml")!.Delete();
                using var writer = new StreamWriter(zip.CreateEntry("word/document.xml").Open(), new System.Text.UTF8Encoding(false));
                writer.Write("<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>"
                    + $"<w:p><w:r><w:t>{text}</w:t></w:r></w:p><w:sectPr/></w:body></w:document>");
            }
            File.WriteAllBytes(path, File.ReadAllBytes(made));
        }
        using var documents = new FastDocViewOpenDocuments();
        // Told within `ms`; a question still waiting then is given up
        string stamp = "";
        bool Told(string id, int ms, Action? meanwhile = null, string? seen = null)
        {
            using var stop = new CancellationTokenSource();
            Task<FastDocViewWatchResult> asked = documents.WatchFile(id, seen, stop.Token);
            if (meanwhile is not null) { Thread.Sleep(700); if (asked.IsCompleted) Console.WriteLine("  (answered before the change)"); meanwhile(); }
            bool told = asked.Wait(ms) && asked.Result.Changed;
            if (told) stamp = asked.Result.Stamp;
            stop.Cancel();
            try { asked.Wait(5000); } catch (AggregateException) { }
            return told;
        }

        string text = At("book.txt");
        File.WriteAllText(text, "one");
        string id = documents.Open(text).DocumentId;
        Expect(!Told(id, 1500), "nothing changed: not told");
        Expect(!Told(id, 2000, () => File.WriteAllText(At("other.txt"), "x")), "another file in the folder: not told");
        Expect(Told(id, 5000, () => File.WriteAllText(text, "one and two")), "written in place: told");

        string notebook = At("notebook.docx");
        Write(notebook, "one");
        id = documents.Open(notebook).DocumentId;
        Expect(Told(id, 5000, () => { Write(At("~new.tmp"), "one two"); File.Move(At("~new.tmp"), notebook, overwrite: true); }), "a small document replaced as Word does: told");

        id = documents.Open(notebook).DocumentId;
        Expect(!Told(id, 1500), "opened again: quiet");
        byte[] same = File.ReadAllBytes(notebook);
        Write(notebook, "between two questions");
        Expect(Told(id, 5000), "changed between two questions: told");

        Expect(Told(id, 5000), "asked again (that answer was given up): told again");
        Expect(!Told(id, 1500, seen: stamp), "told already: quiet");
        Expect(Told(id, 5000, () => Write(notebook, "and changed once more"), stamp), "another change after it: told");
        var closing = documents.WatchFile(id, stamp);
        Thread.Sleep(700);
        documents.Close(id);
        Expect(closing.Wait(2000) && !closing.Result.Changed, "closed: who waits ends at once");

        id = documents.Open(notebook).DocumentId;
        Expect(!Told(id, 2000, () => File.Delete(notebook)), "gone: not told");
        File.WriteAllBytes(notebook, same);
        Expect(Told(id, 5000), "there again with another text: told");

        id = documents.Open(notebook).DocumentId;
        documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "start" });
        documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "text", Block = 0, Offset = 0, Length = 0, Text = "mine " });
        Expect(!Told(id, 2500, () => Write(notebook, "theirs, longer")), "unsaved edits: not told");
        documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "revert" });
        documents.Close(id);

        id = documents.Open(notebook).DocumentId;
        documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "start" });
        Expect(Told(id, 5000, () => Write(notebook, "theirs, longer still")), "edited here with nothing unsaved: told");
        bool isRefused = false;
        try { documents.EditHistory(new FastDocViewEditHistoryArgs { DocumentId = id }); } catch (FastDocViewSourceChangedException) { isRefused = true; }
        Expect(isRefused, "the notebook's own look at its copy says so too (it opens the file again)");

        Expect(Told("no such document", 5000), "a copy not known here: told");

        id = documents.Open(notebook).DocumentId;
        Expect(!Told(id, 1500), "watched");
        using (var writing = new FileStream(notebook, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            writing.SetLength(writing.Length + 1);
            writing.Flush(true);
            if (OperatingSystem.IsWindows()) Expect(!Told(id, 2000), "still written: not told");
        }
        Expect(Told(id, 5000), "written to its end: told");
        Console.WriteLine(failures == 0 ? "ALL PASSED" : $"{failures} FAILED");
        return failures == 0 ? 0 : 1;
    }
}
