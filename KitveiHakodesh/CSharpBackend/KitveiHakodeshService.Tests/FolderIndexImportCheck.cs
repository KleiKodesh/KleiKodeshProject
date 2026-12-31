using global::KitveiHakodesh.Core.UserSpace;
using global::KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// --folder-index-import-selftest: a folder index of another installation or computer copied here (issue #504).
///   1. everywhere: the paths in a copied index are moved to another folder and drive, its text and stamps stay, the original is not changed;
///   2. on Windows (the folder indexes keep Windows paths): the whole import - searched at once, only the changed file read again, refused
///      or replaced where the folder has an index, an older layout refused, nothing left behind.
/// </summary>
internal static class FolderIndexImportCheck
{
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    public static async Task<int> Run()
    {
        _failures = 0;
        string root = Path.Combine(AppContext.BaseDirectory, "folder-index-import-selftest-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            RunRelocate(root);
            if (OperatingSystem.IsWindows()) await RunImport(root);
            else Console.WriteLine("  NOT CHECKED here: the whole import (Windows paths)");
        }
        finally
        {
            UserSpaceFolderIndexPaths.TestIndexesRoot = null;
            try { Directory.Delete(root, true); } catch (IOException e) { Console.WriteLine("  left behind: " + e.Message); }
        }
        Console.WriteLine(_failures == 0 ? "folder index import selftest: PASS" : $"folder index import selftest: {_failures} FAILED");
        return _failures;
    }

    private static long Hits(UserSpaceIndex index, string word)
    {
        using var session = index.Index.Search(new global::KitveiHakodesh.Search.SearchOptions(FtsLib.Index.FtsQuerySyntax.Terms(word)));
        while (!session.IsComplete) session.Pull(long.MaxValue);
        return session.HitCount;
    }

