using System;
using System.Collections.Generic;

namespace KitveiHakodesh.Semantic.Pardes;

/// <summary><c>DirectMonotonicReader.Meta</c> + its data (port of the engine's <c>lucene/hnsw.rs</c>).</summary>
internal sealed unsafe class Monotonic
{
    public int Shift;
    public long[] Mins = Array.Empty<long>();
    public float[] Avgs = Array.Empty<float>();
    public long[] Offsets = Array.Empty<long>();
    public byte[] Bpvs = Array.Empty<byte>();
    /// <summary>Absolute start of the data in the file.</summary>
    public long Base;

    public static Monotonic Load(ref LuceneIn r, ulong count, uint shift)
    {
        if (shift > 62) throw new LuceneFormatException("bad block shift");
        ulong blocksL = (count + (1UL << (int)shift) - 1) >> (int)shift;
        int blocks = checked((int)blocksL);
        var m = new Monotonic { Shift = (int)shift, Mins = new long[blocks], Avgs = new float[blocks], Offsets = new long[blocks], Bpvs = new byte[blocks] };
        for (int i = 0; i < blocks; i++)
        {
            m.Mins[i] = r.LeI64();
            m.Avgs[i] = BitConverter.Int32BitsToSingle(r.LeI32());
            m.Offsets[i] = r.LeI64();
            byte bpv = r.U8();
            if (bpv > 64 || (bpv > 56 && bpv != 64) || m.Offsets[i] < 0) throw new LuceneFormatException("bad monotonic block");
            m.Bpvs[i] = bpv;
        }
        return m;
    }

    /// <summary><c>DirectMonotonicReader.get</c> (<c>(long) (avg * blockIndex)</c> in float, as Java).</summary>
    public long Get(byte* file, long fileLen, ulong index)
    {
        ulong blockL = index >> Shift;
        ulong i = index & ((1UL << Shift) - 1);
        if (blockL >= (ulong)Bpvs.Length) throw new LuceneFormatException("monotonic index out of range");
        int block = (int)blockL;
        ulong bpv = Bpvs[block];
        long delta;
        if (bpv == 0) delta = 0;
        else
        {
            long start = Base + Offsets[block];
            if (start < Base) throw new LuceneFormatException("bad monotonic offset");
            ulong bit = i * bpv;
            long at = start + (long)(bit >> 3);
            if (start < 0 || at < start) throw new LuceneFormatException("monotonic data out of range");
            long avail = Math.Min(Math.Max(fileLen - at, 0), 8);
            if (avail == 0) throw new LuceneFormatException("monotonic data out of range");
            ulong w = 0;
            for (int j = 0; j < avail; j++) w |= (ulong)file[at + j] << (8 * j);
            delta = bpv == 64 ? (long)w : (long)((w >> (int)(bit & 7)) & ((1UL << (int)bpv) - 1));
        }
        return Mins[block] + (long)(Avgs[block] * (float)i) + delta;
    }
}

/// <summary>One field's HNSW graph (<c>Lucene99HnswVectorsFormat</c>, <c>.vem</c> / <c>.vex</c>).</summary>
internal sealed unsafe class HnswGraph
{
    public int M;
    public int Size;
    /// <summary>Nodes of each level above 0, sorted.</summary>
    public List<uint[]> Levels = new();
    public ulong[] LevelStart = Array.Empty<ulong>();
    public Monotonic Offsets = new();
    /// <summary>Graph data: absolute start in the <c>.vex</c> file.</summary>
    public long Data;
    public bool GroupVarint;
    public uint Entry;

    public int NumLevels => Levels.Count + 1;

