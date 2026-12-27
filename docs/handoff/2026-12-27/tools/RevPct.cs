using System.Text.RegularExpressions;
namespace FastDocView.Tests;
internal static class RevPct
{
    public static void Run()
    {
        if (Environment.GetEnvironmentVariable("REV_BIG") is { } big)
        {
            string cd = Path.Combine(TestReport.OutputDirectory, "pct-cache2"); if (Directory.Exists(cd)) Directory.Delete(cd, true); Directory.CreateDirectory(cd);
            using var d = WordWindowedDocumentOpener.Open(big, new WordIndexPolicy { CacheDirectory = cd, IndexesOnDemand = true });
            foreach (string when in new[] { "at the open", "indexed" }) { foreach (var b in d.RenderBlocks(0, 5).Where(b => Sizes(b.Html).Count > 0)) Console.WriteLine($"BIG {when}: block {b.BlockIndex} provisional {b.IsProvisional} complete {d.IsIndexComplete}: {string.Join(" ", Sizes(b.Html).Take(4))}"); while (!d.IsIndexComplete) d.ScanAhead(5000); }
            return;
        }
        int files = 0, early = 0, final = 0;
        foreach (string f in Directory.EnumerateFiles(TestReport.DataDirectory, "*.*", SearchOption.AllDirectories).Where(f => Path.GetExtension(f).ToLowerInvariant() is ".docx" or ".rtf" or ".doc" or ".odt"))
        {
            try
            {
                if (new FileInfo(f).Length > 20_000_000) continue;
                string cache = Path.Combine(TestReport.OutputDirectory, "pct-cache"); if (Directory.Exists(cache)) Directory.Delete(cache, true); Directory.CreateDirectory(cache);
                using var a = WordWindowedDocumentOpener.Open(f, new WordIndexPolicy { CacheDirectory = cache, IndexesOnDemand = true });
                var first = a.RenderBlocks(0, 12).ToDictionary(b => b.BlockIndex, b => b.Html);
                using var c = WordWindowedDocumentOpener.Open(f, new WordIndexPolicy { ForcedMode = WordIndexMode.InMemory });
                files++;
                foreach (var b in c.RenderBlocks(0, 12))
                {
                    if (!first.TryGetValue(b.BlockIndex, out string? h) || h == b.Html) continue;
                    var x = Sizes(h); var y = Sizes(b.Html);
                    if (!x.SequenceEqual(y)) { early++; var again = a.RenderBlocks(b.BlockIndex, 1).FirstOrDefault()?.Html; Console.WriteLine($"EARLY {Path.GetRelativePath(TestReport.DataDirectory, f)} block {b.BlockIndex}: {string.Join(" ", x.Except(y).Take(3))} -> {string.Join(" ", y.Except(x).Take(3))}; asked again {(again == b.Html ? "right" : "the same wrong")}"); break; }
                }
            }
            catch (Exception) { final++; }
        }
        Console.WriteLine($"PCT files {files}, first draw another size {early}, not opened {final}");
    }
    static List<string> Sizes(string h) => Regex.Matches(h, @"width:[\d.]+pt;(?:min-)?height:[\d.]+pt").Select(m => m.Value).ToList();
}