    private static string Contents(string directory) => string.Join("\n", Directory.EnumerateFiles(directory, "*", SearchOption.AllDirectories)
        .Order(StringComparer.Ordinal).Select(f => Path.GetRelativePath(directory, f) + ":" + Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(f)))));

    private static void RunRelocate(string root)
    {
        global::KitveiHakodesh.Search.NativeAbi.UseMessagePack();
        string source = Path.Combine(root, "there", "abc"), copy = Path.Combine(root, "here");
        const string From = @"\\?\Volume{0a0a0a0a-0000-4000-8000-00000000000a}\my books", To = @"D:\Other ""ספרים""";
        using (UserSpaceIndex index = UserSpaceIndex.Create(UserSpaceFolderIndexPaths.EngineDirectory(source)))
        using (UserSpaceWriter writer = index.OpenWriter(0))
        {
            writer.PutDocument(From + @"\one.pdf", "10:1", [new UserDocumentLine("alphaword first", 1), new UserDocumentLine("second page", 2, reference: "one, page 2")], storeText: false);
            writer.PutDocument(From + @"\sub\ספר.txt", "20:2", [new UserDocumentLine("alphaword betaword")], storeText: false);
            writer.PutDocument(From + @"\gone.pdf", "30:3", [new UserDocumentLine("alphaword")], storeText: false);
            writer.Commit();
            writer.DeleteDocuments([From + @"\gone.pdf"]);
            writer.Commit();
        }
        new UserSpaceFolderIndexMeta { Folder = From, LastMountPath = @"E:\my books", LastPassUtcMs = 5 }.Write(source);
        string before = Contents(source);
        Check(UserSpaceFolderIndexImport.Search(Path.Combine(root, "there")).Select(f => f.Directory).SequenceEqual([source])
            && UserSpaceFolderIndexImport.Search(source).Count == 1, "found from the index's own folder and the one around it");
        string app = Path.Combine(root, "app", "KitveiHakodeshService", "UserSpaceIndexes", "abc");
        UserSpaceFolderIndexLocations.CopyDirectory(source, app);
        Check(UserSpaceFolderIndexImport.Search(Path.Combine(root, "app")).Count == 1, "found from the app's folder");

        UserSpaceFolderIndexLocations.CopyDirectory(source, copy);
        Check(UserSpaceFolderIndexImport.Relocate(copy, From, To), "the copy is made to fit the folder here");
        using (UserSpaceIndex index = UserSpaceIndex.Open(UserSpaceFolderIndexPaths.EngineDirectory(copy)))
        {
            string documents = string.Join(" | ", index.Documents().OrderBy(d => d.Stamp).Select(d => $"{d.Path} {d.Stamp} {d.Lines}"));
            string to = UserSpaceFolderIndexPaths.EngineForm(To);
            Check(documents == $"{to}/one.pdf 10:1 2 | {to}/sub/ספר.txt 20:2 1", $"its files are under the folder here, with their stamps ({documents})");
            Check(Hits(index, "alphaword") == 2 && Hits(index, "betaword") == 1, "its text is found as before");
            using (UserSpaceWriter writer = index.OpenWriter(0))
            {
                writer.PutDocument(To + @"\sub\ספר.txt", "21:3", [new UserDocumentLine("gammaword")], storeText: false);
                writer.Commit();
            }
            Check(index.Documents().Count == 2 && Hits(index, "betaword") == 0 && Hits(index, "gammaword") == 1, "a changed file replaces its old text");
        }
        Check(Contents(source) == before, "the original index is not changed");
        Check(UserSpaceFolderIndexImport.Moved("C:/books2/a", "C:/books", "D:/b") is null && UserSpaceFolderIndexImport.Moved("c:/Books/a", "C:/books", "D:/b") == "D:/b/a",
            "a folder whose name only begins the same is another folder");
    }

    private static async Task WaitReady(UserSpaceFolderIndexes indexes)
    {
        for (int i = 0; i < 600; i++)
        {
            UserSpaceFolderIndexStatus status = await indexes.StatusAsync();
            if (!indexes.IsBusy && status.Indexes.All(x => x.Phase is "ready" or "failed" && x.LastPassUtcMs > 0)) return;
            await Task.Delay(100);
        }
        Check(false, "the indexes were ready within a minute");
    }

    private static async Task<List<string>> Find(UserSpaceFolderIndexes indexes, string folder, string word)
    {
        var paths = new List<string>();
        await indexes.SearchAsync(new UserSpaceFolderIndexSearchOptions { Query = word }, [folder], frame =>
        {
            foreach (var chunk in frame.Chunks) paths.AddRange(chunk.Paths);
            return Task.CompletedTask;
        }, CancellationToken.None);
        return paths.Order(StringComparer.Ordinal).ToList();
    }

    private static async Task RunImport(string root)
    {
        string there = Path.Combine(root, "computer-a", "books"), here = Path.Combine(root, "computer-b", "library");
        string indexesThere = Path.Combine(root, "computer-a", "UserSpaceIndexes"), indexesHere = Path.Combine(root, "computer-b", "UserSpaceIndexes");
        Directory.CreateDirectory(Path.Combine(there, "sub"));
        foreach (string name in new[] { "one.txt", @"sub\two.txt", "three.txt" }) File.WriteAllText(Path.Combine(there, name), "alphaword in " + Path.GetFileName(name));
        UserSpaceFolderIndexPaths.TestIndexesRoot = indexesThere;
        using (var indexes = new UserSpaceFolderIndexes())
        {
            await indexes.AddFolderAsync(there);
            await WaitReady(indexes);
        }
        UserSpaceFolderIndexLocations.CopyDirectory(there, here);   // File.Copy keeps the write time
        File.WriteAllText(Path.Combine(here, "three.txt"), "betaword now");
        string before = Contents(indexesThere);

        UserSpaceFolderIndexPaths.TestIndexesRoot = indexesHere;
        using (var indexes = new UserSpaceFolderIndexes())
        {
            List<UserSpaceFolderIndexFound> found = (await indexes.FindImportableAsync(Path.Combine(root, "computer-a"))).Indexes;
            Check(found.Count == 1 && found[0].SizeBytes > 0 && UserSpaceFolderIndexLocations.SamePath(found[0].TargetFolder, there), "import: the other installation's index is found");
            string source = found[0].Directory;
            UserSpaceFolderIndexImportResult imported = await indexes.ImportAsync(source, here, replace: false);
            Check(imported.Outcome == UserSpaceFolderIndexImportResult.Imported, $"import: taken in ({imported.Outcome})");
            await WaitReady(indexes);
            UserSpaceFolderIndexState state = (await indexes.StatusAsync()).Indexes.Single();
            Check(state.FilesIndexed == 1 && state.Documents == 3, $"import: only the changed file was read ({state.FilesIndexed} of {state.Documents}) {state.Error}");
            Check((await Find(indexes, here, "alphaword")).SequenceEqual([Path.Combine(here, "one.txt"), Path.Combine(here, "sub", "two.txt")])
                && (await Find(indexes, here, "betaword")).SequenceEqual([Path.Combine(here, "three.txt")]), "import: every file is found as it is now");

            Check((await indexes.ImportAsync(source, here, replace: false)).Outcome == UserSpaceFolderIndexImportResult.Exists, "import: a folder with an index asks first");
            Check((await indexes.ImportAsync(source, Path.Combine(here, "sub"), replace: true)).Outcome == UserSpaceFolderIndexImportResult.Inside, "import: a folder inside an indexed one is refused");
            Check((await indexes.ImportAsync(source, here, replace: true)).Outcome == UserSpaceFolderIndexImportResult.Imported, "import: replaced when told to");
            Check((await Find(indexes, here, "alphaword")).Contains(Path.Combine(here, "one.txt")), "import: searched at once, under the folder here");
            await WaitReady(indexes);
            Check((await Find(indexes, here, "betaword")).Count == 1 && (await indexes.StatusAsync()).Indexes.Count == 1, "import: one index after the replacement, up to date");
            string again = "";
            try { await indexes.ImportAsync(source, Path.Combine(root, "computer-a"), replace: false); } catch (InvalidOperationException e) { again = e.Message; }
            Check(again.Length > 0, "import: the same documents in a second open index are refused");

            string older = Path.Combine(root, "older", "x");
            UserSpaceFolderIndexLocations.CopyDirectory(source, older);
            string schema = Path.Combine(UserSpaceFolderIndexPaths.EngineDirectory(older), "schema_spec.json");
            File.WriteAllText(schema, "{\"fields\":[{\"name\":\"other\"}]}");
            Check((await indexes.ImportAsync(older, here, replace: true)).Outcome == UserSpaceFolderIndexImportResult.OlderLayout, "import: an older layout is refused");
            Check((await Find(indexes, here, "betaword")).Count == 1, "import: and the index here stays in use");
        }
        Check(Directory.GetDirectories(indexesHere).Length == 1, "import: nothing is left beside the index");
        Check(Contents(indexesThere) == before, "import: the original is not changed");
        using (var indexes = new UserSpaceFolderIndexes())
        {
            await WaitReady(indexes);
            Check((await Find(indexes, here, "alphaword")).Count == 2, "import: found after a restart");
        }
    }
}
