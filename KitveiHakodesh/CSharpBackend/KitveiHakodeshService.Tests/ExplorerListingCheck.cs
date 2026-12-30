using KitveiHakodesh.Core.LocalFiles.Explorer;

namespace KitveiHakodeshService.Tests;

/// <summary>What the file explorer page is told: folders, places, icons (--explorer-listing-selftest), on files of its own.</summary>
internal static class ExplorerListingCheck
{
    private static int _failures;
    private static void Check(bool ok, string name)
    {
        Console.WriteLine((ok ? "  PASS " : "  FAIL ") + name);
        if (!ok) _failures++;
    }

    public static int Run()
    {
        _failures = 0;
        string dir = Path.Combine(AppContext.BaseDirectory, "explorer-listing-check");
        if (Directory.Exists(dir)) Directory.Delete(dir, true);
        const string Hebrew = "\u05E1\u05E4\u05E8 & \u05E2\u05D5\u05D3.docx";
        foreach (string name in new[] { "folder10", "folder2" }) Directory.CreateDirectory(Path.Combine(dir, name));
        foreach (string name in new[] { Hebrew, "a.pdf", "b.pdf", "x.exe", "y.xml", "hidden.pdf" }) File.WriteAllText(Path.Combine(dir, name), "x");
        File.SetAttributes(Path.Combine(dir, "hidden.pdf"), FileAttributes.Hidden);

        var listing = ExplorerFolderListing.List(dir);
        Check(listing.Entries.Select(e => e.Name).SequenceEqual(new[] { "folder2", "folder10", "a.pdf", "b.pdf", Hebrew }), "folders first, natural order, exact names, hidden left out");
        Check(listing.OtherFiles == 2, "two unsupported files are counted, not listed");
        Check(listing.Entries.All(e => e.TypeName.Length > 0 && e.ModifiedMs > 0) && listing.Entries[2].Size == 1, "type, date and size");

        Check(ExplorerFolderListing.IsLeftOut(Environment.GetFolderPath(Environment.SpecialFolder.Windows)), "Windows left out");
        Check(ExplorerFolderListing.IsLeftOut(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles) + "\\"), "Program Files left out");
        Check(ExplorerFolderListing.IsLeftOut(Path.GetDirectoryName(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData))!), "AppData left out");
        string pictures = Environment.GetFolderPath(Environment.SpecialFolder.MyPictures), documents = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        Check((pictures.Length == 0 || ExplorerFolderListing.IsLeftOut(pictures)) && !ExplorerFolderListing.IsLeftOut(documents) && !ExplorerFolderListing.IsLeftOut(Path.Combine(dir, "Music")), "Pictures left out; Documents and a user's own Music folder shown");
        Check(!ExplorerFolderListing.IsLeftOut(Path.Combine(dir, "Windows")), "a user's folder named Windows is shown");

        string unused = Enumerable.Range('D', 23).Select(c => (char)c + @":\").First(d => !Directory.Exists(d));
        Check(ExplorerFolderListing.List(Path.Combine(dir, "gone")).Error == "notFound", "missing folder");
        Check(ExplorerFolderListing.List(unused + "x").Error == "unavailable", "missing drive");
        Check(ExplorerFolderListing.List("").Error == "notFound", "no path");
        Check(ExplorerFolderListing.NearestExisting(Path.Combine(dir, "x", "y")) == dir, "nearest parent");
        Check(ExplorerFolderListing.NearestExisting(unused + "x") == "", "no drive: This PC");

        var places = ExplorerOperations.ListPlaces().GetAwaiter().GetResult();
        Check(places.Any(p => p.Kind == "drive" && p.Name.Length > 0), "drives");
        Check(places.Any(p => p.Kind == "quick" && Directory.Exists(p.Path)), "quick access folders");

        (string Key, string? Png) Icon(string path, bool folder, int size) => ExplorerOperations.Icon(path, folder, size).GetAwaiter().GetResult();
        if (ShellFileInfo.OpensInOurApp(".pdf")) Check(Icon(Path.Combine(dir, "a.pdf"), false, 16).Png == null, "pdf opens in this app: the page's own icon");
        else foreach (int size in new[] { 16, 48 })
        {
            var png = Convert.FromBase64String(Icon(Path.Combine(dir, "a.pdf"), false, size).Png ?? "");
            Check(png.Length > 24 && png[1] == 'P' && png[2] == 'N' && png[3] == 'G' && png[19] == size, $"a pdf's icon at {size}");
        }
        Check(Icon(Path.Combine(dir, "a.pdf"), false, 16).Key == Icon(Path.Combine(dir, "b.pdf"), false, 16).Key, "one key per file type");
        Check(Icon(Path.Combine(dir, "folder2"), true, 16) is { Key: "folder", Png: not null }, "an ordinary folder");
        Check(Icon(Path.GetPathRoot(Environment.SystemDirectory)!, true, 16) is { Png: not null } drive && drive.Key.StartsWith("own:"), "a drive has its own icon");
        Check(Icon(Path.Combine(dir, "gone.pdf"), false, 16).Png == null, "a missing file: none, no error");

        Check(ShellFileInfo.IsOurProgram("C:\\x\\\u05DB\u05EA\u05D1\u05D9 \u05D4\u05E7\u05D5\u05D3\u05E9.exe") && !ShellFileInfo.IsOurProgram("C:\\x\\Acrobat.exe"), "our own program is known");

        // Doing: on this folder only.
        ExplorerAnswer Do(string kind, string folder, string text = "", int id = 0, bool flag = false, params string[] paths) =>
            ExplorerActions.Do(new ExplorerAction { Kind = kind, Folder = folder, Text = text, Id = id, Flag = flag, Paths = paths.ToList() }).GetAwaiter().GetResult();
        string In(params string[] names) => Path.Combine(new[] { dir }.Concat(names).ToArray());
        int version = Do("watch", dir).Version;
        var waiting = Task.Run(() => Do("watch", dir, id: version).Version);
        Check(Do("newFolder", dir, "new").Text == In("new") && Directory.Exists(In("new")), "new folder");
        Check(waiting.GetAwaiter().GetResult() > version, "the page is told of the change");
        Check(Do("newFolder", dir, "new").Text == In("new (2)"), "a taken name gets a number");
        Check(Do("rename", dir, "c & d.pdf", paths: In("b.pdf")).Ok && File.Exists(In("c & d.pdf")) && !File.Exists(In("b.pdf")), "rename");
        Check(Do("transfer", In("new"), flag: true, paths: In("a.pdf")).Ok && File.Exists(In("a.pdf")) && File.Exists(In("new", "a.pdf")), "copy into a folder");
        Check(Do("transfer", In("new"), paths: In("c & d.pdf")).Ok && !File.Exists(In("c & d.pdf")) && File.Exists(In("new", "c & d.pdf")), "move into a folder");
        Check(Do("holdsOther", dir, paths: In("new")).Text == "no", "a folder with nothing hidden from the page");
        Directory.CreateDirectory(In("new", "deep")); File.WriteAllText(In("new", "deep", "x.mp3"), "x");
        Check(Do("holdsOther", dir, paths: In("new")).Text == "yes", "a file the page does not show, deep inside");
        var menu = Do("menuOpen", dir, paths: In("a.pdf"));
        Check(menu.MenuId > 0 && menu.Items.Any(i => i.Verb == "copy"), "menu for the page");
        Check(Do("verb", dir, "link", paths: In("a.pdf")).Ok && Directory.GetFiles(dir, "*.lnk").Length == 1, "a command by its name");
        Check(Do("verb", dir, "no such", paths: In("a.pdf")).Text == "noCommand", "an unknown command says so");

        // Undo and redo, of files made here. What goes to the Recycle Bin comes back out of it.
        string Tree() => string.Join("|", Directory.GetFileSystemEntries(dir, "*", SearchOption.AllDirectories).Select(p => p.Substring(dir.Length + 1)).OrderBy(p => p, StringComparer.Ordinal));
        void Undone(string name, Action act)
        {
            string before = Tree();
            act();
            string after = Tree();
            string undo = Do("undo", "", flag: true).Text!, atUndo = Tree(), redo = Do("redo", "", flag: true).Text!, atRedo = Tree(), again = Do("undo", "", flag: true).Text!, atEnd = Tree();
            bool ok = after != before && undo + redo + again == "" && atUndo == before && atRedo == after && atEnd == before;
            Check(ok, "undo, redo, undo: " + name);
            if (!ok) Console.WriteLine($"    [{undo}/{redo}/{again}]\n    before {before}\n    after  {after}\n    undo   {atUndo}\n    redo   {atRedo}\n    undo   {atEnd}");
        }
        string elsewhere = Directory.CreateDirectory(In("elsewhere")).FullName;
        foreach (string name in new[] { "u1.txt", "u2.txt" }) File.WriteAllText(In(name), name);
        Undone("rename", () => Do("rename", dir, "U1.TXT", paths: In("u1.txt")));
        Undone("move of a folder and a file", () => Do("transfer", elsewhere, paths: new[] { In("new"), In("u1.txt") }));
        Undone("copy of a folder and a file", () => Do("transfer", elsewhere, flag: true, paths: new[] { In("new"), In("u1.txt") }));
        Undone("copy beside the original", () => Do("transfer", dir, flag: true, paths: In("u1.txt")));
        Undone("new folder", () => Do("newFolder", dir, "made"));
        Undone("delete of a folder and a file", () => Do("delete", dir, paths: new[] { In("new"), In("u1.txt") }));
        Check(File.ReadAllText(In("u1.txt")) == "u1.txt", "what came back is the same file");
        // The clipboard is the user's: not on their computer.
        if (Environment.GetEnvironmentVariable("GITHUB_ACTIONS") == "true")
        {
            Undone("copy and paste", () => { Do("verb", dir, "copy", paths: In("u1.txt")); Do("paste", elsewhere); });
            Undone("cut and paste", () => { Do("verb", dir, "cut", paths: In("u1.txt")); Do("paste", elsewhere); });
            Check(Do("paste", elsewhere).Text == "nothing", "cut files are pasted once");
        }
        else Console.WriteLine("  SKIP paste (CI only)");
        {
            int from = Do("watch", dir).Version;
            File.WriteAllText(In("came.pdf"), "xyz"); File.Move(In("u2.txt"), In("u2b.txt")); File.WriteAllText(In("song.mp3"), "x");
            Thread.Sleep(700);
            var told = Do("watch", dir, id: from);
            ExplorerChanged? Named(string name) => told.Names.Find(n => n.Name == name);
            Check(!told.IsWhole && told.Version != from && Named("came.pdf") is { Entry.Size: 3, CameOrWent: true } && Named("u2.txt") is { Entry: null, CameOrWent: true }
                && Named("u2b.txt")?.Entry != null && Named("song.mp3") is { Entry: null, IsOther: true } && Named("u1.txt") == null, "only the names that changed are told, as they are now");
            Check(Do("watch", dir, id: from - 1000).IsWhole, "a page that knows an older watch reads it all");
            File.Move(In("u2b.txt"), In("u2.txt")); File.Delete(In("came.pdf")); File.Delete(In("song.mp3"));
        }
        Do("newFolder", dir, "filled"); File.WriteAllText(In("filled", "x.mp3"), "x");
        Check(Do("undo", "").Text == "holdsOther" && Directory.Exists(In("filled")), "undo of a folder that since got a file not shown asks first");
        Check(Do("undo", "", flag: true).Ok && !Directory.Exists(In("filled")) && Do("redo", "").Ok && File.Exists(In("filled", "x.mp3")), "and does it when told; redo brings it back whole");
        bool Refused(Action act) { try { act(); return false; } catch (ArgumentException) { return true; } }
        // A drive letter that does not exist: the refusal comes before Windows is asked anything.
        Check(Refused(() => Do("rename", "", "x", paths: unused)), "a drive is not a file to rename");
        File.WriteAllText(In("elsewhere", "u1.txt"), "another");
        Check(Refused(() => Do("verb", elsewhere, "properties", paths: new[] { In("u1.txt"), In("u2.txt") })), "files of another folder are refused, not taken for this one's of the same name");
        var held = Task.Run(() => Do("watch", In("elsewhere"), id: Do("watch", In("elsewhere")).Version));
        Thread.Sleep(300);
        Check(Do("rename", dir, "moved", paths: In("elsewhere")).Ok && Directory.Exists(In("moved")), "a folder the page watches can be renamed");
        Do("undo", "");
        Do("rename", dir, "u3.txt", paths: In("u2.txt")); File.Delete(In("u3.txt"));
        Check(Do("undo", "").Text == "cannot", "undo of a file since deleted says so");
        Check(Do("transfer", dir, paths: In("u1.txt")).Ok && File.Exists(In("u1.txt")), "a move to where it is does nothing");

        for (int i = 0; i < 20 && Directory.Exists(dir); i++) try { Directory.Delete(dir, true); } catch (IOException) { Thread.Sleep(200); }
        Console.WriteLine(_failures == 0 ? "explorer listing selftest: PASS" : $"explorer listing selftest: {_failures} FAILED");
        return _failures;
    }
}
