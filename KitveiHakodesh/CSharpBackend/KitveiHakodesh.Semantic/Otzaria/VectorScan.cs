namespace KitveiHakodesh.Semantic.Otzaria;

/// <summary>One slot of the set and the key it holds there (resolve.rs SlotRef).</summary>
public readonly record struct SlotRef(ushort Seg, uint Slot, OxvKey Key);

/// <summary>What to scan for: the best TopK; Books null = every book; Threads (0 = the default).</summary>
public sealed record ScanRequest(int TopK, IReadOnlySet<string>? Books, int Threads);

/// <summary>Penalties choosing the representative occurrence before the top-k (Otzaria 0.04 / 0.04).</summary>
public readonly record struct ScanPenalties(float Window, float Alias)
{
    public static ScanPenalties Default => new(VectorSet.DefaultWindowPenalty, VectorSet.DefaultWindowPenalty);
}

/// <summary>One record of a hit's key: book name, line hint, window, and an occurrence row's anchor.</summary>
public sealed record RecordRef(string Book, uint Hint, byte Window, OxvKey? Anchor);

/// <summary>One scanned vector (resolve.rs VectorHit).</summary>
public sealed record VectorHit(float WindowPenalty, float AppliedPenalty, float Score, OxvKey Key,
    IReadOnlyList<RecordRef> Records, byte Window, ushort Seg, uint Slot);

/// <summary>The exact scan (port of the engine's scan.rs, itself Otzaria's oxv/scan.rs step for step): every live
/// slot scored in integers, the best k kept in a total order (rank, key, place, window), so the same vectors give
/// the same hits on every CPU, thread count and segment layout. Reads the mapped vectors in place.</summary>
internal static unsafe class VectorScan
{
    public const int CheckInterval = 1024;
    private const int MinSlotsPerThread = 4096;
    public const int MaxRecordsPerHit = 32;

    /// <summary>Half the cores, at most eight (a scan is memory-bound).</summary>
    public static int DefaultThreads() => Math.Clamp(Environment.ProcessorCount / 2, 1, 8);

    internal struct Candidate
    {
        public int Rank;
        public OxvKey Key;
        public ushort Seg;
        public uint Slot;
        public byte Window;

        /// <summary>Higher rank first, then the smaller key, then the earlier slot, then the smaller window.</summary>
        public static int BestFirst(in Candidate a, in Candidate b)
        {
            int c = b.Rank.CompareTo(a.Rank); if (c != 0) return c;
            c = a.Key.CompareTo(b.Key); if (c != 0) return c;
            c = a.Seg.CompareTo(b.Seg); if (c != 0) return c;
            c = a.Slot.CompareTo(b.Slot); if (c != 0) return c;
            return a.Window.CompareTo(b.Window);
        }
    }

    private sealed class Scorer
    {
        public PreparedQuery Q = null!;
        public short* Q16, Head, TailLo, TailHi;
        public float* QF;
        public int HeadLen, TailBytes, Dims;

        public int Rank(byte* v, float scale)
        {
            switch (Q.Of)
            {
                case PreparedQuery.Kind.Int8: return Kernel.Dot(Q16, v, Dims);
                case PreparedQuery.Kind.Int8PerVector: return Kernel.Ordered(Kernel.Dot(Q16, v, Dims) * scale);
                case PreparedQuery.Kind.Rotated:
                {
                    int acc8 = Kernel.Dot(Head, v, HeadLen);
                    int acc4 = Kernel.Nibbles(TailLo, TailHi, v + HeadLen, TailBytes);
                    return Kernel.Ordered(acc8 * scale * Q.InvHead + (Q.Constant + acc4 * Q.InvTail));
                }
                default: return Kernel.Ordered(Kernel.DotF32(QF, v, Dims));
            }
        }

        public float Score(int rank) => Q.Of switch
        {
            PreparedQuery.Kind.Int8 => rank * Q.InvScale,
            PreparedQuery.Kind.Int8PerVector => Kernel.Unordered(rank) * Q.InvScale,
            _ => Kernel.Unordered(rank),
        };