    /// <summary>The fields of a <c>.vem</c> file (<c>Lucene99HnswVectorsReader.readFields</c>): (field number, graph) and the version.</summary>
    public static (List<(uint Number, HnswGraph Graph)>, uint) ReadMeta(byte[] b, string suffix, byte[] id)
    {
        var output = new List<(uint, HnswGraph)>();
        uint version;
        fixed (byte* p = b)
        {
            var r = new LuceneIn(p, b.Length);
            version = r.IndexHeader("Lucene99HnswVectorsFormatMeta", 0, 1, id, suffix);
            while (true)
            {
                int number = r.LeI32();
                if (number == -1) break;
                r.LeI32(); // encoding
                r.LeI32(); // similarity
                long indexOffset = (long)r.VLong();
                r.VLong(); // index length
                r.VInt(); // dims
                int size = r.LeI32();
                if (size < 0) throw new LuceneFormatException("negative graph size");
                uint m = r.VInt();
                if (m == 0 || m > 512) throw new LuceneFormatException("bad graph max connections");
                int numLevels = checked((int)r.VInt());
                var levels = new List<uint[]>();
                ulong offsetsCount = 0;
                for (int level = 0; level < numLevels; level++)
                {
                    if (level > 0)
                    {
                        int n = checked((int)r.VInt());
                        offsetsCount += (ulong)n;
                        var nodes = new uint[n];
                        uint prev = 0;
                        for (int i = 0; i < n; i++)
                        {
                            uint d = r.VInt();
                            if (i == 0) prev = d;
                            else
                            {
                                if (d == 0 || prev + d < prev) throw new LuceneFormatException("graph level nodes not ascending");
                                prev += d;
                            }
                            if (prev >= (uint)size) throw new LuceneFormatException("graph node out of range");
                            nodes[i] = prev;
                        }
                        levels.Add(nodes);
                    }
                    else offsetsCount += (ulong)size;
                }
                Monotonic offsets;
                if (offsetsCount > 0)
                {
                    long at = r.LeI64();
                    if (at < 0) throw new LuceneFormatException("bad monotonic offset");
                    uint shift = r.VInt();
                    offsets = Monotonic.Load(ref r, offsetsCount, shift);
                    r.LeI64(); // length
                    offsets.Base = at;
                }
                else offsets = new Monotonic();
                var levelStart = new ulong[Math.Max(numLevels, 1)];
                for (int l = 1; l < numLevels; l++)
                {
                    int prev = l == 1 ? size : levels[l - 2].Length;
                    levelStart[l] = levelStart[l - 1] + (ulong)prev;
                }
                foreach (var l in levels) if (l.Length == 0) throw new LuceneFormatException("empty graph level");
                if (size == 0 && numLevels > 1) throw new LuceneFormatException("empty graph level");
                uint entry = numLevels > 1 ? levels[numLevels - 2][0] : 0;
                output.Add(((uint)number, new HnswGraph
                {
                    M = (int)m, Size = size, Levels = levels, LevelStart = levelStart, Offsets = offsets,
                    Data = indexOffset, GroupVarint = version >= 1, Entry = entry,
                }));
            }
        }
        return (output, version);
    }

    /// <summary><c>OffHeapHnswGraph.seek</c> + reading every neighbour into <paramref name="output"/>; returns the count.</summary>
    public int Neighbors(byte* vex, long vexLen, int level, uint node, uint[] output)
    {
        ulong index;
        if (level == 0) index = node;
        else
        {
            int at0 = Array.BinarySearch(Levels[level - 1], node);
            if (at0 < 0) throw new LuceneFormatException("graph node not on its level");
            index = (ulong)at0;
        }
        long off = Offsets.Get(vex, vexLen, index + LevelStart[level]);
        if (off < 0 || off + Data < off) throw new LuceneFormatException("bad graph offset");
        var r = new LuceneIn(vex, vexLen, off + Data);
        int count = checked((int)r.VInt());
        if (count > M * 2) throw new LuceneFormatException("too many neighbours");
        uint sum = 0;
        int k = 0;
        if (GroupVarint)
        {
            int i = 0;
            while (i + 4 <= count)
            {
                byte flag = r.U8();
                for (int g = 0; g < 4; g++)
                {
                    int n = ((flag >> (6 - 2 * g)) & 3) + 1;
                    byte* s = r.Take(n);
                    uint v = 0;
                    for (int j = 0; j < n; j++) v |= (uint)s[j] << (8 * j);
                    sum = unchecked(sum + v);
                    output[k++] = sum;
                }
                i += 4;
            }
            for (; i < count; i++) { sum = unchecked(sum + r.VInt()); output[k++] = sum; }
        }
        else
        {
            for (int i = 0; i < count; i++) { sum = unchecked(sum + r.VInt()); output[k++] = sum; }
        }
        for (int i = 0; i < k; i++) if (output[i] >= (uint)Size) throw new LuceneFormatException("neighbour out of range");
        return k;
    }
}

