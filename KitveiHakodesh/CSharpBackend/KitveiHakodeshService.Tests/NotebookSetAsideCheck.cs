using FastDocView.Docx;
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
        static void CutShort(string path) => File.Move(path, DocxSetAside.OriginalPathFor(path));
        bool Holds(string path, string title) => File.Exists(path) && File.ReadAllText(path) == "the words of " + title;

        string one = Make("one"), two = Make("two"), three = Make("three"), kept = Make("kept");

        var target = new CountingTarget();
        var backup = new NotebookBackupRun(target, Path.Combine(root, "state.json"));
        NotebookBackupRunResult Pass() => backup.RunAsync(from, "pc", CancellationToken.None).GetAwaiter().GetResult();
        Expect(Pass().Uploaded == 4, "four notebooks backed up");
        CutShort(one);
        File.Move(two, DocxSetAside.NewPathFor(two));
        File.Delete(three);
        NotebookBackupRunResult pass = Pass();
        Expect(pass.MovedToDeleted == 1 && target.Moved.SequenceEqual(["three.docx"]), "of three missing ones only the deleted one is taken for deleted: " + string.Join(", ", target.Moved));

        NotebookFileResult found = Locate(from, "one", create: true);
        Expect(found.Exists && Holds(one, "one"), "the missing notebook is found with its words, no empty one made");
        Expect(Pass() is { MovedToDeleted: 0, Uploaded: 0 }, "and its backup is still its own");

        CutShort(one);
        NotebooksMoveResult moved = NotebookFiles.MoveTo(new NotebooksMoveArgs { From = from, To = to });
        Expect(moved.Skipped == 0 && !Directory.EnumerateFileSystemEntries(from).Any(), $"the notebooks folder moved, nothing left in the old one ({moved.Moved} moved, {moved.Skipped} left)");
        foreach (string title in new[] { "one", "two", "kept" })
            Expect(Holds(Locate(to, title, create: true).Path, title), "found in the new folder with its words: " + title);

        if (OperatingSystem.IsWindows())        // deletion checks its folder the Windows way
            foreach (bool missing in new[] { false, true })
            {
                string gone = Path.Combine(to, "shelf", (missing ? "one" : "two") + ".docx"), aside = DocxSetAside.OriginalPathFor(gone);
                if (missing) File.Move(gone, aside); else File.Copy(gone, aside);
                Expect(NotebookFileDeletion.Delete(to, gone, permanent: true) is null && !Locate(to, Path.GetFileNameWithoutExtension(gone), create: false).Exists && !File.Exists(aside),
                       $"deleted (missing under its name: {missing}): does not come back, nothing beside");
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