        public int Penalize(int rank, float penalty)
        {
            switch (Q.Of)
            {
                case PreparedQuery.Kind.Int8:
                {
                    double r = Math.Round((double)(penalty / Q.InvScale), MidpointRounding.AwayFromZero);
                    int p = r >= int.MaxValue ? int.MaxValue : r <= int.MinValue ? int.MinValue : double.IsNaN(r) ? 0 : (int)r;
                    long s = (long)rank - p;
                    return s < int.MinValue ? int.MinValue : s > int.MaxValue ? int.MaxValue : (int)s;
                }
                case PreparedQuery.Kind.Int8PerVector: return Kernel.Ordered(Kernel.Unordered(rank) - penalty / Q.InvScale);
                default: return Kernel.Ordered(Kernel.Unordered(rank) - penalty);
            }
        }
    }

    private static T WithScorer<T>(VectorSet set, PreparedQuery q, Func<Scorer, T> body)
    {
        fixed (short* q16 = q.Q16) fixed (short* head = q.Head) fixed (short* lo = q.TailLo) fixed (short* hi = q.TailHi) fixed (float* qf = q.Q)
        {
            var s = new Scorer
            {
                Q = q, Q16 = q16, Head = head, TailLo = lo, TailHi = hi, QF = qf, HeadLen = q.Head.Length,
                TailBytes = q.TailLo.Length, Dims = set.Dims,
            };
            return body(s);
        }
    }

    private readonly record struct Piece(ushort Seg, uint Start, uint End);

    public static List<VectorHit> Run(VectorSet set, PreparedQuery query, ScanRequest request, IReadOnlyList<SlotRef> also,
        ScanPenalties penalties, CancellationToken cancel)
    {
        cancel.ThrowIfCancellationRequested();
        if (!float.IsFinite(penalties.Window) || penalties.Window < 0 || !float.IsFinite(penalties.Alias) || penalties.Alias < 0)
            throw new ArgumentException("window and alias penalties must be finite and nonnegative");
        if (request.TopK == 0) return [];
        var (pieces, total) = Plan(set, request.Books);
        int topK = (int)Math.Min(request.TopK, Math.Max(total, 1));
        int threads = (int)Math.Min(request.Threads <= 0 ? DefaultThreads() : request.Threads, Math.Max((total + MinSlotsPerThread - 1) / MinSlotsPerThread, 1));
        var shares = Split(pieces, total, threads);
        return WithScorer(set, query, scorer =>
        {
            var found = RunShares(set, scorer, request.Books, penalties, topK, shares, cancel);
            found = MergeAlso(set, scorer, request, penalties, found, also, cancel);
            var hits = new List<VectorHit>(found.Count);
            foreach (var c in found)
                hits.Add(new VectorHit(penalties.Window, PenaltyFor(c.Window, penalties), scorer.Score(c.Rank), c.Key,
                    Records(set, c.Seg, c.Slot, request.Books, penalties), c.Window, c.Seg, c.Slot));
            return hits;
        });
    }

    /// <summary>scan.rs Work::plan: whole segments, or the admitted books' primary ranges plus the slots their
    /// extras and foreign records point to.</summary>
    private static (List<Piece>, long) Plan(VectorSet set, IReadOnlySet<string>? books)
    {
        var pieces = new List<Piece>();
        var segs = set.Segments;
        if (books == null)
        {
            for (int s = 0; s < segs.Length; s++) if (segs[s].SlotCount > 0) pieces.Add(new Piece((ushort)s, 0, segs[s].SlotCount));
        }
        else
        {
            var admitted = segs.Select(s => s.Books.Select(b => books.Contains(b.Name)).ToArray()).ToArray();
            bool Admits(int seg, uint slot) => admitted[seg][segs[seg].BookOfSlot(slot)];
            var gathered = new HashSet<(ushort, uint)>();
            for (int s = 0; s < segs.Length; s++)
            {
                var segment = segs[s];
                for (int i = 0; i < segment.Books.Length; i++)
                {
                    if (!admitted[s][i]) continue;
                    var book = segment.Books[i];
                    if (book.SlotEnd > book.SlotStart) pieces.Add(new Piece((ushort)s, book.SlotStart, book.SlotEnd));
                    for (uint e = book.ExtraStart; e < book.ExtraEnd; e++)
                    {
                        uint slot = segment.Extra(e).Slot;
                        if (!Admits(s, slot)) gathered.Add(((ushort)s, slot));
                    }
                    for (uint f = book.ForeignStart; f < book.ForeignEnd; f++)
                    {
                        if (f < set.Links[s].Length && set.Links[s][f] is { Resolved: true } link
                            && link.Seg < segs.Length && !Admits(link.Seg, link.Slot))
                            gathered.Add((link.Seg, link.Slot));
                    }
                }
            }
            var list = gathered.ToList();
            list.Sort();
            foreach (var (seg, slot) in list) pieces.Add(new Piece(seg, slot, slot + 1));
        }
        long total = 0;
        foreach (var p in pieces) total += p.End - p.Start;
        return (pieces, total);
    }