/// <summary>A heap of longs: the largest first (<c>BinaryHeap&lt;i64&gt;</c>), or the smallest with <c>min</c>.</summary>
internal sealed class LongHeap
{
    private long[] _a;
    private readonly bool _min;
    public int Count;

    public LongHeap(int capacity, bool min) { _a = new long[Math.Max(capacity, 4)]; _min = min; }

    private bool Above(long x, long y) => _min ? x < y : x > y;
    public long Peek() => _a[0];

    public void Push(long v)
    {
        if (Count == _a.Length) Array.Resize(ref _a, _a.Length * 2);
        int k = Count++;
        while (k > 0)
        {
            int parent = (k - 1) >> 1;
            if (!Above(v, _a[parent])) break;
            _a[k] = _a[parent];
            k = parent;
        }
        _a[k] = v;
    }

    public long Pop()
    {
        long top = _a[0];
        long x = _a[--Count];
        int k = 0;
        int half = Count >> 1;
        while (k < half)
        {
            int child = 2 * k + 1;
            if (child + 1 < Count && Above(_a[child + 1], _a[child])) child++;
            if (!Above(_a[child], x)) break;
            _a[k] = _a[child];
            k = child;
        }
        if (Count > 0) _a[k] = x;
        return top;
    }

    public long[] ToArray() { var r = new long[Count]; Array.Copy(_a, r, Count); return r; }
}

/// <summary>The scorer: <c>Score(ord)</c> is Lucene's <c>(1 + cosine) / 2</c>.</summary>
internal interface IHnswScorer
{
    float Score(uint ord);
    uint Doc(uint ord);
}

/// <summary><c>TopKnnCollector</c> over docs (<c>OrdinalTranslatedKnnCollector</c>).</summary>
internal sealed class HnswTopK
{
    private readonly int _k;
    private readonly LongHeap _heap;

    public HnswTopK(int k) { _k = k; _heap = new LongHeap(k + 1, min: true); }

    /// <summary><c>insertWithOverflow</c>.</summary>
    public bool Collect(uint doc, float score)
    {
        long v = Hnsw.Encode(doc, score);
        if (_heap.Count < _k) { _heap.Push(v); return true; }
        if (v < _heap.Peek()) return false;
        _heap.Pop();
        _heap.Push(v);
        return true;
    }

    public float MinCompetitive() => _heap.Count >= _k ? Hnsw.DecodeScore(_heap.Peek()) : float.NegativeInfinity;

    /// <summary><c>topDocs</c>: best first.</summary>
    public List<(uint Doc, float Score)> IntoSorted()
    {
        long[] v = _heap.ToArray();
        Array.Sort(v);
        Array.Reverse(v);
        var r = new List<(uint, float)>(v.Length);
        foreach (long e in v) r.Add((Hnsw.DecodeNode(e), Hnsw.DecodeScore(e)));
        return r;
    }
}

/// <summary>Lucene 10.5's HNSW search, step for step (<c>HnswGraphSearcher</c>, <c>NeighborQueue</c>'s encoding,
/// <c>Math.nextUp</c> bounds), so a walk visits the same nodes and keeps the same vectors as Lucene's own.</summary>
internal static unsafe class Hnsw
{
    /// <summary><c>NumericUtils.floatToSortableInt</c>.</summary>
    internal static int Sortable(float score)
    {
        int bits = BitConverter.SingleToInt32Bits(score);
        return bits ^ ((bits >> 31) & 0x7fffffff);
    }

    internal static float Unsortable(int v) => BitConverter.Int32BitsToSingle(v ^ ((v >> 31) & 0x7fffffff));

    /// <summary><c>NeighborQueue.encode</c> before the heap order is applied.</summary>
    internal static long Encode(uint node, float score) => ((long)Sortable(score) << 32) | (long)(~node & 0xffffffffu);
    internal static float DecodeScore(long v) => Unsortable((int)(v >> 32));
    internal static uint DecodeNode(long v) => ~(uint)v;

