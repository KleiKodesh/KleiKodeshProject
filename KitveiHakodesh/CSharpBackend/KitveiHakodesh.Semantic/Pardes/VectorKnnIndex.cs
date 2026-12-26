using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.CompilerServices;
using System.Runtime.Intrinsics;
using System.Runtime.Intrinsics.X86;
using System.Text;
using System.Threading;

namespace KitveiHakodesh.Semantic.Pardes;

/// <summary>One k-NN hit: the vector's id and group (stored long fields), Lucene's score <c>(1 + cos) / 2</c> and
/// the index of the field it was found in.</summary>
public sealed class KnnHit
{
    public long Id { get; set; }
    public long Group { get; set; }
    public float Score { get; set; }
    public int Field { get; set; }
}

/// <summary>The result of <see cref="VectorKnnIndex.Search"/>.</summary>
public sealed class KnnResult
{
    public List<KnnHit> Hits { get; set; } = new List<KnnHit>();
    /// <summary>A field's graph walk came back with fewer than k.</summary>
    public bool Short { get; set; }
}

/// <summary>Options of <see cref="VectorKnnIndex.Search"/> (Pardes's defaults).</summary>
public sealed class KnnOptions
{
    public int K { get; set; } = 150;
    /// <summary>Field indexes (order given to Open); null or empty = all.</summary>
    public IReadOnlyList<int>? Fields { get; set; }
    /// <summary>Only these groups (e.g. book ids); null = all, empty = none.</summary>
    public IReadOnlyCollection<long>? Groups { get; set; }
    public int ExactLimit { get; set; } = 100_000;
    public int ExactShare { get; set; } = 8;
}

/// <summary>A Lucene index of int8 vectors (Pardes's <c>pardes.vec.lucene</c>) searched as Lucene 10.5 searches it:
/// the C# port of the engine's <c>seforim-vectors/src/lucene.rs</c> + <c>lucene/hnsw.rs</c> (the same API shape as
/// the engine binding's former <c>SeforimSearch.Engine.VectorKnnIndex</c>, removed in engine 3b4b27e; the same results). The vector and graph files are memory-mapped:
/// a search reads only the pages it visits; the small per-document id / group arrays are read once at Open, as
/// the Rust reader does. Read-only; thread-safe.</summary>
public sealed unsafe class VectorKnnIndex : IDisposable
{
    private sealed class Field
    {
        public string Name = "";
        public MappedFile Data = null!;
        public long Offset;
        public LuceneSimilarity Similarity;
        public long[] Ids = Array.Empty<long>();
        public long[] Groups = Array.Empty<long>();
        public uint[] Docs = Array.Empty<uint>();
        public Dictionary<long, List<uint>> ByGroup = new();
        public HnswGraph? Graph;
        public MappedFile? Vex;
    }

    private readonly Dictionary<long, int> _docsPerGroup;
    private readonly int _dims;
    private readonly Field[] _fields;
    private readonly uint _documents;
    private readonly (string Key, string Value)[] _userData;
    private readonly List<MappedFile> _maps;

    private VectorKnnIndex(Dictionary<long, int> docsPerGroup, int dims, Field[] fields, uint documents, (string, string)[] userData, List<MappedFile> maps)
    {
        _docsPerGroup = docsPerGroup; _dims = dims; _fields = fields; _documents = documents; _userData = userData; _maps = maps;
    }

    public int Dims => _dims;

    /// <summary>Opens the index in <paramref name="directory"/>: <paramref name="vectorFields"/> are searched,
    /// <paramref name="idField"/> and <paramref name="groupField"/> are long stored fields read for every document.</summary>
    public static VectorKnnIndex Open(string directory, IReadOnlyList<string> vectorFields, string idField, string groupField)
    {
        if (directory == null) throw new ArgumentNullException(nameof(directory));
        if (vectorFields == null) throw new ArgumentNullException(nameof(vectorFields));
        if (idField == null) throw new ArgumentNullException(nameof(idField));
        if (groupField == null) throw new ArgumentNullException(nameof(groupField));
        var maps = new List<MappedFile>();
        try { return OpenCore(directory, vectorFields, idField, groupField, maps); }
        catch { foreach (var m in maps) m.Dispose(); throw; }
    }