    /// <summary>scan.rs Work::split: shares of equal slot counts, in order.</summary>
    private static List<Piece>[] Split(List<Piece> pieces, long total, int shares)
    {
        var output = new List<Piece>[shares];
        int next = 0;
        Piece? current = pieces.Count > 0 ? pieces[next++] : null;
        for (int index = 0; index < shares; index++)
        {
            output[index] = [];
            long want = total * (index + 1) / shares - total * index / shares;
            while (want > 0 && current is { } piece)
            {
                uint take = (uint)Math.Min(want, piece.End - piece.Start);
                output[index].Add(new Piece(piece.Seg, piece.Start, piece.Start + take));
                var rest = piece with { Start = piece.Start + take };
                want -= take;
                current = rest.Start == rest.End ? (next < pieces.Count ? pieces[next++] : null) : rest;
            }
        }
        return output;
    }

    private static List<Candidate> RunShares(VectorSet set, Scorer scorer, IReadOnlySet<string>? books, ScanPenalties penalties,
        int k, List<Piece>[] shares, CancellationToken cancel)
    {
        var results = new TopK[shares.Length];
        if (shares.Length == 1) results[0] = ScanShare(set, scorer, books, penalties, k, shares[0], cancel);
        else
        {
            // the calling thread runs share 0, pool threads the rest (scan.rs run_shares)
            try
            {
                Parallel.For(0, shares.Length, new ParallelOptions { MaxDegreeOfParallelism = shares.Length },
                    i => results[i] = ScanShare(set, scorer, books, penalties, k, shares[i], cancel));
            }
            catch (AggregateException e) when (e.InnerException is OperationCanceledException oc) { throw oc; }
        }
        var all = new List<Candidate>(k * shares.Length);
        foreach (var r in results) all.AddRange(r.Items());
        all.Sort(static (a, b) => Candidate.BestFirst(a, b));
        var seen = new HashSet<OxvKey>();
        var kept = new List<Candidate>(Math.Min(k, all.Count));
        foreach (var c in all) if (seen.Add(c.Key)) kept.Add(c);
        if (kept.Count > k) kept.RemoveRange(k, kept.Count - k);
        return kept;
    }

    private static List<Candidate> MergeAlso(VectorSet set, Scorer scorer, ScanRequest request, ScanPenalties penalties,
        List<Candidate> found, IReadOnlyList<SlotRef> also, CancellationToken cancel)
    {
        int k = request.TopK;
        if (also.Count == 0) return found;
        var returned = new HashSet<OxvKey>(found.Select(c => c.Key));
        var weighed = new List<Candidate>();
        for (int visited = 0; visited < also.Count; visited++)
        {
            if (visited % CheckInterval == 0) cancel.ThrowIfCancellationRequested();
            var wanted = also[visited];
            if (wanted.Seg >= set.Segments.Length) continue;
            var segment = set.Segments[wanted.Seg];
            if (wanted.Slot >= segment.SlotCount || set.IsDeleted(wanted.Seg, wanted.Slot)) continue;
            var key = segment.Key(wanted.Slot);
            if (!SameText(key, wanted.Key) || returned.Contains(key)) continue;
            int rank = RankOf(segment, scorer, wanted.Slot);
            byte? window = EffectiveRole(set, wanted.Seg, wanted.Slot, request.Books, penalties)
                ?? EffectiveRole(set, wanted.Seg, wanted.Slot, null, penalties);
            if (window is not { } w) continue;
            float applied = PenaltyFor(w, penalties);
            if (applied != 0) rank = scorer.Penalize(rank, applied);
            weighed.Add(new Candidate { Rank = rank, Key = key, Seg = wanted.Seg, Slot = wanted.Slot, Window = w });
        }
        weighed.Sort(static (a, b) => Candidate.BestFirst(a, b));
        var seen = new HashSet<OxvKey>();
        int added = 0;
        foreach (var c in weighed)
        {
            if (added >= k) break;
            if (seen.Add(c.Key)) { found.Add(c); added++; }
        }
        found.Sort(static (a, b) => Candidate.BestFirst(a, b));
        return found;
    }

