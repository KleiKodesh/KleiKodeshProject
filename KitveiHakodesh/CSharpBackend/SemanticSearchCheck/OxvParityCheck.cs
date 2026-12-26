using System.Diagnostics;
using System.Text;
using KitveiHakodesh.Semantic.Otzaria;

/// <summary>Part 3(a) of the C# port: Otzaria's vector set read and scanned by the C# port
/// (KitveiHakodesh.Semantic\Otzaria) against the engine's Rust reader and scan (oxv-ref, built from a fixed engine commit, see its Cargo.toml)
/// in the same run: the same text dump (set and segment info, every book's records and lines, sampled decoded
/// vectors as float bits, every scan's hits with keys, slots, windows, score bits and records, slot scores and the
/// weighed-beside path) must be identical byte for byte. Timings side by side. Temporary: goes with the Rust path.</summary>
static class OxvParityCheck
{
    static string Hex(OxvKey k) { Span<byte> b = stackalloc byte[16]; k.CopyTo(b); return Convert.ToHexStringLower(b); }
    static string Bits(float f) => BitConverter.SingleToUInt32Bits(f).ToString("x8");

    static void HitLine(StringBuilder o, VectorHit h)
    {
        o.Append($"{Hex(h.Key)} {h.Seg} {h.Slot} {h.Window} {Bits(h.Score)} {Bits(h.AppliedPenalty)} {Bits(h.WindowPenalty)} |");
        foreach (var r in h.Records) o.Append($" {r.Book}:{r.Hint}:{r.Window}:{(r.Anchor is { } a ? Hex(a) : "-")}");
        o.Append('\n');
    }

    /// <summary>Query vectors for the parity runs: the model's embeddings of queries.txt (modelDir "-": none) and 20
    /// seeded random unit vectors; graph: the ONNX file of an Otzaria model.</summary>
    public static int Queries(string modelDir, string graph, string queriesFile, int dims, string outFile)
    {
        var all = new List<float>();
        if (modelDir != "-")
        {
            using var model = KitveiHakodesh.Semantic.Query.QueryModel.Open(modelDir, graph == "-" ? null : graph);
            dims = model.Dimension;
            foreach (string q in File.ReadAllLines(queriesFile).Where(q => q.Trim().Length > 0).Take(20)) all.AddRange(model.Embed(q));
        }
        var rnd = new Random(11);
        for (int i = 0; i < 20; i++)
        {
            var v = Enumerable.Range(0, dims).Select(_ => (float)(rnd.NextDouble() * 2 - 1)).ToArray();
            float n = MathF.Sqrt(v.Sum(x => x * x));
            all.AddRange(v.Select(x => x / n));
        }
        var bytes = new byte[all.Count * 4];
        Buffer.BlockCopy(all.ToArray(), 0, bytes, 0, bytes.Length);
        File.WriteAllBytes(outFile, bytes);
        Console.WriteLine($"{all.Count / dims} query vectors of {dims} dims");
        return 0;
    }

