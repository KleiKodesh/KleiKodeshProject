using KitveiHakodesh.Core.SemanticSearch;
using SeforimSearch.Engine;

/// <summary>
/// A Pardes pack installed by Pardes itself, unzipped in a folder as a library of another release would have it:
/// found and usable, the query vectors of its (joint) model as the reference's, hits close in meaning, and never
/// taken for a pack of ours. The mark of our own packs is then tried on it, and taken off again.
/// </summary>
internal static class PardesPackCheck
{
    public static int Run(string folder, string reference)
    {
        int failures = 0;
        void Check(bool ok, string what) { if (!ok) failures++; Console.WriteLine((ok ? "ok   " : "FAIL ") + what); }
        string db = Path.Combine(folder, "seforim.db"), release = Path.Combine(folder, "release_info.txt");
        string model = Path.Combine(folder, SemanticPackLocation.ModelDirName);

        File.WriteAllText(release, "20261012193827");
        Check(SemanticPackLocation.Find(db) is { Fits: true, SameRelease: true }, "usable on the library's own release");
        File.WriteAllText(release, "20270101000000");
        var pack = SemanticPackLocation.Find(db);
        Console.WriteLine($"pack {pack.Pack}, model {pack.ModelId}, vectors of {pack.PackLibrary}, problem: {pack.Problem}");
        Check(pack is { Fits: true, SameRelease: false, Source: "library" }, "usable on another release");

        Check(!SemanticSearchLibrary.CanRemove(db, pack) && !SemanticSearchLibrary.IsManaged(pack, folder), "Pardes's pack is not ours to update or remove");
        Check(SemanticSearchLibrary.DefaultFolderFor(db) == SemanticPackLocation.AppFolder, "our download goes beside the app, not over Pardes's pack");
        string info = Path.Combine(model, SemanticPackLocation.PackInfoName);
        byte[]? infoBytes = File.Exists(info) ? File.ReadAllBytes(info) : null;
        try
        {
            File.WriteAllText(info, "{\"pack\":7,\"library\":\"v3-20261012193827\"}");
            var ours = SemanticPackLocation.Find(db);
            Check(SemanticSearchLibrary.DefaultFolderFor(db) == folder && SemanticSearchLibrary.IsManaged(ours, folder), "a pack our earlier versions installed is still ours");
        }
        finally
        {
            if (infoBytes != null) File.WriteAllBytes(info, infoBytes); else File.Delete(info);
        }

        var packs = new[] { Release(8, "v3-20261012193827"), Release(7, "v4-20270101000000") };
        Check(SemanticPackReleases.NewestFor(packs, "20270101000000")?.Pack == 8, "the newest pack is offered on another release");
        packs = [Release(8, "v3-20261012193827"), Release(8, "v4-20270101000000")];
        Check(SemanticPackReleases.NewestFor(packs, "20261012193827")?.Library == "v3-20261012193827", "of one pack's builds, the library's own release");

        using var embedder = SemanticQueryEmbedder.Open(pack.ModelDir);
        using var index = VectorKnnIndex.Open(pack.IndexDir, ["vec", "vec_base"], "line_id", "book_id");
        using var doc = System.Text.Json.JsonDocument.Parse(File.ReadAllBytes(reference));
        double worst = 1, lowestTop = 1;
        int n = 0, sameTop = 0, common = 0;
        foreach (var e in doc.RootElement.EnumerateArray())
        {
            n++;
            string query = e.GetProperty("query").GetString()!;
            float[] want = e.GetProperty("vector").EnumerateArray().Select(x => x.GetSingle()).ToArray();
            float[] got = embedder.Embed(query);
            double cos = got.Zip(want, (a, b) => (double)a * b).Sum();
            if (cos < 0.99) Console.WriteLine($"  cosine {cos:F5}: {query}");
            worst = Math.Min(worst, cos);
            var hits = index.Search(got).Hits;
            var mine = hits.Take(10).Select(h => h.Id).ToList();
            var theirs = index.Search(want).Hits.Take(10).Select(h => h.Id).ToList();
            if (mine.SequenceEqual(theirs)) sameTop++;
            common += mine.Intersect(theirs).Count();
            lowestTop = Math.Min(lowestTop, hits.Count == 0 ? 0 : hits[0].Score);
        }
        Console.WriteLine($"{n} queries: worst cosine {worst:F6}, top 10 identical in {sameTop}, {common / (double)n:F2} of 10 in common, lowest best score {lowestTop:F3}");
        Check(n > 0 && worst >= 0.99, "query vectors as the reference's");
        Console.WriteLine(failures == 0 ? "ALL OK" : $"{failures} FAILED");
        return failures == 0 ? 0 : 1;
    }