    /// <summary>ChunkKey::same_text: equal, or equal in the first eight bytes when either is narrow.</summary>
    internal static bool SameText(OxvKey a, OxvKey b) => a.Equals(b) || ((a.Hi == 0 || b.Hi == 0) && a.Lo == b.Lo);

    private static int RankOf(Oxv segment, Scorer scorer, uint slot)
    {
        int width = segment.Codec.BytesPerVector(segment.Dims);
        byte* v = segment.VectorBase + (long)slot * width;
        float scale = segment.ScaleBase != null ? *(float*)(segment.ScaleBase + (long)slot * 4) : 1.0f;
        return scorer.Rank(v, scale);
    }

    private static TopK ScanShare(VectorSet set, Scorer scorer, IReadOnlySet<string>? books, ScanPenalties penalties, int k,
        List<Piece> share, CancellationToken cancel)
    {
        var top = new TopK(k);
        long visited = 0;
        foreach (var piece in share)
        {
            var segment = set.Segments[piece.Seg];
            int width = segment.Codec.BytesPerVector(segment.Dims);
            byte* vectors = segment.VectorBase;
            byte* scales = segment.ScaleBase;
            ulong[] deleted = set.Deleted[piece.Seg];
            for (uint slot = piece.Start; slot < piece.End; slot++)
            {
                if (visited % CheckInterval == 0) cancel.ThrowIfCancellationRequested();
                visited++;
                int w = (int)(slot / 64);
                if (w < deleted.Length && (deleted[w] & (1UL << (int)(slot % 64))) != 0) continue;
                float scale = scales != null ? *(float*)(scales + (long)slot * 4) : 1.0f;
                int rank = scorer.Rank(vectors + (long)slot * width, scale);
                if (top.Full && rank < top.WorstRank) continue;
                if (EffectiveRole(set, piece.Seg, slot, books, penalties) is not { } window) continue;
                float applied = PenaltyFor(window, penalties);
                if (applied != 0) rank = scorer.Penalize(rank, applied);
                top.Offer(rank, piece.Seg, slot, window, segment);
            }
        }
        return top;
    }

    /// <summary>A bounded max-heap on "worst" (the root is the candidate to evict).</summary>
    private sealed class TopK(int k)
    {
        private readonly Candidate[] _heap = new Candidate[Math.Max(k, 1)];
        private int _count;
        public bool Full => _count == k;
        public int WorstRank => _heap[0].Rank;

        public IEnumerable<Candidate> Items() => _heap.Take(_count);

        // "greater" = worse = later in best-first order
        private static bool Worse(in Candidate a, in Candidate b) => Candidate.BestFirst(a, b) > 0;

        public void Offer(int rank, ushort seg, uint slot, byte window, Oxv segment)
        {
            if (_count < k)
            {
                _heap[_count] = new Candidate { Rank = rank, Key = segment.Key(slot), Seg = seg, Slot = slot, Window = window };
                SiftUp(_count++);
                return;
            }
            if (k == 0 || rank < _heap[0].Rank) return;
            var c = new Candidate { Rank = rank, Key = segment.Key(slot), Seg = seg, Slot = slot, Window = window };
            if (Candidate.BestFirst(c, _heap[0]) < 0)
            {
                _heap[0] = c;
                SiftDown(0);
            }
        }

        private void SiftUp(int i)
        {
            while (i > 0)
            {
                int p = (i - 1) / 2;
                if (!Worse(_heap[i], _heap[p])) break;
                (_heap[i], _heap[p]) = (_heap[p], _heap[i]);
                i = p;
            }
        }

        private void SiftDown(int i)
        {
            while (true)
            {
                int l = 2 * i + 1, r = l + 1, m = i;
                if (l < _count && Worse(_heap[l], _heap[m])) m = l;
                if (r < _count && Worse(_heap[r], _heap[m])) m = r;
                if (m == i) return;
                (_heap[i], _heap[m]) = (_heap[m], _heap[i]);
                i = m;
            }
        }
    }

    internal static float PenaltyFor(byte window, ScanPenalties p) => window switch
    {
        0 => 0f,
        Oxv.AliasWindow => p.Alias,
        _ => p.Window,
    };

