using FastDocView.Docx;
using KitveiHakodesh.Core.FastDocView;
using KitveiHakodesh.Core.LocalFiles;
using KitveiHakodesh.Core.Notebooks;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// --notebook-set-aside-selftest: a notebook missing under its name because a save was cut short (its original lies beside: FastDocView's DocxSetAside)
/// is found, moved along with the others, not taken for deleted by the backup, and gone for good once deleted.
/// </summary>
public static class NotebookSetAsideCheck
{
    public static int Run()
    {
        int failures = 0;
        void Expect(bool ok, string what)
        {
            if (!ok) failures++;
            Console.WriteLine((ok ? "  ok:   " : "  FAIL: ") + what);
        }
        string root = Path.Combine(AppContext.BaseDirectory, "TestOutput", "notebook-set-aside");
        if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        string from = Path.Combine(root, "from"), to = Path.Combine(root, "to");
        Directory.CreateDirectory(from);
        Directory.CreateDirectory(to);
        NotebookFileResult Locate(string folder, string title, bool create) => NotebookFiles.Locate(new NotebookFileArgs { Folder = folder, CategoryPath = ["shelf"], Title = title, Create = create });
        // a notebook told from an empty new one by its length
        string Make(string title)
        {
            string path = Locate(from, title, create: true).Path;
            File.WriteAllText(path, "the words of " + title);
            return path;
        }
        // between the two moves of a save: the original aside, the new version not in yet
        static void CutShort(string path)
        {
            File.Move(path, DocxSetAside.OriginalPathFor(path));
            File.WriteAllText(Path.ChangeExtension(DocxSetAside.OriginalPathFor(path), ".test.tmp"), "new");
        }
        bool Holds(string path, string title) => File.Exists(path) && File.ReadAllText(path) == "the words of " + title;

        string one = Make("one"), two = Make("two"), three = Make("three"), four = Make("four"), kept = Make("kept");

        var target = new CountingTarget();
        var backup = new NotebookBackupRun(target, Path.Combine(root, "state.json"));
        NotebookBackupRunResult Pass() => backup.RunAsync(from, "pc", CancellationToken.None).GetAwaiter().GetResult();
        Expect(Pass().Uploaded == 5, "five notebooks backed up");
        CutShort(one);
        File.Move(two, DocxSetAside.NewPathFor(two));
        File.Delete(three);
        File.Move(four, DocxSetAside.OriginalPathFor(four));       // a save that finished, its original still beside; then the user deleted the notebook
        NotebookBackupRunResult pass = Pass();
        Expect(pass.MovedToDeleted == 2 && target.Moved.Order(StringComparer.Ordinal).SequenceEqual(["four.docx", "three.docx"]), "of four missing ones only the two deleted are taken for deleted: " + string.Join(", ", target.Moved));

        NotebookFileResult found = Locate(from, "one", create: true);
        Expect(found.Exists && Holds(one, "one"), "the missing notebook is found with its words, no empty one made");
        Expect(Pass() is { MovedToDeleted: 0, Uploaded: 0 }, "and its backup is still its own");

        Expect(!Locate(from, "four", create: false).Exists && DocxSetAside.KeptFilesOf(four) is [{ } older] && Holds(older, "four"), "deleted after a save that finished: it does not come back, its older version is kept");
        DocxSetAside.FilesOf(four).ToList().ForEach(File.Delete);
        File.Delete(DocxSetAside.OriginalPathFor(one).Replace(".fdvold", ".test.tmp"));

        // its new version taken by a cleaning program: nothing brings the notebook back, the version kept of it is told, once for ever
        string swept = Make("swept");
        File.Move(swept, DocxSetAside.OriginalPathFor(swept));
        string[] Told(params string[] told) => FastDocViewKeptVersions.Ask(new FastDocViewKeptVersionsArgs { Path = swept, Told = told }).Paths;
        bool isThere = Locate(from, "swept", create: false).Exists;
        string[] untold = Told();
        Expect(!isThere && untold is [{ } keptOne] && Path.GetExtension(keptOne) == ".docx" && Holds(keptOne, "swept"), "missing for good: the version kept of it is named for the user: " + string.Join(", ", untold.Select(Path.GetFileName)));
        Expect(Told().Length == 1, "until the user was told");
        Expect(Told(untold).Length == 0 && Told().Length == 0, "then never again");
        Expect(FastDocViewKeptVersions.Ask(new FastDocViewKeptVersionsArgs { Path = swept, WithTold = true }).Paths.SequenceEqual(untold), "asked for all of them it is named still");
        // the notebook is there again, and the folder moves: the kept version goes along with it, not as a notebook of its own
        File.WriteAllText(swept, "the words of swept");

        CutShort(one);
        NotebooksMoveResult moved = NotebookFiles.MoveTo(new NotebooksMoveArgs { From = from, To = to });
        Expect(moved.Skipped == 0 && !Directory.EnumerateFileSystemEntries(from).Any(), $"the notebooks folder moved, nothing left in the old one ({moved.Moved} moved, {moved.Skipped} left)");
        Expect(moved.Moved == 2 && DocxSetAside.KeptFilesOf(Path.Combine(to, "shelf", "swept.docx")).Length == 1, $"a kept version moved with its notebook, not counted as one ({moved.Moved})");
        foreach (string title in new[] { "one", "two", "kept" })
            Expect(Holds(Locate(to, title, create: true).Path, title), "found in the new folder with its words: " + title);

        if (OperatingSystem.IsWindows())        // deletion checks its folder the Windows way
            foreach (bool missing in new[] { false, true })
            {
                string gone = Path.Combine(to, "shelf", (missing ? "one" : "two") + ".docx"), aside = DocxSetAside.OriginalPathFor(gone);
                if (missing) CutShort(gone); else File.Copy(gone, aside);
                Expect(NotebookFileDeletion.Delete(to, gone, permanent: true) is null && !Locate(to, Path.GetFileNameWithoutExtension(gone), create: false).Exists && !File.Exists(aside),
                       $"deleted (missing under its name: {missing}): does not come back, its original is not under its own name any more");
            }
        if (OperatingSystem.IsWindows())
        {
            string binned = Locate(to, "binned", create: true).Path, words = "the version kept of it " + Guid.NewGuid();
            File.WriteAllText(DocxSetAside.OriginalPathFor(binned), words);
            DocxSetAside.PutBack(binned);
            string? answer = NotebookFileDeletion.Delete(to, binned, permanent: false);
            if (answer == NotebookFileDeletion.NoRecycleBin) Console.WriteLine("  not checked: this drive has no Recycle Bin");
            else
            {
                Expect(answer is null && !File.Exists(binned) && StillKept(binned, words), $"to the Recycle Bin: the version kept beside the notebook stays ({answer ?? "deleted"})");
            }
            string forGood = Locate(to, "for good", create: true).Path;
            File.WriteAllText(DocxSetAside.OriginalPathFor(forGood), words);
            DocxSetAside.PutBack(forGood);
            Expect(NotebookFileDeletion.Delete(to, forGood, permanent: true) is null && !File.Exists(forGood) && StillKept(forGood, words), "deleted for good: the version kept beside the notebook stays");
            static bool StillKept(string path, string words) => DocxSetAside.FilesOf(path) is [{ } kept] && DocxSetAside.IsKept(kept) && File.ReadAllText(kept) == words;
        }
        Expect(Holds(Path.Combine(to, "shelf", "kept.docx"), "kept"), "the other notebook untouched");
        Console.WriteLine(failures == 0 ? "ALL PASSED" : $"{failures} FAILURE(S)");
        return failures == 0 ? 0 : 1;
    }

    private sealed class CountingTarget : INotebookBackupTarget
    {
        private int _next;
        public readonly List<string> Moved = [];
        public Task<string> EnsureFolderAsync(string? parentId, string name, CancellationToken cancel) => Task.FromResult("folder" + ++_next);
        public Task<string> UploadNewAsync(string parentId, string name, string localPath, CancellationToken cancel) => Task.FromResult("file" + ++_next);
        public Task UpdateContentAsync(string fileId, string localPath, CancellationToken cancel) => Task.CompletedTask;
        public Task MoveAsync(string fileId, string newParentId, string newName, CancellationToken cancel) { Moved.Add(newName); return Task.CompletedTask; }
    }
}