    /// <summary>
    /// Another library is open while Pardes's pack lies in Pardes's own folder: the pack is found there, a whole
    /// search gives texts, a line the library no longer has is left out, and our own download is used once installed
    /// without touching a file of Pardes's.
    /// </summary>
    public static async Task<int> RunBeside(string pardesFolder, string db, string queriesFile)
    {
        int failures = 0;
        void Check(bool ok, string what) { if (!ok) failures++; Console.WriteLine((ok ? "ok   " : "FAIL ") + what); }
        string Files() => string.Join('\n', new DirectoryInfo(pardesFolder).EnumerateFiles("*", SearchOption.AllDirectories)
            .OrderBy(f => f.FullName, StringComparer.Ordinal).Select(f => $"{f.FullName} {f.Length} {f.LastWriteTimeUtc.Ticks}"));

        File.WriteAllText(Path.Combine(Path.GetDirectoryName(db)!, "release_info.txt"), "20270101000000"); // not the pack's release
        string before = Files();
        using var http = new HttpClient { Timeout = Timeout.InfiniteTimeSpan };
        using var library = new SemanticSearchLibrary(http, () => null);
        var status = library.Status(db);
        Console.WriteLine($"pack {status.Pack.Pack} from {status.Pack.Source}: {status.Pack.IndexDir}; problem: {status.Pack.Problem}");
        Check(status.Pack is { Fits: true, Source: "pardes", InstalledByApp: false } && !status.CanRemove, "Pardes's pack is found in Pardes's own folder");

        string query = File.ReadLines(queriesFile).First(q => q.Trim().Length > 0);
        var first = library.Search(db, new SemanticSearchRequest { Query = query });
        Console.WriteLine($"search: ready {first.Ready}, {first.Results.Count} results, {first.SnippetTexts.Count} texts, error: {first.Error}");
        Check(first.Ready && first.Results.Count > 0, "a search gives results");
        Check(first.Results.Count == first.Scores.Count && first.Results.All(r => first.SnippetTexts.Any(t => t.LineId == r.LineId)), "every result has its text and score");
        if (first.Results.Count == 0) return 1;

        long gone = first.Results[0].LineId;
        using (var connection = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={db};Foreign Keys=False;Pooling=False"))
        {
            connection.Open();
            using var command = connection.CreateCommand();
            command.CommandText = "DELETE FROM line WHERE id = $id";
            command.Parameters.AddWithValue("$id", gone);
            Check(command.ExecuteNonQuery() == 1, "a found line deleted from the library");
            // Newer schemas keep the text in a table of its own, which is what the app reads.
            command.CommandText = "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'line_content'";
            if (Convert.ToInt64(command.ExecuteScalar()) > 0)
            {
                command.CommandText = "DELETE FROM line_content WHERE id = $id";
                Check(command.ExecuteNonQuery() == 1, "its text deleted too");
            }
        }
        var second = library.Search(db, new SemanticSearchRequest { Query = query });
        Check(second.Results.Select(r => r.LineId).SequenceEqual(first.Results.Skip(1).Select(r => r.LineId)) && second.Scores.Count == second.Results.Count,
            "the deleted line is left out, the others stay in order");

        string phase = "";
        library.ProgressChanged += p => { if (p.Phase != phase) Console.WriteLine($"  {p.Phase} {p.Error}"); phase = p.Phase; };
        library.StartInstall(db);
        Check(library.Search(db, new SemanticSearchRequest { Query = query }).Ready, "Pardes's pack serves searches during our download");
        var limit = System.Diagnostics.Stopwatch.StartNew();
        while (library.Progress.Phase is not ("installed" or "staged" or "failed" or "none" or "uptodate" or "cancelled") && limit.Elapsed < TimeSpan.FromMinutes(40))
            await Task.Delay(1000);
        Check(library.Progress.Phase == "installed", "our own download is installed");
        status = library.Status(db);
        Console.WriteLine($"pack {status.Pack.Pack} from {status.Pack.Source}: {status.Pack.IndexDir}");
        Check(status.Pack is { Fits: true, InstalledByApp: true } && status.CanRemove && !status.UpdateAvailable, "our pack is the one in use, and ours to remove");
        Check(library.Search(db, new SemanticSearchRequest { Query = query }) is { Ready: true, Results.Count: > 0 }, "a search with our pack gives results");
        Check(library.Status(db).ModelAttribution == AttributionOf(status.Pack.ModelDir), "searches use our pack, not Pardes's, without a restart");
        library.Remove(db);
        Check(library.Status(db).Pack is { Fits: true, Source: "pardes" }, "after Remove, Pardes's pack is used again");
        Check(Files() == before, "no file of Pardes's changed");
        Console.WriteLine(failures == 0 ? "ALL OK" : $"{failures} FAILED");
        return failures == 0 ? 0 : 1;
    }

    private static string AttributionOf(string modelDir)
    {
        using var embedder = SemanticQueryEmbedder.Open(modelDir);
        return embedder.Attribution;
    }

    private static SemanticPackRelease Release(int pack, string library) =>
        new($"semantic-{pack}-{library}", pack, library, new("x", 1, "", null), new Dictionary<int, KitveiHakodesh.Core.SeforimLibraryDownload.SeforimLibraryReleaseAsset>());
}