    internal static uint PenaltySortKey(byte window, ScanPenalties p)
    {
        float penalty = PenaltyFor(window, p);
        return penalty == 0f ? 0 : BitConverter.SingleToUInt32Bits(penalty);
    }

    /// <summary>scan.rs effective_role: the cheapest role among the current occurrence snapshot admitted by this
    /// query (null: no admitted occurrence).</summary>
    internal static byte? EffectiveRole(VectorSet set, ushort seg, uint slot, IReadOnlySet<string>? books, ScanPenalties penalties)
    {
        var source = set.Segments[seg];
        if (books == null && seg + 1 == set.Segments.Length)
        {
            byte stored = source.SlotWindow(slot);
            if (penalties.Alias >= penalties.Window || stored == 0 || stored == Oxv.AliasWindow) return stored;
            var rows = source.KeyOccurrences(source.Key(slot));
            return rows == null ? stored : LeastRole(rows.Select(r => r.Window), penalties);
        }
        var key = source.Key(slot);
        int from = books == null ? seg + 1 : 0;
        for (int v = set.Segments.Length - 1; v >= from; v--)
        {
            var view = set.Segments[v];
            if (view.KeyOccurrences(key) is { } snapshot)
                return LeastRole(snapshot.Where(r => books == null || (r.Book < view.Books.Length && books.Contains(view.Books[r.Book].Name)))
                    .Select(r => r.Window), penalties);
        }
        byte st = source.SlotWindow(slot);
        if (penalties.Alias < penalties.Window && st > 0 && st < Oxv.AliasWindow)
        {
            var rows = source.KeyOccurrences(key);
            return rows == null ? st : LeastRole(rows.Select(r => r.Window), penalties);
        }
        return st;
    }

    private static byte? LeastRole(IEnumerable<byte> windows, ScanPenalties p)
    {
        byte? best = null;
        foreach (byte w in windows)
        {
            if (best is not { } b) { best = w; continue; }
            int c = PenaltySortKey(w, p).CompareTo(PenaltySortKey(b, p));
            if (c < 0 || (c == 0 && w < b)) best = w;
        }
        return best;
    }

    /// <summary>scan.rs records: every record of a slot's key (primary, extras, the foreign records of later deltas
    /// resolving to it; or the newest snapshot), admitted books first, at most MaxRecordsPerHit.</summary>
    internal static List<RecordRef> Records(VectorSet set, ushort seg, uint slot, IReadOnlySet<string>? books, ScanPenalties penalties)
    {
        var segment = set.Segments[seg];
        var key = segment.Key(slot);
        for (int v = set.Segments.Length - 1; v >= 0; v--)
            if (set.Segments[v].KeyOccurrences(key) is { } snapshot)
                return SnapshotRecords(set.Segments[v], snapshot, books, penalties);
        var output = new List<RecordRef>();
        byte window = segment.SlotWindow(slot);
        output.Add(new RecordRef(segment.Books[segment.BookOfSlot(slot)].Name, segment.Hint(slot), window, null));
        if (segment.HasExtras(slot))
            foreach (uint extra in segment.ExtrasOfSlot(slot))
                output.Add(new RecordRef(segment.Books[segment.BookOfExtra(extra)].Name, segment.Extra(extra).Hint, window, null));
        var rev = set.Reverse;
        int lo = 0, hi = rev.Length;
        while (lo < hi)
        {
            int m = (lo + hi) >>> 1;
            var l = rev[m];
            if (l.TargetSeg < seg || (l.TargetSeg == seg && l.TargetSlot < slot)) lo = m + 1; else hi = m;
        }
        for (int i = lo; i < rev.Length; i++)
        {
            var link = rev[i];
            if (link.TargetSeg != seg || link.TargetSlot != slot) break;
            if (link.FromSeg >= set.Segments.Length) continue;
            var from = set.Segments[link.FromSeg];
            if (link.Foreign >= from.ForeignCount) continue;
            var (_, book, hint) = from.ForeignRecord(link.Foreign);
            if (book < from.Books.Length) output.Add(new RecordRef(from.Books[book].Name, hint, window, null));
        }
        return FinishRecords(output, books, penalties);
    }

