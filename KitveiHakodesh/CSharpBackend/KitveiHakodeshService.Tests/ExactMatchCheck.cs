using KitveiHakodesh.Core.SeforimDbCatalog;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Issue #440: prints each query's top catalog hits with their IsExact flag (the page pre-selects an
/// exact top hit, so Enter opens it). Runs on an existing index; builds nothing.
///
///   --exact-check &lt;seforim.db&gt; &lt;indexDir&gt; &lt;query&gt; [&lt;query&gt; ...]
/// </summary>
internal static class ExactMatchCheck
{
    public static int Run(string dbPath, string indexDir, string[] queries)
    {
        Console.OutputEncoding = System.Text.Encoding.UTF8;
        using var index = new CatalogTocIndex(indexDir, dbPath);
        if (!index.TryOpenActive())
        {
            // No index there yet: build one (a scratch folder, never the installed index).
            var sw = System.Diagnostics.Stopwatch.StartNew();
            index.BuildAndSwitch(CatalogTocIndex.ComputeDbHash(dbPath));
            Console.WriteLine($"built in {sw.Elapsed.TotalSeconds:F0} s");
            if (!index.TryOpenActive()) { Console.Error.WriteLine("no index at " + indexDir); return 2; }
        }
        foreach (var query in queries)
        {
            Console.WriteLine($"=== [{query}]");
            foreach (var h in index.Search(query).Take(3))
                Console.WriteLine($"  {(h.IsExact ? "EXACT" : "     ")}  {h.FullTocPath}");
        }
        return 0;
    }
}