    /// <summary>Java's <c>Math.nextUp(float)</c>.</summary>
    internal static float NextUp(float f)
    {
        if (float.IsNaN(f) || f == float.PositiveInfinity) return f;
        if (f == 0f) return BitConverter.Int32BitsToSingle(1);
        int b = BitConverter.SingleToInt32Bits(f);
        return BitConverter.Int32BitsToSingle(f > 0f ? b + 1 : b - 1);
    }

    /// <summary><c>HnswGraphSearcher.expectedVisitedNodes</c>.</summary>
    internal static long ExpectedVisited(int k, int graphSize) => (long)(Math.Log(graphSize) * k);

    /// <summary><c>HnswGraphSearcher.search</c> (default strategy: never the filtered searcher).</summary>
    public static void Search(HnswGraph graph, MappedFile vex, IHnswScorer scorer, Func<uint, bool>? accept, HnswTopK top)
    {
        int size = graph.Size;
        var visited = new ulong[(size + 63) / 64];
        bool GetAndSet(uint n)
        {
            ref ulong w = ref visited[n >> 6];
            ulong bit = 1UL << (int)(n & 63);
            bool was = (w & bit) != 0;
            w |= bit;
            return was;
        }
        var nbrs = new uint[graph.M * 2];
        var bulkN = new uint[graph.M * 2];
        var bulkS = new float[graph.M * 2];
        byte* vp = vex.Ptr; long vl = vex.Length;

        // findBestEntryPoint
        uint ep = graph.Entry;
        if (graph.NumLevels > 1)
        {
            float cur = scorer.Score(ep);
            for (int level = graph.NumLevels - 1; level >= 1; level--)
            {
                GetAndSet(ep);
                bool better = true;
                while (better)
                {
                    better = false;
                    int cnt = graph.Neighbors(vp, vl, level, ep, nbrs);
                    int bn = 0;
                    for (int i = 0; i < cnt; i++)
                        if (!GetAndSet(nbrs[i])) { bulkN[bn] = nbrs[i]; bulkS[bn] = scorer.Score(nbrs[i]); bn++; }
                    float max = float.NegativeInfinity;
                    for (int i = 0; i < bn; i++) max = RustMax(max, bulkS[i]);
                    if (max > cur)
                        for (int i = 0; i < bn; i++)
                            if (bulkS[i] > cur) { cur = bulkS[i]; ep = bulkN[i]; better = true; }
                }
            }
        }

        // searchLevel(0)
        Array.Clear(visited, 0, visited.Length);
        var candidates = new LongHeap(64, min: false);
        float s0 = scorer.Score(ep);
        GetAndSet(ep);
        candidates.Push(Encode(ep, s0));
        if (accept == null || accept(ep)) top.Collect(scorer.Doc(ep), s0);
        float minAccepted = NextUp(top.MinCompetitive());
        bool exploreMin = true;
        while (candidates.Count > 0)
        {
            long head = candidates.Peek();
            float topSim = DecodeScore(head);
            if (topSim < minAccepted)
            {
                if (exploreMin && NextUp(topSim) == minAccepted) exploreMin = false;
                else break;
            }
            candidates.Pop();
            int cnt = graph.Neighbors(vp, vl, 0, DecodeNode(head), nbrs);
            int bn = 0;
            for (int i = 0; i < cnt; i++)
                if (!GetAndSet(nbrs[i])) { bulkN[bn] = nbrs[i]; bulkS[bn] = scorer.Score(nbrs[i]); bn++; }
            float max = float.NegativeInfinity;
            for (int i = 0; i < bn; i++) max = RustMax(max, bulkS[i]);
            if (bn > 0 && max > top.MinCompetitive())
            {
                for (int i = 0; i < bn; i++)
                {
                    uint n = bulkN[i]; float s = bulkS[i];
                    if (s >= minAccepted)
                    {
                        candidates.Push(Encode(n, s));
                        if ((accept == null || accept(n)) && top.Collect(scorer.Doc(n), s))
                        {
                            float old = minAccepted;
                            minAccepted = NextUp(top.MinCompetitive());
                            if (minAccepted > old) exploreMin = true;
                        }
                    }
                }
            }
        }
    }

    /// <summary>Rust's <c>f32::max</c> (a NaN operand yields the other).</summary>
    internal static float RustMax(float a, float b) => float.IsNaN(a) ? b : float.IsNaN(b) ? a : (a >= b ? a : b);
}