    private static List<RecordRef> SnapshotRecords(Oxv segment, List<OxvOcc> snapshot, IReadOnlySet<string>? books, ScanPenalties penalties)
    {
        var admitted = new List<((int, uint, byte, uint) Rank, RecordRef R)>();
        var other = new List<((int, uint, byte, uint) Rank, RecordRef R)>();
        var group = new List<OxvOcc>();
        void Flush()
        {
            if (group.Count == 0) return;
            uint b = group[0].Book;
            if (b >= segment.Books.Length) { group.Clear(); return; }
            string name = segment.Books[b].Name;
            var selected = books == null || books.Contains(name) ? admitted : other;
            for (int round = 0; round < group.Count; round++)
            {
                var row = group[round];
                var rank = (round, PenaltySortKey(row.Window, penalties), row.Window, row.Book);
                int at = 0;
                while (at < selected.Count && selected[at].Rank.CompareTo(rank) < 0) at++; // partition_point (sorted list)
                if (at < MaxRecordsPerHit)
                {
                    selected.Insert(at, (rank, new RecordRef(name, row.Hint, row.Window, row.Anchor)));
                    if (selected.Count > MaxRecordsPerHit) selected.RemoveRange(MaxRecordsPerHit, selected.Count - MaxRecordsPerHit);
                }
            }
            group.Clear();
        }
        uint? current = null;
        foreach (var row in snapshot)
        {
            if (current != row.Book) { Flush(); current = row.Book; }
            var rowRank = (PenaltySortKey(row.Window, penalties), row.Window);
            int at = 0;
            while (at < group.Count && (PenaltySortKey(group[at].Window, penalties), group[at].Window).CompareTo(rowRank) <= 0) at++;
            if (at < MaxRecordsPerHit)
            {
                group.Insert(at, row);
                if (group.Count > MaxRecordsPerHit) group.RemoveRange(MaxRecordsPerHit, group.Count - MaxRecordsPerHit);
            }
        }
        Flush();
        return admitted.Concat(other).Take(MaxRecordsPerHit).Select(x => x.R).ToList();
    }

    /// <summary>scan.rs finish_records: a frequent parent must not crowd every other book out of the cap.</summary>
    private static List<RecordRef> FinishRecords(List<RecordRef> records, IReadOnlySet<string>? books, ScanPenalties penalties)
    {
        int n = records.Count;
        // Rust's sort_by_key is stable: equal keys keep their order (the index breaks ties)
        var order = new (uint Penalty, byte Window, int I)[n];
        for (int i = 0; i < n; i++) order[i] = (PenaltySortKey(records[i].Window, penalties), records[i].Window, i);
        Array.Sort(order);
        var rounds = new Dictionary<string, int>(StringComparer.Ordinal);
        var ranked = new (int Other, int Round, int I, RecordRef R)[n];
        for (int i = 0; i < n; i++)
        {
            var r = records[order[i].I];
            rounds.TryGetValue(r.Book, out int round);
            rounds[r.Book] = round + 1;
            ranked[i] = (books != null && !books.Contains(r.Book) ? 1 : 0, round, i, r);
        }
        Array.Sort(ranked, static (a, b) => a.Other != b.Other ? a.Other - b.Other : a.Round != b.Round ? a.Round - b.Round : a.I - b.I);
        var output = new List<RecordRef>(Math.Min(n, MaxRecordsPerHit));
        for (int i = 0; i < n && i < MaxRecordsPerHit; i++) output.Add(ranked[i].R);
        return output;
    }

    public static float?[] ScoreSlots(VectorSet set, PreparedQuery query, IReadOnlyList<SlotRef> slots, CancellationToken cancel)
    {
        cancel.ThrowIfCancellationRequested();
        return WithScorer(set, query, scorer =>
        {
            var output = new float?[slots.Count];
            for (int i = 0; i < slots.Count; i++)
            {
                if (i % CheckInterval == 0) cancel.ThrowIfCancellationRequested();
                var wanted = slots[i];
                if (wanted.Seg >= set.Segments.Length) continue;
                var segment = set.Segments[wanted.Seg];
                if (wanted.Slot >= segment.SlotCount || set.IsDeleted(wanted.Seg, wanted.Slot) || !SameText(segment.Key(wanted.Slot), wanted.Key))
                    continue;
                output[i] = scorer.Score(RankOf(segment, scorer, wanted.Slot));
            }
            return output;
        });
    }
}
