using System.Diagnostics;
using Rust = SeforimSearch.Engine;
using Port = KitveiHakodesh.Semantic.Pardes;

/// <summary>The C# Pardes reader (KitveiHakodesh.Semantic\Pardes) against the Rust one (engine pin) on the real
/// Pardes pack, in the same process: the same searches through both must give identical ids, groups, fields and
/// order, scores equal to the bit (both compute Lucene's float score the same way), and the same InfoJson.
/// Queries: the model's own query vectors (testdata\vectors.f32) and seeded random vectors; modes cover all
/// fields, one field, filters taking the HNSW walk, the exhaustive pass, empty, k 1 and k 2000.</summary>
internal static class KnnParityCheck
{
    public static int Run(string indexDir, string vectorsF32)
    {
        string[] fields = ["vec", "vec_base"];
        var sw = Stopwatch.StartNew();
        using var rust = Rust.VectorKnnIndex.Open(indexDir, fields, "line_id", "book_id");
        double rustOpen = sw.Elapsed.TotalMilliseconds;
        sw.Restart();
        using var port = Port.VectorKnnIndex.Open(indexDir, fields, "line_id", "book_id");
        double portOpen = sw.Elapsed.TotalMilliseconds;
        Console.WriteLine($"open: rust {rustOpen:F0} ms, c# {portOpen:F0} ms");
        int failures = 0;
        void Fail(string what) { failures++; if (failures <= 30) Console.WriteLine("FAIL " + what); }

        string ri = rust.InfoJson(), pi = port.InfoJson();
        Console.WriteLine("info: " + pi);
        if (ri != pi) Fail($"InfoJson differs: rust {ri}");
        sw.Restart(); long rb = rust.Prefetch(); double rp = sw.Elapsed.TotalMilliseconds;
        sw.Restart(); long pb = port.Prefetch(); double pp = sw.Elapsed.TotalMilliseconds;
        Console.WriteLine($"prefetch: rust {rb >> 20} MB {rp:F0} ms, c# {pb >> 20} MB {pp:F0} ms");
        if (rb != pb) Fail($"prefetch bytes differ: {rb} vs {pb}");

        int dims = port.Dims;
        var queries = new List<float[]>();
        float[] all = new float[new FileInfo(vectorsF32).Length / 4];
        Buffer.BlockCopy(File.ReadAllBytes(vectorsF32), 0, all, 0, all.Length * 4);
        for (int i = 0; i + dims <= all.Length; i += dims) queries.Add(all[i..(i + dims)]);
        var rnd = new Random(7);
        for (int i = 0; i < 20; i++)
            queries.Add(Enumerable.Range(0, dims).Select(_ => (float)(rnd.NextDouble() * 2 - 1)).ToArray());
        Console.WriteLine($"{queries.Count} queries, {dims} dims");

        // groups seen in the first query's hits: a small real filter
        var firstHits = rust.Search(queries[0], new Rust.KnnOptions { K = 30 }).Hits;
        long[] small = firstHits.Select(h => h.Group).Distinct().Take(3).ToArray();
        var modes = new (string Name, int K, int[]? Fields, long[]? Groups)[]
        {
            ("all", 150, null, null),
            ("vec", 150, [0], null),
            ("vec_base", 150, [1], null),
            ("large-filter", 150, null, Enumerable.Range(1, 9000).Where(i => i % 3 == 0).Select(i => (long)i).ToArray()),
            ("mid-filter", 150, null, Enumerable.Range(1, 300).Select(i => (long)i).ToArray()),
            ("small-filter", 150, null, small),
            ("no-groups", 150, null, []),
            ("k1", 1, null, null),
            ("k2000", 2000, null, null),
        };
        long compared = 0;
        foreach (var m in modes)
        {
            var rt = new List<double>(); var pt = new List<double>();
            bool shortSeen = false;
            for (int round = 0; round < 2; round++) // round 0 warms both (JIT, pages); round 1 is timed
            {
                foreach (float[] q in queries)
                {
                    sw.Restart();
                    var r = rust.Search(q, new Rust.KnnOptions { K = m.K, Fields = m.Fields, Groups = m.Groups });
                    double a = sw.Elapsed.TotalMilliseconds;
                    sw.Restart();
                    var p = port.Search(q, new Port.KnnOptions { K = m.K, Fields = m.Fields, Groups = m.Groups });
                    double b = sw.Elapsed.TotalMilliseconds;
                    if (round == 0) continue;
                    rt.Add(a); pt.Add(b);
                    shortSeen |= r.Short;
                    if (r.Short != p.Short) Fail($"{m.Name}: short {r.Short} vs {p.Short}");
                    if (r.Hits.Count != p.Hits.Count) { Fail($"{m.Name}: {r.Hits.Count} vs {p.Hits.Count} hits"); continue; }
                    for (int i = 0; i < r.Hits.Count; i++)
                    {
                        var x = r.Hits[i]; var y = p.Hits[i];
                        compared++;
                        if (x.Id != y.Id || x.Group != y.Group || x.Field != y.Field || BitConverter.SingleToInt32Bits(x.Score) != BitConverter.SingleToInt32Bits(y.Score))
                        {
                            Fail($"{m.Name} hit {i}: rust ({x.Id}, {x.Group}, {x.Field}, {x.Score:R}) c# ({y.Id}, {y.Group}, {y.Field}, {y.Score:R})");
                            break;
                        }
                    }
                }
            }
            rt.Sort(); pt.Sort();
            Console.WriteLine($"{m.Name,-13} rust median {rt[rt.Count / 2],7:F2} ms max {rt[^1],7:F2} | c# median {pt[pt.Count / 2],7:F2} ms max {pt[^1],7:F2}{(shortSeen ? " (short seen)" : "")}");
        }
        Console.WriteLine($"{compared} hits compared, {failures} failures");
        return failures == 0 && compared > 0 ? 0 : 1;
    }
}