    private static VectorKnnIndex OpenCore(string dir, IReadOnlyList<string> vectorFields, string idField, string groupField, List<MappedFile> maps)
    {
        var commit = LuceneSegment.ReadCommit(dir);
        uint documents = LuceneSegment.ReadMaxDoc(dir, commit);
        var names = LuceneSegment.ReadFieldNames(dir, commit);
        uint? NumberOf(string name) { foreach (var kv in names) if (kv.Value == name) return kv.Key; return null; }
        uint idNo = NumberOf(idField) ?? throw new LuceneFormatException($"no field {idField}");
        uint groupNo = NumberOf(groupField) ?? throw new LuceneFormatException($"no field {groupField}");
        long[][] stored = LuceneSegment.ReadStoredLongs(dir, commit, documents, new[] { idNo, groupNo });

        string prefix = commit.Segment + "_";
        var found = new Dictionary<string, (FlatFieldEntry, MappedFile)>();
        var graphsByNumber = new Dictionary<uint, (HnswGraph, MappedFile)>();
        foreach (string path in Directory.EnumerateFileSystemEntries(dir))
        {
            string name = Path.GetFileName(path);
            if (!name.EndsWith(".vemf", StringComparison.Ordinal)) continue;
            string stem = name.Substring(0, name.Length - ".vemf".Length);
            if (!stem.StartsWith(prefix, StringComparison.Ordinal)) continue;
            string suffix = stem.Substring(prefix.Length);
            byte[] meta = LuceneSegment.ReadSmall(Path.Combine(dir, name));
            var data = new MappedFile(Path.Combine(dir, stem + ".vec"));
            maps.Add(data);
            LuceneIn.CheckFooter(data.Ptr, data.Length, false);
            new LuceneIn(data.Ptr, data.Length).IndexHeader("Lucene99FlatVectorsFormatData", 0, 0, commit.Id, suffix);
            string vem = Path.Combine(dir, stem + ".vem");
            if (File.Exists(vem))
            {
                var (graphs, version) = HnswGraph.ReadMeta(LuceneSegment.ReadSmall(vem), suffix, commit.Id);
                var vex = new MappedFile(Path.Combine(dir, stem + ".vex"));
                maps.Add(vex);
                LuceneIn.CheckFooter(vex.Ptr, vex.Length, false);
                new LuceneIn(vex.Ptr, vex.Length).IndexHeader("Lucene99HnswVectorsFormatIndex", version, version, commit.Id, suffix);
                foreach (var g in graphs) graphsByNumber[g.Number] = (g.Graph, vex);
            }
            foreach (var f in LuceneSegment.ReadVectorMeta(meta, suffix, commit))
                if (names.TryGetValue(f.Number, out string? n)) found[n] = (f, data);
        }
        var fields = new List<Field>();
        int dims = 0;
        foreach (string name in vectorFields)
        {
            if (!found.Remove(name, out var fd)) throw new LuceneFormatException($"no byte vector field {name}");
            var (f, data) = fd;
            if (dims != 0 && f.Dims != dims) throw new LuceneFormatException("vector fields of different dimensions");
            dims = f.Dims;
            long len = (long)f.Size * f.Dims;
            if (f.DataOffset < 0 || f.DataOffset > data.Length - len) throw new LuceneFormatException("vector data out of range");
            uint[] docs = LuceneSegment.OrdToDoc(data, f, documents);
            var ids = new long[docs.Length];
            var groups = new long[docs.Length];
            for (int i = 0; i < docs.Length; i++) { ids[i] = stored[0][docs[i]]; groups[i] = stored[1][docs[i]]; }
            if (Array.IndexOf(ids, long.MinValue) >= 0) throw new LuceneFormatException($"a vector without {idField}");
            var byGroup = new Dictionary<long, List<uint>>();
            for (int ord = 0; ord < groups.Length; ord++)
            {
                if (!byGroup.TryGetValue(groups[ord], out var list)) byGroup[groups[ord]] = list = new List<uint>();
                list.Add((uint)ord);
            }
            HnswGraph? graph = null; MappedFile? vexOf = null;
            if (graphsByNumber.Remove(f.Number, out var g))
            {
                if (g.Item1.Size != docs.Length) throw new LuceneFormatException($"graph of {name} does not match its vectors");
                graph = g.Item1; vexOf = g.Item2;
            }
            fields.Add(new Field
            {
                Name = name, Data = data, Offset = f.DataOffset, Similarity = f.Similarity,
                Ids = ids, Groups = groups, Docs = docs, ByGroup = byGroup, Graph = graph, Vex = vexOf,
            });
        }
        if (dims == 0) throw new LuceneFormatException("no vectors");
        var docsPerGroup = new Dictionary<long, int>();
        foreach (long grp in stored[1]) docsPerGroup[grp] = docsPerGroup.TryGetValue(grp, out int c) ? c + 1 : 1;
        // maps no field uses (other .vec files) are not kept
        var used = new List<MappedFile>();
        foreach (var f in fields) { if (!used.Contains(f.Data)) used.Add(f.Data); if (f.Vex != null && !used.Contains(f.Vex)) used.Add(f.Vex); }
        foreach (var m in maps) if (!used.Contains(m)) m.Dispose();
        maps.Clear();
        maps.AddRange(used);
        return new VectorKnnIndex(docsPerGroup, dims, fields.ToArray(), documents, commit.UserData, used);
    }