    public static int Run(string dir, string queriesF32, string rustDump)
    {
        var sw = Stopwatch.StartNew();
        using var set = VectorSet.Open(dir);
        Console.WriteLine($"time open c# {sw.Elapsed.TotalMilliseconds:F1} ms");
        var o = new StringBuilder();
        var info = set.Info();
        o.Append($"set gen {info.Generation} recovered {(info.RecoveredFromPrevious ? "true" : "false")} dims {info.Dims} codec {info.Codec} libver {info.LibraryVersion} tag {info.LibraryReleaseTag} live {info.SlotsLive} dead {info.SlotsDead} books {info.Books} bytes {info.BytesOnDisk}\n");
        foreach (var s in info.Segments)
        {
            o.Append($"segment {s.File} {s.Kind} {s.FromLibraryVersion} {s.ToLibraryVersion} {s.Slots} {s.SlotsDead} {s.Foreign} {s.ForeignUnresolved} {s.Size}\n");
            using var file = Oxv.Open(Path.Combine(dir, s.File));
            var oi = file.Info();
            o.Append($"oxv {oi.Format} {oi.Kind} {oi.Dims} {oi.Codec} {oi.LibraryReleaseTag} {oi.FromLibraryVersion} {oi.ToLibraryVersion} {oi.Slots} {oi.Extras} {oi.Occurrences} {oi.Foreign} {oi.Tombstones}\n");
            foreach (var b in oi.Books) o.Append($"book {b.Name} {b.Records} {b.Lines}\n");
            uint n = file.SlotCount;
            var samples = new List<uint>();
            uint step = Math.Max(n / 200, 1);
            for (uint slot = 0; slot < n; slot += step) samples.Add(slot);
            if (n > 0) samples.Add(n - 1);
            foreach (uint slot in samples) o.Append($"vector {slot} {string.Concat(file.Vector(slot).Select(Bits))}\n");
        }
        var names = set.BookNames();
        names.Sort(Oxv.CompareOrdinalUtf8);
        var small = names.Take(3).ToHashSet(StringComparer.Ordinal);
        var mid = names.Where((_, i) => i % 50 == 0).ToHashSet(StringComparer.Ordinal);
        var bytes = File.ReadAllBytes(queriesF32);
        var floats = new float[bytes.Length / 4];
        Buffer.BlockCopy(bytes, 0, floats, 0, floats.Length * 4);
        int dims = set.Dims;
        var penalties = new ScanPenalties(0.04f, 0.04f);
        double total = 0, afterFirst = 0;
        int threadsDefault = Math.Clamp(Environment.ProcessorCount / 2, 1, 8);
        for (int qi = 0; qi * dims + dims <= floats.Length; qi++)
        {
            var q = floats.AsSpan(qi * dims, dims).ToArray();
            var modes = new (string Name, int K, HashSet<string>? Books, int Threads)[]
            {
                ("all", 150, null, 0), ("k1", 1, null, 0), ("k2000", 2000, null, 0), ("small", 150, small, 0), ("mid", 150, mid, 0), ("one-thread", 150, null, 1),
            };
            foreach (var m in modes)
            {
                int threads = m.Threads == 0 ? threadsDefault : m.Threads;
                var t = Stopwatch.StartNew();
                var hits = set.Scan(q, new ScanRequest(m.K, m.Books, threads), penalties);
                double ms = t.Elapsed.TotalMilliseconds;
                total += ms;
                if (qi > 0) afterFirst += ms;
                Console.WriteLine($"time query {qi} {m.Name} c# {ms:F2} ms");
                o.Append($"scan {qi} {m.Name} {hits.Count}\n");
                foreach (var h in hits) HitLine(o, h);
                if (m.Name == "all")
                {
                    var slots = hits.Take(50).Select(h => new SlotRef(h.Seg, h.Slot, h.Key)).ToList();
                    var scores = set.ScoreSlots([q], slots)[0];
                    o.Append("scores " + string.Join(' ', scores.Select(s => s is { } v ? Bits(v) : "-")) + "\n");
                    var also = hits.Skip(10).Take(40).Select(h => new SlotRef(h.Seg, h.Slot, h.Key)).ToList();
                    var merged = set.Scan(q, new ScanRequest(10, small, threads), penalties, also);
                    o.Append($"also {qi} {merged.Count}\n");
                    foreach (var h in merged) HitLine(o, h);
                }
            }
        }
        Console.WriteLine($"time scans total c# {total:F1} ms, after the first query {afterFirst:F1} ms");
        string mine = o.ToString();
        string theirs = File.ReadAllText(rustDump);
        if (mine == theirs)
        {
            Console.WriteLine($"identical: {mine.Split('\n').Length - 1} lines ({mine.Count(c => c == '|')} hits)");
            Console.WriteLine("ALL OK");
            return 0;
        }
        var a = mine.Split('\n');
        var b2 = theirs.Split('\n');
        int shown = 0;
        for (int i = 0; i < Math.Max(a.Length, b2.Length) && shown < 20; i++)
        {
            string x = i < a.Length ? a[i] : "<none>", y = i < b2.Length ? b2[i] : "<none>";
            if (x == y) continue;
            shown++;
            Console.WriteLine($"FAIL line {i + 1}:\n  rust {Trim(y)}\n  c#   {Trim(x)}");
        }
        File.WriteAllText(rustDump + ".cs.txt", mine);
        Console.WriteLine($"{a.Length} vs {b2.Length} lines; FAILED");
        return 1;
    }

    static string Trim(string s) => s.Length > 400 ? s[..400] + "..." : s;
}
