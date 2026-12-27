using KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// Otzaria's vector sets of the earlier format, made tiny (TestData/semantic-pack/otzaria-old-set, see make_model.py there):
/// a library of nine lines, and beside it the model and the set of Meivin or Daas, laid out where Otzaria keeps them. Used
/// by --semantic-pack-selftest and by SemanticSearchCheck.
/// </summary>
internal static class OtzariaOldSet
{
    private static readonly string Data = Path.Combine(AppContext.BaseDirectory, "TestData", "semantic-pack");
    private static readonly string Sets = Path.Combine(Data, "otzaria-old-set");

    /// <summary>The library in <paramref name="booksDir"/> (Otzaria's <c>books</c> folder; the set goes beside that folder).</summary>
    public static string PutLibrary(string booksDir)
    {
        Directory.CreateDirectory(booksDir);
        string db = Path.Combine(booksDir, "seforim.db");
        File.Copy(Path.Combine(Sets, "library.db"), db);
        return db;
    }

    /// <summary>What Otzaria's own install leaves: the model's folder, the set's segment and generation, then the pointer to it.</summary>
    public static void Put(string db, OtzariaSemanticModel model)
    {
        string modelDir = OtzariaSemanticPack.ModelDir(db, model);
        Directory.CreateDirectory(modelDir);
        File.Copy(Path.Combine(Sets, "query.onnx"), Path.Combine(modelDir, model.GraphFileName), true);
        File.Copy(Path.Combine(Data, "pardes-model", "tokenizer.json"), Path.Combine(modelDir, "tokenizer.json"), true);
        File.WriteAllText(Path.Combine(modelDir, "model.json"), model.IdentityJson);

        string from = Path.Combine(Sets, model == OtzariaSemanticModel.Meivin ? "meivin" : "daas");
        string vectors = OtzariaSemanticPack.VectorsDir(db);
        foreach (string file in Directory.GetFiles(from, "*", SearchOption.AllDirectories)
                     .OrderBy(f => Path.GetFileName(f) == "CURRENT")) // the pointer last
        {
            string to = Path.Combine(vectors, Path.GetRelativePath(from, file));
            Directory.CreateDirectory(Path.GetDirectoryName(to)!);
            File.Copy(file, to, true);
        }
    }

    /// <summary>The library's lines: id, book, text.</summary>
    public static List<(long Id, long Book, string Text)> Lines(string db)
    {
        using var c = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={db};Mode=ReadOnly;Pooling=False");
        c.Open();
        using var q = c.CreateCommand();
        q.CommandText = "SELECT id, bookId, content FROM line ORDER BY id";
        using var r = q.ExecuteReader();
        var lines = new List<(long, long, string)>();
        while (r.Read()) lines.Add((r.GetInt64(0), r.GetInt64(1), r.GetString(2)));
        return lines;
    }
}
