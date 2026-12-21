using System.Diagnostics;

/// <summary>
/// Part 1 of the C# port (KitveiHakodesh.Semantic): the same queries through the engine's Rust query model
/// (SeforimSearch.Engine.QueryModel, the app's path before part 5) and the C# one (KitveiHakodesh.Semantic.Query.QueryModel); token ids
/// must be identical, vectors identical within float tolerance, the same queries refused; timings side by side.
/// Temporary: goes with the Rust path when the app switches.
/// </summary>
static class QueryParityCheck
{
    // Edge cases beside queries.txt: tags, entities, white space, maqaf alone, Latin, a long text (truncation).
    private static readonly string[] Extra =
    [
        "<b>בראשית</b> ברא", "&amp; &#1488; &#x5D1; &nbsp;x", "  \u00A0שלום\u2003עולם  ", "־", "<i></i>", "", "   ",
        "Shabbat candles", "תפילין ש״ל ר׳", string.Join(' ', Enumerable.Repeat("והיה כי יבואו ימים רבים ושנים", 60)),
        "\uFB2A\uFB2Bשבת", "a\u05B8b\u0591c", "שבת\uD83D", "\uDC00x", "\uFFFEשבת", "שבת \uD83E\uDEE8 \u05D0\u05B8", "שבת\u200Dקודש\u200Cאחד", "\u0130STANBUL \u24B6\u2160",
    ];

    public static int Run(string modelDir, string graph, string queriesFile)
    {
        string? g = graph == "-" ? null : graph;
        var queries = File.ReadAllLines(queriesFile).Concat(Extra).ToList();
        var sw = Stopwatch.StartNew();
        SeforimSearch.Engine.QueryModel.InitRuntime(KitveiHakodesh.Core.Common.AppFileLocator.FindFile("onnxruntime.dll")
            ?? throw new FileNotFoundException("onnxruntime.dll beside the exe"));
        using var rust = SeforimSearch.Engine.QueryModel.Open(modelDir, g);
        double rustOpen = sw.Elapsed.TotalMilliseconds;
        sw.Restart();
        using var cs = KitveiHakodesh.Semantic.Query.QueryModel.Open(modelDir, g);
        double csOpen = sw.Elapsed.TotalMilliseconds;
        foreach (string tok in Directory.EnumerateFiles(modelDir, "tokenizer.json", SearchOption.AllDirectories))
        {
            using var doc = System.Text.Json.JsonDocument.Parse(File.ReadAllBytes(tok));
            string Part(string k) => doc.RootElement.TryGetProperty(k, out var v) ? v.GetRawText() : "none";
            Console.WriteLine($"{Path.GetRelativePath(modelDir, tok)}: normalizer {Part("normalizer")}; pre_tokenizer {Part("pre_tokenizer")}");
        }
        int failures = 0;
        double maxDiff = 0, minCos = 1, rustMs = 0, csMs = 0;
        if (rust.Dimension != cs.Dimension) { failures++; Console.WriteLine($"FAIL dimension {rust.Dimension} vs {cs.Dimension}"); }
        for (int i = 0; i < queries.Count; i++)
        {
            string q = queries[i];
            (long[]? ids, float[]? v, string? err) R()
            {
                try { var t = rust.QueryTokens(q); var s = Stopwatch.StartNew(); var v = rust.Embed(q); rustMs += s.Elapsed.TotalMilliseconds; return (t, v, null); }
                catch (Exception e) { return (null, null, e.Message); }
            }
            (long[]? ids, float[]? v, string? err) C()
            {
                try { var t = cs.QueryTokens(q); var s = Stopwatch.StartNew(); var v = cs.Embed(q); csMs += s.Elapsed.TotalMilliseconds; return (t, v, null); }
                catch (Exception e) { return (null, null, e.Message); }
            }
            var r = R();
            var c = C();
            if ((r.err == null) != (c.err == null))
            {
                failures++;
                Console.WriteLine($"FAIL query {i + 1}: rust {(r.err ?? "ok")}, c# {(c.err ?? "ok")}");
                continue;
            }
            if (r.err != null) { Console.WriteLine($"  query {i + 1} refused by both ({r.err} | {c.err})"); continue; }
            if (!r.ids!.SequenceEqual(c.ids!))
            {
                failures++;
                Console.WriteLine($"FAIL query {i + 1} token ids:\n  rust {string.Join(' ', r.ids!)}\n  c#   {string.Join(' ', c.ids!)}");
            }
            if (r.v!.Length != c.v!.Length) { failures++; Console.WriteLine($"FAIL query {i + 1}: {r.v.Length} vs {c.v.Length} floats"); continue; }
            double dot = 0, a = 0, b = 0;
            for (int k = 0; k < r.v.Length; k++)
            {
                maxDiff = Math.Max(maxDiff, Math.Abs(r.v[k] - c.v[k]));
                dot += r.v[k] * c.v[k]; a += r.v[k] * r.v[k]; b += c.v[k] * c.v[k];
            }
            minCos = Math.Min(minCos, a == 0 || b == 0 ? 0 : dot / Math.Sqrt(a * b));
        }
        Console.WriteLine($"query parity {Path.GetFileName(modelDir)} ({g ?? "pardes"}): {queries.Count} queries, max |diff| {maxDiff:E2}, min cosine {minCos:F7}");
        Console.WriteLine($"timing: open rust {rustOpen:F0} ms / c# {csOpen:F0} ms; embed rust {rustMs / queries.Count:F2} ms/query / c# {csMs / queries.Count:F2} ms/query");
        if (maxDiff > 1e-5) { failures++; Console.WriteLine("FAIL vectors differ"); }
        Console.WriteLine(failures == 0 ? "QUERY PARITY OK" : $"QUERY PARITY: {failures} FAILED");
        return failures == 0 ? 0 : 1;
    }
}