    /// <summary>Reads every file of the index and compares it with the checksum Lucene ends each file with. Opening the
    /// index checks the small files alone: this is for once, after an install. Throws <see cref="LuceneFormatException"/>.</summary>
    public static void VerifyFiles(string directory, CancellationToken cancel = default)
    {
        var buffer = new byte[1 << 20];
        foreach (string path in Directory.EnumerateFiles(directory))
        {
            string name = Path.GetFileName(path);
            if (name == "write.lock") continue;
            using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 20, FileOptions.SequentialScan);
            long left = file.Length - 8; // the footer's last 8 bytes are the checksum of all before them
            if (left < LuceneIn.FooterLen - 8) throw new LuceneFormatException(name + ": file too short");
            var crc = new System.IO.Hashing.Crc32();
            while (left > 0)
            {
                cancel.ThrowIfCancellationRequested();
                int n = file.Read(buffer, 0, (int)Math.Min(buffer.Length, left));
                if (n == 0) throw new LuceneFormatException(name + ": file too short");
                crc.Append(buffer.AsSpan(0, n));
                left -= n;
            }
            var want = new byte[8];
            file.ReadExactly(want);
            if (System.Buffers.Binary.BinaryPrimitives.ReadUInt64BigEndian(want) != crc.GetCurrentHashAsUInt32())
                throw new LuceneFormatException(name + ": checksum mismatch");
        }
    }

    /// <summary>The set's facts as JSON, the same text as the Rust binding's:
    /// <c>{"dims","fields":[[name,count]...],"vectors","documents","user_data":[[k,v]...]}</c>.</summary>
    public string InfoJson()
    {
        var sb = new StringBuilder("{\"dims\":").Append(_dims.ToString(CultureInfo.InvariantCulture)).Append(",\"fields\":[");
        long vectors = 0;
        for (int i = 0; i < _fields.Length; i++)
        {
            if (i > 0) sb.Append(',');
            sb.Append('['); WriteString(sb, _fields[i].Name); sb.Append(',').Append(_fields[i].Ids.Length.ToString(CultureInfo.InvariantCulture)).Append(']');
            vectors += _fields[i].Ids.Length;
        }
        sb.Append("],\"vectors\":").Append(vectors.ToString(CultureInfo.InvariantCulture));
        sb.Append(",\"documents\":").Append(_documents.ToString(CultureInfo.InvariantCulture)).Append(",\"user_data\":[");
        for (int i = 0; i < _userData.Length; i++)
        {
            if (i > 0) sb.Append(',');
            sb.Append('['); WriteString(sb, _userData[i].Key); sb.Append(','); WriteString(sb, _userData[i].Value); sb.Append(']');
        }
        return sb.Append("]}").ToString();
    }

    /// <summary>The engine's <c>Json.WriteString</c>.</summary>
    private static void WriteString(StringBuilder sb, string value)
    {
        sb.Append('"');
        foreach (char c in value)
        {
            switch (c)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                    else sb.Append(c);
                    break;
            }
        }
        sb.Append('"');
    }

    /// <summary>Reads the graph and vector pages once so the first searches need no disk reads; blocking, so call
    /// it on a background thread after Open. Returns the bytes read.</summary>
    public long Prefetch(CancellationToken cancel = default)
    {
        var order = new List<MappedFile>();
        foreach (var f in _fields) if (f.Vex != null && !order.Contains(f.Vex)) order.Add(f.Vex);
        foreach (var f in _fields) if (!order.Contains(f.Data)) order.Add(f.Data);
        ulong sum = 0; long touched = 0;
        foreach (var m in order)
        {
            m.AddRef();
            try
            {
                for (long chunk = 0; chunk < m.Length; chunk += 1 << 20)
                {
                    if (cancel.IsCancellationRequested) return touched;
                    long end = Math.Min(chunk + (1 << 20), m.Length);
                    for (long p = chunk; p < end; p += 4096) sum += m.Ptr[p];
                    touched += end - chunk;
                }
            }
            finally { m.Release(); }
        }
        GC.KeepAlive(sum);
        return touched;
    }

    /// <summary><c>OnnxEmbeddingProvider.quantizeInt8</c> (Pardes): <c>round(v * 127 / max|v|)</c> in float, Java's
    /// <c>roundToInt</c> (half up), clamped to -128..=127.</summary>
    public static sbyte[] QuantizeInt8(ReadOnlySpan<float> v)
    {
        float max = 0f;
        foreach (float x in v) if (Math.Abs(x) > max) max = Math.Abs(x);
        var r = new sbyte[v.Length];
        if (max == 0f) return r;
        for (int i = 0; i < v.Length; i++)
        {
            float t = v[i] * 127f / max;
            double q = Math.Floor((double)t + 0.5);
            // Rust's clamp then saturating `as i8` (NaN -> 0)
            r[i] = double.IsNaN(q) ? (sbyte)0 : (sbyte)Math.Max(-128.0, Math.Min(127.0, q));
        }
        return r;
    }

    /// <summary>The k nearest vectors to the host's float query (quantized to int8 as Pardes does).</summary>
    public KnnResult Search(float[] query, KnnOptions? options = null)
    {
        if (query == null) throw new ArgumentNullException(nameof(query));
        options ??= new KnnOptions();
        if (options.K < 0 || options.ExactLimit < 0 || options.ExactShare < 0) throw new ArgumentOutOfRangeException(nameof(options));
        return SearchKnn(QuantizeInt8(query), options);
    }

    private sealed class Scorer : IHnswScorer
    {
        private readonly byte* _rows;
        private readonly int _dims;
        private readonly uint[] _docs;
        private readonly short[] _q;
        private readonly int _n1;

        public Scorer(byte* rows, int dims, uint[] docs, sbyte[] q)
        {
            _rows = rows; _dims = dims; _docs = docs;
            _q = new short[q.Length];
            int n1 = 0;
            for (int i = 0; i < q.Length; i++) { _q[i] = q[i]; n1 += q[i] * q[i]; }
            _n1 = n1;
        }

        public uint Doc(uint ord) => _docs[ord];

        /// <summary>Lucene's byte cosine (<c>VectorUtil.cosine</c>) as the score <c>(1 + cos) / 2</c>.</summary>
        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public float Score(uint ord)
        {
            sbyte* row = (sbyte*)(_rows + (long)ord * _dims);
            int sum = 0, n2 = 0, i = 0;
            fixed (short* q = _q)
            {
                if (Avx2.IsSupported)
                {
                    Vector256<int> vs = Vector256<int>.Zero, vn = Vector256<int>.Zero;
                    for (; i + 16 <= _dims; i += 16)
                    {
                        Vector256<short> b = Avx2.ConvertToVector256Int16(Sse2.LoadVector128(row + i));
                        Vector256<short> a = Avx.LoadVector256(q + i);
                        vs = Avx2.Add(vs, Avx2.MultiplyAddAdjacent(a, b));
                        vn = Avx2.Add(vn, Avx2.MultiplyAddAdjacent(b, b));
                    }
                    sum = Vector256.Sum(vs);
                    n2 = Vector256.Sum(vn);
                }
                for (; i < _dims; i++) { int b = row[i]; sum += q[i] * b; n2 += b * b; }
            }
            float cos = (float)(sum / Math.Sqrt((double)_n1 * n2));
            return (1f + cos) / 2f;
        }
    }

    /// <summary>Pardes's dense search (<c>IndependentSemanticSearch.search</c>) over the stored HNSW graphs: per field
    /// Lucene's <c>searchNearestVectors</c> (or the exhaustive pass for a small filter), then the best score per
    /// doc over the fields, the top k, ordered as Pardes orders them.</summary>
    internal KnnResult SearchKnn(sbyte[] query, KnnOptions options)
    {
        if (query.Length != _dims) throw new ArgumentException($"query has {query.Length} dims, the set {_dims}", nameof(query));
        bool allZero = true;
        foreach (sbyte v in query) if (v != 0) { allZero = false; break; }
        if (allZero) throw new ArgumentException("a zero query vector", nameof(query));
        int k = options.K;
        var result = new KnnResult();
        if (k == 0) return result;
        var fieldList = new List<int>();
        if (options.Fields == null || options.Fields.Count == 0) for (int i = 0; i < _fields.Length; i++) fieldList.Add(i);
        else fieldList.AddRange(options.Fields);
        HashSet<long>? groupSet = options.Groups == null ? null : new HashSet<long>(options.Groups);

        var order = new List<uint>();
        var best = new Dictionary<uint, (float Score, int Field, int Ord)>();
        foreach (int fi in fieldList)
        {
            if (fi < 0 || fi >= _fields.Length) throw new ArgumentException($"no field {fi}", nameof(options));
            var f = _fields[fi];
            f.Data.AddRef();
            f.Vex?.AddRef();
            try
            {
                var scorer = new Scorer(f.Data.Ptr + f.Offset, _dims, f.Docs, query);
                uint[]? keptOrds = null; ulong[]? bits = null;
                if (groupSet != null)
                {
                    var ords = new List<uint>();
                    foreach (long g in groupSet) if (f.ByGroup.TryGetValue(g, out var l)) ords.AddRange(l);
                    keptOrds = ords.ToArray();
                    Array.Sort(keptOrds);
                    bits = new ulong[(f.Ids.Length + 63) / 64];
                    foreach (uint o in keptOrds) bits[o >> 6] |= 1UL << (int)(o & 63);
                }
                Func<uint, bool>? keep = bits == null ? null : ord => (bits[ord >> 6] & (1UL << (int)(ord & 63))) != 0;
                List<(uint Doc, float Score)> foundHits;
                if (keptOrds != null && keptOrds.Length <= Math.Min(options.ExactLimit, f.Ids.Length / Math.Max(options.ExactShare, 1)))
                    foundHits = Exact(scorer, keptOrds, k);
                else
                {
                    // AcceptDocs.cost(): the filter's docs over the segment, any field
                    long? cost = null;
                    if (groupSet != null) { long c = 0; foreach (long g in groupSet) if (_docsPerGroup.TryGetValue(g, out int n)) c += n; cost = c; }
                    var walked = Walk(f, scorer, keep, cost, k, _documents);
                    if (walked.Count >= k) foundHits = walked;
                    else
                    {
                        result.Short = true;
                        foundHits = keptOrds != null ? Exact(scorer, keptOrds, k) : walked;
                    }
                }
                foreach (var (doc, score) in foundHits)
                {
                    int ord = Array.BinarySearch(f.Docs, doc);
                    if (ord < 0) throw new LuceneFormatException("doc without a vector");
                    if (best.TryGetValue(doc, out var e))
                    {
                        if (score > e.Score) best[doc] = (score, fi, ord);
                    }
                    else
                    {
                        order.Add(doc);
                        best[doc] = (score, fi, ord);
                    }
                }
            }
            finally
            {
                f.Vex?.Release();
                f.Data.Release();
            }
        }
        int[] idx = JavaHashMapOrder(order);
        var entries = new uint[idx.Length];
        for (int i = 0; i < idx.Length; i++) entries[i] = order[idx[i]];
        // stable sort by score descending (Kotlin sortedByDescending with total order)
        var pos = new int[entries.Length];
        for (int i = 0; i < pos.Length; i++) pos[i] = i;
        Array.Sort(pos, (a, b) =>
        {
            int c = TotalKey(best[entries[b]].Score).CompareTo(TotalKey(best[entries[a]].Score));
            return c != 0 ? c : a.CompareTo(b);
        });
        int take = Math.Min(k, pos.Length);
        var seen = new HashSet<long>();
        for (int i = 0; i < take; i++)
        {
            var (score, fi, ord) = best[entries[pos[i]]];
            var f = _fields[fi];
            if (!seen.Add(f.Ids[ord])) continue; // Pardes's seenLineIds
            result.Hits.Add(new KnnHit { Id = f.Ids[ord], Group = f.Groups[ord], Score = score, Field = fi });
        }
        return result;
    }

    /// <summary>Rust's <c>f32::total_cmp</c> key.</summary>
    private static int TotalKey(float f)
    {
        int x = BitConverter.SingleToInt32Bits(f);
        return x ^ (int)((uint)(x >> 31) >> 1);
    }

    /// <summary>Java's <c>HashMap&lt;Integer, _&gt;</c> iteration order for keys inserted in order: by bucket of
    /// the final table, then insertion order.</summary>
    private static int[] JavaHashMapOrder(List<uint> keys)
    {
        long cap = 16;
        while (keys.Count > cap * 3 / 4) cap *= 2;
        var idx = new int[keys.Count];
        var bucket = new long[keys.Count];
        for (int i = 0; i < idx.Length; i++)
        {
            idx[i] = i;
            int h = (int)keys[i];
            bucket[i] = (uint)(h ^ (int)((uint)h >> 16)) & (cap - 1);
        }
        Array.Sort(idx, (a, b) => { int c = bucket[a].CompareTo(bucket[b]); return c != 0 ? c : a.CompareTo(b); });
        return idx;
    }

    /// <summary><c>LeafReader.searchNearestVectors</c> -> <c>Lucene99HnswVectorsReader.search</c>.</summary>
    private static List<(uint, float)> Walk(Field f, Scorer scorer, Func<uint, bool>? accept, long? cost, int k, uint maxDoc)
    {
        int n = f.Ids.Length;
        k = Math.Min(k, n);
        if (k == 0) return new List<(uint, float)>();
        var top = new HnswTopK(k);
        int graphSize = f.Graph != null ? n : 0;
        long filtered = Math.Min(cost ?? maxDoc, graphSize);
        bool doHnsw = k < n && graphSize > 0 && Hnsw.ExpectedVisited(k, graphSize) < filtered;
        if (doHnsw) Hnsw.Search(f.Graph!, f.Vex!, scorer, accept, top);
        else
            for (uint ord = 0; ord < (uint)n; ord++)
                if (accept == null || accept(ord)) top.Collect(scorer.Doc(ord), scorer.Score(ord));
        return top.IntoSorted();
    }

    /// <summary>Java's <c>Float.compare</c>.</summary>
    private static int JavaFloatCompare(float a, float b)
    {
        if (a < b) return -1;
        if (a > b) return 1;
        if (a == b)
        {
            int x = BitConverter.SingleToInt32Bits(a), y = BitConverter.SingleToInt32Bits(b);
            return x.CompareTo(y);
        }
        bool an = float.IsNaN(a), bn = float.IsNaN(b);
        return an == bn ? 0 : an ? 1 : -1;
    }

    /// <summary>Pardes's <c>exactSearch</c>: every kept vector scored, its PriorityQueue (worst first: lower score,
    /// then higher doc) kept as Java keeps it, then sorted best first (stable).</summary>
    private static List<(uint Doc, float Score)> Exact(Scorer scorer, uint[] ords, int k)
    {
        static int Cmp((uint Doc, float Score) a, (uint Doc, float Score) b)
        {
            int c = JavaFloatCompare(a.Score, b.Score);
            return c != 0 ? c : b.Doc.CompareTo(a.Doc);
        }
        var q = new List<(uint Doc, float Score)>(Math.Min(k, ords.Length) + 1);
        void Offer((uint, float) x)
        {
            int i = q.Count;
            q.Add(x);
            while (i > 0)
            {
                int parent = (i - 1) >> 1;
                var e = q[parent];
                if (Cmp(x, e) >= 0) break;
                q[i] = e;
                i = parent;
            }
            q[i] = x;
        }
        void Poll()
        {
            int n = q.Count;
            var x = q[n - 1];
            q.RemoveAt(n - 1);
            n--;
            if (n == 0) return;
            int i = 0, half = n >> 1;
            while (i < half)
            {
                int child = 2 * i + 1, right = child + 1;
                if (right < n && Cmp(q[child], q[right]) > 0) child = right;
                if (Cmp(x, q[child]) <= 0) break;
                q[i] = q[child];
                i = child;
            }
            q[i] = x;
        }
        foreach (uint ord in ords)
        {
            float s = scorer.Score(ord);
            uint doc = scorer.Doc(ord);
            if (q.Count < k) Offer((doc, s));
            else if (s > q[0].Score) { Poll(); Offer((doc, s)); }
        }
        var pos = new int[q.Count];
        for (int i = 0; i < pos.Length; i++) pos[i] = i;
        Array.Sort(pos, (a, b) => { int c = JavaFloatCompare(q[b].Score, q[a].Score); return c != 0 ? c : a.CompareTo(b); });
        var r = new List<(uint, float)>(pos.Length);
        foreach (int p in pos) r.Add(q[p]);
        return r;
    }

    public void Dispose()
    {
        foreach (var m in _maps) m.Dispose();
    }
}
