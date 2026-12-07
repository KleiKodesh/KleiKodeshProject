using System.Diagnostics;
using Lucene.Net.Index;
using SeforimSearch.Engine;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Catalog port: builds the catalog index (&lt;outDir&gt;/engine-&lt;tag&gt;, if missing)
/// and compares it with the Lucene golden index (&lt;outDir&gt;/index-&lt;luceneTag&gt;): document
/// count, and per text field every term with its document count (both dictionaries are in
/// UTF-8 byte order). Prints counts and the first differences only (no term text).
///
///   --catalog-engine-build &lt;outDir&gt; &lt;luceneTag&gt; &lt;tag&gt;
/// </summary>
internal static class CatalogEngineBuildCheck
{
    private static readonly string[] TextFields =
    [
        "fullTocPath", "catalogPath", "authors", "variantSkeleton", "bookTitleWords", "leafWords",
        "bookTitleJoined", "quotedAbbreviationKey", "categoryAncestor",
    ];

    public static int Run(string dbPath, string outDir, string luceneTag, string tag)
    {
        string luceneDir = Path.Combine(outDir, "index-" + luceneTag);
        string engineDir = Path.Combine(outDir, "engine-" + tag);
        Directory.CreateDirectory(engineDir);
        using (var catalog = new CatalogTocIndex(engineDir, dbPath))
        {
            if (catalog.ActiveHash is null)
            {
                var sw = Stopwatch.StartNew();
                int built = catalog.BuildAndSwitch(CatalogTocIndex.ComputeDbHash(dbPath));
                Console.WriteLine($"engine build: {built} docs in {sw.Elapsed.TotalMinutes:F2} min");
            }
        }

        int failures = 0;
        using var engine = DocumentsIndex.Open(engineDir);
        var info = engine.Info();
        using var dir = Lucene.Net.Store.FSDirectory.Open(luceneDir);
        using var reader = DirectoryReader.Open(dir);
        Console.WriteLine($"docs: lucene {reader.NumDocs}, engine {info.NumDocs}, payload {(info.Payload == CatalogTocIndex.ComputeDbHash(dbPath) ? "= db hash" : "WRONG")}");
        if (reader.NumDocs != info.NumDocs || info.Payload != CatalogTocIndex.ComputeDbHash(dbPath)) failures++;
        Console.WriteLine($"engine size: {DirSize(engineDir) / 1048576.0:F1} MB, lucene size: {DirSize(luceneDir) / 1048576.0:F1} MB");

        foreach (string field in TextFields)
        {
            var lucene = new List<KeyValuePair<string, long>>();
            var terms = MultiFields.GetTerms(reader, field);
            if (terms != null)
            {
                var te = terms.GetEnumerator();
                while (te.MoveNext()) lucene.Add(new(te.Term.Utf8ToString(), te.DocFreq));
            }
            var ours = engine.Terms(field);
            int diffs = 0, firstDiff = -1;
            int n = Math.Max(lucene.Count, ours.Length);
            for (int i = 0; i < n; i++)
            {
                bool same = i < lucene.Count && i < ours.Length
                    && string.Equals(lucene[i].Key, ours[i].Key, StringComparison.Ordinal) && lucene[i].Value == ours[i].Value;
                if (!same) { diffs++; if (firstDiff < 0) firstDiff = i; }
            }
            Console.WriteLine($"{field,-22} terms lucene {lucene.Count,9} engine {ours.Length,9} docfreq sum lucene {lucene.Sum(p => p.Value),11} engine {ours.Sum(p => p.Value),11} {(diffs == 0 ? "SAME" : $"DIFF {diffs} rows from #{firstDiff}")}");
            if (diffs > 0)
            {
                failures++;
                for (int i = firstDiff; i < Math.Min(n, firstDiff + 3); i++)
                    Console.WriteLine($"   #{i}: lucene {(i < lucene.Count ? Hex(lucene[i].Key) + "/" + lucene[i].Value : "-")} engine {(i < ours.Length ? Hex(ours[i].Key) + "/" + ours[i].Value : "-")}");
            }
        }
        Console.WriteLine(failures == 0 ? "PASS" : $"FAIL ({failures})");
        return failures == 0 ? 0 : 1;
    }

    private static string Hex(string s) => s.Length == 0 ? "<empty>" : string.Join(" ", s.Take(12).Select(c => ((int)c).ToString("X4")));

    private static long DirSize(string dir) => new DirectoryInfo(dir).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length);
}
