using System.Buffers.Binary;
using System.Security.Cryptography;
using KitveiHakodesh.Semantic.ChunkKeys;

namespace KitveiHakodesh.Semantic.Otzaria;

/// <summary>A semantic search by line (the engine's set.rs <c>LineSearch</c>, Otzaria-compat off).</summary>
public sealed class OtzariaLineSearch
{
    /// <summary>Lines to return (the scan keeps this many vectors, Otzaria's top_k).</summary>
    public int K { get; init; } = 10;
    /// <summary>Only these books (seforim.db ids). Null = every book.</summary>
    public IReadOnlyCollection<long>? Books { get; init; }
    /// <summary>Scan threads; 0 = Otzaria's default (half the cores, at most eight).</summary>
    public int Threads { get; init; }
    public float WindowPenalty { get; init; } = VectorSet.DefaultWindowPenalty;
    public float AliasPenalty { get; init; } = VectorSet.DefaultWindowPenalty;
}

/// <summary>One line found: the vector's similarity minus the occurrence's penalty; <c>Chunk</c> 0 the line's first
/// window, n its n-th, <see cref="OtzariaLineResult.ChunkBorrowed"/> a short line found through a neighbour's vector.</summary>
public readonly record struct OtzariaLineHit(long LineId, long BookId, float Score, uint Chunk);

/// <summary>A line search's answer and counts (the engine's <c>SemanticResult</c>).</summary>
public sealed record OtzariaLineResult(IReadOnlyList<OtzariaLineHit> Hits, ulong Vectors, ulong Records, ulong Unmapped,
    ulong Scanned, int Threads, ulong Generation)
{
    /// <summary>oxv.rs <c>CHUNK_BORROWED</c>.</summary>
    public const uint ChunkBorrowed = 1u << 31;
}

/// <summary>
/// Otzaria's semantic search by line: the exact scan of the vector set (<see cref="VectorSet.Scan"/>), its vectors
/// resolved to live lines of seforim.db through the chunk-key store (port of the engine's otzaria-semantic
/// <c>semantic.rs</c> <c>semantic_search</c>, seforim-vectors set.rs <c>search_lines</c> and
/// <c>semantic_resolver.rs</c> <c>LiveResolver::resolve</c>, Otzaria-compat off, at engine pin a0979552).
/// The store stands in for the index's <c>chunk_key</c> / <c>window_keys</c> columns; a book's rows are read only
/// when a search names it, and only while that search runs. Texts are read from the library (the caller's
/// seforim.db) only for a window of a row's 256th piece or later (the column holds none there).
/// A recipe the store does not key (Daas p256) is resolved from line texts as the engine does without the column
/// (<c>key_at</c> / <c>window_of</c> recomputed by <see cref="RecipeChunker"/>, rows read alone when every row of
/// the book is one line: <c>by_row</c>), only within the reach of each record's hint. Pardes's recipe (no Otzaria
/// set uses it) throws <see cref="NotSupportedException"/>.
/// </summary>
public sealed class OtzariaLineSearcher
{
    // seforim-vectors scan.rs MAX_RECORDS_PER_HIT (= the most lines one hit resolves to), resolver constants
    private const int MaxLinesPerHit = VectorScan.MaxRecordsPerHit;
    private const int RecomputeReach = 16;
    private const int MaxFailedRepeats = 16;
    private const int MovedCache = 1024;
    private const int MaxMovedPlaces = 1024;
    private const byte AliasWindow = 255;

    private readonly VectorSet _set;
    private readonly ChunkKeyStore _store;
    private readonly IChunkKeyLibrary _library;
    private readonly RecipeChunker _chunker;
    // semantic_resolver.rs LiveResolver::new: `column` (= `windows`: the store holds window keys) and `by_row`
    private readonly bool _column, _byRow;
    private readonly object _lock = new();
    // where each value a pass over the whole store looked for was found (the engine's `moved` LRU, in memory, small)
    private readonly Dictionary<ulong, LinkedListNode<(ulong Value, Place[] Places)>> _moved = new();
    private readonly LinkedList<(ulong Value, Place[] Places)> _movedOrder = new();

    /// <summary>Passes over the whole store made (tests).</summary>
    public int Passes { get; private set; }

    /// <param name="set">The open vector set.</param>
    /// <param name="store">The chunk keys of the library the search resolves to (built for this library).</param>
    /// <param name="library">The library's rows (read only for texts the store cannot answer).</param>
    public OtzariaLineSearcher(VectorSet set, ChunkKeyStore store, IChunkKeyLibrary library)
    {
        _set = set;
        _store = store;
        _library = library;
        ulong chunking = set.ChunkingIdentity ?? ChunkRecipes.Production;
        if (!ChunkRecipes.IsKnown(chunking))
            throw new NotSupportedException($"chunking identity {chunking} is not a recipe this build implements");
        _chunker = RecipeChunker.ByIdentity(chunking)
            ?? throw new NotSupportedException("Pardes's recipe in an Otzaria set is not ported (no Otzaria set uses it)");
        // semantic_resolver.rs LiveResolver::new: `column` when the store's recipe (production) keys this one
        _column = ChunkRecipes.AnchorOf(chunking) == ChunkRecipes.ProductionAnchor;
        _byRow = !_column && _chunker.NormalizationVersion != 1;
    }

    /// <summary>The library changed: places found by passes over the store are let go.</summary>
    public void LibraryChanged()
    {
        lock (_lock) { _moved.Clear(); _movedOrder.Clear(); }
    }

    /// <summary>Whether the store holds book set name <paramref name="name"/> (<c>id:&lt;book id&gt;</c>).</summary>
    public bool HoldsBook(string name) => BookIdOf(name) is long id && _store.TryGetRowCount(id, out _);

    /// <summary>The vector set's info, with the books the store holds.</summary>
    public VectorSetInfo Info() => _set.Info(HoldsBook);

    /// <summary>semantic.rs <c>semantic_search</c>: the top <c>options.K</c> lines for <paramref name="query"/> (the
    /// set's width; scaled to unit length here when it is not one), best first, one result per line.</summary>
    public OtzariaLineResult Search(ReadOnlySpan<float> query, OtzariaLineSearch options, CancellationToken cancel = default)
    {
        double norm = 0;
        foreach (float x in query) norm += (double)x * x;
        norm = Math.Sqrt(norm);
        float[]? unit = null;
        if (Math.Abs(norm - 1.0) > 1e-4)
        {
            if (!(double.IsFinite(norm) && norm > 0)) throw new ArgumentException("a zero or non-finite vector");
            unit = new float[query.Length];
            for (int i = 0; i < query.Length; i++) unit[i] = (float)(query[i] / norm);
        }
        ReadOnlySpan<float> q = unit ?? query;

        // set.rs scan_lines
        HashSet<string>? names = null;
        if (options.Books != null)
        {
            names = new HashSet<string>(StringComparer.Ordinal);
            foreach (long id in options.Books) names.Add(BookName(id));
        }
        int threads = options.Threads == 0 ? VectorScan.DefaultThreads() : options.Threads;
        if ((names != null && names.Count == 0) || options.K == 0)
            return new OtzariaLineResult([], 0, 0, 0, 0, threads, _set.Generation);
        var request = new ScanRequest(options.K, names, threads);
        var penalties = new ScanPenalties(options.WindowPenalty, options.AliasPenalty);
        ulong scanned = _set.SlotsToScan(names);
        var hits = _set.Scan(q, request, penalties, null, cancel);
        ulong records = 0;
        foreach (var h in hits)
            foreach (var r in h.Records)
                if (names == null || names.Contains(r.Book)) records++;
        if (hits.Count == 0)
            return new OtzariaLineResult([], 0, records, 0, scanned, threads, _set.Generation);
        // ScannedLines::resolve, cut to k
        var lines = Resolve(hits, names, options, cancel, out ulong unresolved);
        if (lines.Count > options.K) lines.RemoveRange(options.K, lines.Count - options.K);
        return new OtzariaLineResult(lines, (ulong)hits.Count, records, unresolved, scanned, threads, _set.Generation);
    }

    // ── one search's resolution (LiveResolver, Otzaria-compat off) ────────────────────────────────────────────

    /// <summary>A place of the library: a book's position (a row's newline piece).</summary>
    private readonly record struct Place(long Book, int Position);

    /// <summary>One book's lines in order (semantic_resolver.rs BookLines): a position per newline piece of each row
    /// (a row of none has one, without a value).</summary>
    private sealed class BookLines
    {
        public long Id;
        public long[] LineIds = [];
        public int[] Rows = [];
        public int[] Subs = [];
        public ulong[] Values = [];          // 0 = none
        public int[] WindowStart = [];       // window keys of position p: WindowKeys[WindowStart[p] .. WindowStart[p + 1]]
        public ulong[] WindowKeys = [];
        public int[] RowStart = [];          // first position of each row
        public Dictionary<ulong, int[]>? Repeats;
        public (ulong Value, int Position)[]? Anchors;
        public Dictionary<(int Row, int Sub), (string Text, ulong Section)>? Texts;   // book_texts (whole book)
        public Dictionary<int, (string Text, bool Heading)?>? RowTexts;                // row_texts (null: whole book)
        public bool Single;                                                            // every row one line
        public int Count => LineIds.Length;
    }

    private sealed class Pass
    {
        public readonly Dictionary<long, BookLines?> Books = new();
    }

    private BookLines? Book(Pass pass, long id)
    {
        if (pass.Books.TryGetValue(id, out var cached)) return cached;
        var read = _store.ReadBook(id);
        BookLines? lines = read == null ? null : Lines(read);
        pass.Books[id] = lines;
        return lines;
    }

    private static BookLines? Lines(ChunkKeyBook read)
    {
        var c = read.Columns;
        int rows = read.RowCount;
        if (rows == 0) return null;
        int n = 0;
        // semantic_resolver.rs `single &= values.len() == 1`: a row without a value (no Otzaria line) is not one
        bool single = true;
        for (int r = 0; r < rows; r++)
        {
            int count = c.PieceOffsets[r + 1] - c.PieceOffsets[r];
            n += Math.Max(1, count);
            single &= count == 1;
        }
        var b = new BookLines
        {
            Id = read.BookId, LineIds = new long[n], Rows = new int[n], Subs = new int[n], Values = new ulong[n],
            WindowStart = new int[n + 1], RowStart = new int[rows], WindowKeys = c.WindowKeys,
        };
        int p = 0;
        b.Single = single;
        for (int r = 0; r < rows; r++)
        {
            b.RowStart[r] = p;
            int first = c.PieceOffsets[r], count = c.PieceOffsets[r + 1] - first;
            for (int sub = 0; sub < Math.Max(1, count); sub++, p++)
            {
                b.LineIds[p] = read.LineIds[r];
                b.Rows[p] = r;
                b.Subs[p] = sub;
                if (count > 0)
                {
                    b.Values[p] = c.ChunkKeys[first + sub];
                    b.WindowStart[p] = c.WindowOffsets[first + sub];
                    b.WindowStart[p + 1] = c.WindowOffsets[first + sub + 1];
                }
                else b.WindowStart[p + 1] = b.WindowStart[p];
            }
        }
        return b;
    }

    private static int? PositionOf(BookLines b, uint ordinal) => ordinal < (uint)b.Count ? (int)ordinal : null;

    /// <summary>The positions by distance from <paramref name="centre"/>: centre, centre - 1, centre + 1, ...</summary>
    private static IEnumerable<int> ByDistance(BookLines b, int centre)
    {
        int len = b.Count;
        for (int step = 0; step < Math.Max(len, 1); step++)
        {
            if (step > 0 && centre - step >= 0) yield return centre - step;
            if (centre + step < len) yield return centre + step;
        }
    }

    private ulong? ColumnValue(BookLines b, int p) => _column && b.Values[p] != 0 ? b.Values[p] : null;

    /// <summary>window_of: which window past the first of the line at <paramref name="p"/> holds the key.</summary>
    private byte? WindowOf(BookLines b, int p, OxvKey key)
    {
        if (_column && b.Subs[p] <= byte.MaxValue)
        {
            byte piece = (byte)b.Subs[p];
            for (int i = b.WindowStart[p]; i < b.WindowStart[p + 1]; i++)
            {
                byte? w = WindowInColumn(b.WindowKeys[i], key, piece);
                if (w != null) return w;
            }
            return null;
        }
        // no column (or a piece past 255, none written): the windows of its text standing alone
        var alone = new[] { new RecipeChunker.Line(Texts(b, p, p + 1)[0].Text, 0) };
        foreach (var (w, k) in _chunker.WindowKeys(alone, 0))
            if (w > 0 && VectorScan.SameText(k, key)) return w;
        return null;
    }

    /// <summary>key_at: the window-0 key of the line at <paramref name="p"/>, recomputed from its text and its
    /// neighbours' within the recipe's context.</summary>
    private OxvKey? KeyAt(BookLines b, int p)
    {
        int reach = _chunker.ContextWindowLines;
        int start = Math.Max(0, p - reach), end = Math.Min(b.Count, p + reach + 1);
        string? t = _chunker.EmbeddedText(Texts(b, start, end), p - start);
        return t == null ? null : RecipeChunker.KeyOf(t);
    }

    /// <summary>texts: positions <paramref name="start"/> .. <paramref name="end"/> (text, section), from their own
    /// rows (<c>by_row</c>, a book of one line per row; sections counted from the range's start), else from the
    /// whole book.</summary>
    private List<RecipeChunker.Line> Texts(BookLines b, int start, int end)
    {
        if (_byRow && b.Single && RowTextsOf(b, start, end) is { } rows) return rows;
        WholeTexts(b);
        var outp = new List<RecipeChunker.Line>(end - start);
        for (int p = start; p < end; p++)
            outp.Add(b.Texts!.TryGetValue((b.Rows[p], b.Subs[p]), out var t) ? new(t.Text, t.Section) : new("", 0));
        return outp;
    }

    /// <summary>row_texts: the rows of the range each prepared alone (read from the library only once per search);
    /// null when one of them only its whole book's read prepares (a first row with a BOM).</summary>
    private List<RecipeChunker.Line>? RowTextsOf(BookLines b, int start, int end)
    {
        b.RowTexts ??= new();
        int first = -1, last = -1;
        for (int p = start; p < end; p++)
            if (!b.RowTexts.ContainsKey(p)) { if (first < 0) first = p; last = p; }
        if (first >= 0)
        {
            var read = _library.RowsOfBook(b.Id, first, last - first + 1);
            for (int i = 0; i < read.Count; i++)
            {
                int p = first + i;
                if (b.RowTexts.ContainsKey(p)) continue;
                var row = read[i];
                bool bom = p == 0 && row.Content.AsSpan().StartsWith((ReadOnlySpan<byte>)[0xEF, 0xBB, 0xBF]);
                (string, bool)? prepared = null;
                if (!bom)
                {
                    var lines = OtzariaChunker.BookLinesFrom([row], p, out _);
                    if (lines.Count > 0) prepared = (lines[0].Text, lines[0].Section > 0);
                }
                b.RowTexts[p] = prepared;
            }
        }
        ulong section = 0;
        var outp = new List<RecipeChunker.Line>(end - start);
        for (int p = start; p < end; p++)
        {
            if (!b.RowTexts.TryGetValue(p, out var t) || t is not { } text) return null;
            if (text.Heading) section++;
            outp.Add(new(text.Text, section));
        }
        return outp;
    }

    /// <summary>chunker.rs window_in_column.</summary>
    private static byte? WindowInColumn(ulong value, OxvKey key, byte piece)
    {
        byte window = (byte)(value & 0xFF);
        return (value & ~0xFFFFUL) == (key.Lo & ~0xFFFFUL) && (byte)(value >> 8) == piece && window > 0 ? window : null;
    }

    /// <summary>book_texts: the book's lines as Otzaria indexes them, read whole (kept for this search).</summary>
    private void WholeTexts(BookLines b)
    {
        if (b.Texts != null) return;
        b.Texts = new();
        int lastRow = -1, sub = 0;
        foreach (var line in OtzariaChunker.BookLines(_library.RowsOfBook(b.Id)))
        {
            sub = line.Row == lastRow ? sub + 1 : 0;
            lastRow = line.Row;
            b.Texts[(line.Row, sub)] = (line.Text, line.Section);
        }
    }

    /// <summary>holds0: whether the line at <paramref name="p"/> holds the key as its first window (Otzaria-compat
    /// off: the column's value, or the key recomputed from the text without the column).</summary>
    private bool Holds0(BookLines b, int p, OxvKey key) =>
        _column ? ColumnValue(b, p) == key.Lo : KeyAt(b, p) is { } k && VectorScan.SameText(k, key);

    /// <summary>record_at: the window of the line at <paramref name="p"/> that holds the record's key.</summary>
    private byte? RecordAt(BookLines b, int p, OxvKey key, RecordRef record)
    {
        if (record.Window == AliasWindow)
            return record.Anchor is { } anchor && Holds0(b, p, anchor) ? AliasWindow : null;
        if (record.Window == 0) return Holds0(b, p, key) ? (byte)0 : null;
        return WindowOf(b, p, key);
    }

    /// <summary>anchor_candidates: the positions whose column holds <paramref name="value"/>, nearest the hint first.</summary>
    private List<int> AnchorCandidates(BookLines b, ulong value, uint hint)
    {
        if (!_column) return [];
        if (b.Anchors == null)
        {
            var v = new List<(ulong, int)>();
            for (int p = 0; p < b.Count; p++) if (b.Values[p] != 0) v.Add((b.Values[p], p));
            v.Sort();
            b.Anchors = [.. v];
        }
        var a = b.Anchors;
        int lo = 0, hi = a.Length;
        while (lo < hi) { int mid = (lo + hi) >>> 1; if (a[mid].Value < value) lo = mid + 1; else hi = mid; }
        var outp = new List<int>();
        for (int i = lo; i < a.Length && a[i].Value == value; i++) outp.Add(a[i].Position);
        SortByHint(outp, hint);
        return outp;
    }

    private static void SortByHint(List<int> positions, uint hint) =>
        positions.Sort((x, y) =>
        {
            int c = AbsDiff((uint)x, hint).CompareTo(AbsDiff((uint)y, hint));
            return c != 0 ? c : x.CompareTo(y);
        });

    private static uint AbsDiff(uint a, uint b) => a > b ? a - b : b - a;

    /// <summary>search_record: up to <paramref name="limit"/> lines of the book not taken holding the record's key.</summary>
    private List<(int P, byte W)> SearchRecord(BookLines b, OxvKey key, RecordRef record, int limit, HashSet<Place> taken)
    {
        if (record.Window == AliasWindow)
        {
            if (record.Anchor is not { } anchor) return [];
            var line = record with { Window = 0, Anchor = anchor };
            var found = SearchRecord(b, anchor, line, limit, taken);
            for (int i = 0; i < found.Count; i++) found[i] = (found[i].P, AliasWindow);
            return found;
        }
        if (record.Window == 0 && _column)
        {
            var outp = new List<(int, byte)>();
            foreach (int p in AnchorCandidates(b, key.Lo, record.Hint))
            {
                if (outp.Count == limit) break;
                if (!taken.Contains(new Place(b.Id, p))) outp.Add((p, 0));
            }
            return outp;
        }
        if (record.Anchor is { } a && record.Window > 0 && _column)
        {
            var candidates = AnchorCandidates(b, a.Lo, record.Hint);
            if (PositionOf(b, record.Hint) is int h && !candidates.Contains(h)) candidates.Add(h);
            SortByHint(candidates, record.Hint);
            var found = new List<(int, byte)>();
            foreach (int p in candidates)
            {
                if (found.Count == limit) break;
                if (taken.Contains(new Place(b.Id, p))) continue;
                if (RecordAt(b, p, key, record) is byte w) found.Add((p, w));
            }
            if (found.Count > 0) return found;
        }
        return SearchBook(b, key, record.Window, record.Hint, limit, taken);
    }

    /// <summary>search_book: by column over the whole book, or a window within the reach.</summary>
    private List<(int P, byte W)> SearchBook(BookLines b, OxvKey key, byte window, uint hint, int limit, HashSet<Place> taken)
    {
        int centre = (int)Math.Min(hint, (uint)(b.Count - 1));
        var outp = new List<(int, byte)>();
        if (window > 0)
        {
            int seen = 0;
            foreach (int p in ByDistance(b, centre))
            {
                if (seen++ == 2 * RecomputeReach + 1 || outp.Count == limit) break;
                if (taken.Contains(new Place(b.Id, p))) continue;
                if (WindowOf(b, p, key) is byte w) outp.Add((p, w));
            }
            return outp;
        }
        if (_column)
        {
            foreach (int p in ByDistance(b, centre))
            {
                if (outp.Count == limit) break;
                if (!taken.Contains(new Place(b.Id, p)) && ColumnValue(b, p) == key.Lo) outp.Add((p, 0));
            }
            return outp;
        }
        // no column: the keys recomputed within the reach, nearest the hint first
        int start = Math.Max(0, centre - RecomputeReach), end = Math.Min(b.Count, centre + RecomputeReach + 1);
        for (int p = start; p < end; p++)
            if (!taken.Contains(new Place(b.Id, p)) && KeyAt(b, p) is { } k && VectorScan.SameText(k, key)) outp.Add((p, 0));
        outp.Sort((x, y) =>
        {
            int c = Math.Abs(x.Item1 - centre).CompareTo(Math.Abs(y.Item1 - centre));
            return c != 0 ? c : x.Item1.CompareTo(y.Item1);
        });
        if (outp.Count > limit) outp.RemoveRange(limit, outp.Count - limit);
        return outp;
    }

    /// <summary>repeats: every column value more than one line of the book holds.</summary>
    private Dictionary<ulong, int[]> RepeatsOf(BookLines b)
    {
        if (b.Repeats != null) return b.Repeats;
        var values = new List<(ulong V, int P)>();
        for (int p = 0; p < b.Count; p++) if (b.Values[p] != 0) values.Add((b.Values[p], p));
        values.Sort();
        var map = new Dictionary<ulong, int[]>();
        for (int i = 0; i < values.Count;)
        {
            int j = i;
            while (j < values.Count && values[j].V == values[i].V) j++;
            if (j - i > 1)
            {
                var ps = new int[j - i];
                for (int k = i; k < j; k++) ps[k - i] = values[k].P;
                map[values[i].V] = ps;
            }
            i = j;
        }
        return b.Repeats = map;
    }

    /// <summary>repeats_of (with the column): the other lines of the book holding the key as <paramref name="p"/>
    /// does; a window's held to its windows within the budget.</summary>
    private List<int> Repeats(BookLines b, int p, OxvKey key, byte window, int limit, HashSet<Place> taken, ref int budget)
    {
        var found = new List<int>();
        if (ColumnValue(b, p) is not ulong value || !RepeatsOf(b).TryGetValue(value, out var positions)) return found;
        foreach (int other in positions)
        {
            if (other == p || taken.Contains(new Place(b.Id, other))) continue;
            if (window == 0)
            {
                if (found.Count == limit) break;
                found.Add(other);
                continue;
            }
            if (found.Count == limit || budget == 0) break;
            if (WindowOf(b, other, key) != null) found.Add(other);
            else budget--;
        }
        return found;
    }

    private sealed record Found(int Hit, long LineId, long BookId, byte Window);

    /// <summary>LiveResolver::resolve (semantic_resolver.rs), step for step, Otzaria-compat off.</summary>
    private List<OtzariaLineHit> Resolve(List<VectorHit> hits, HashSet<string>? books, OtzariaLineSearch options,
        CancellationToken cancel, out ulong unresolvedRecords)
    {
        bool Admitted(string name) => books == null || books.Contains(name);
        var pass = new Pass();
        BookLines? BookNamed(string name) => BookIdOf(name) is long id ? Book(pass, id) : null;
        // prefetch: the books the hits name
        var names = new SortedSet<string>(StringComparer.Ordinal);
        foreach (var h in hits) foreach (var r in h.Records) if (Admitted(r.Book)) names.Add(r.Book);
        foreach (var n in names) BookNamed(n);

        var lines = new List<Found>();
        var taken = new HashSet<Place>();
        var unresolved = new List<int>();
        unresolvedRecords = 0;
        for (int hitIndex = 0; hitIndex < hits.Count; hitIndex++)
        {
            cancel.ThrowIfCancellationRequested();
            var hit = hits[hitIndex];
            taken.Clear();
            var key = hit.Key;
            int emitted = 0;
            var found = new List<(BookLines B, int P, byte W)>();
            var missed = new List<(BookLines B, RecordRef R)>();
            void Push(BookLines b, int p, byte w) => lines.Add(new Found(hitIndex, b.LineIds[p], b.Id, w));
            // one line for each record: at its hint, or the nearest of its book
            foreach (var record in hit.Records)
            {
                if (emitted == MaxLinesPerHit) break;
                if (!Admitted(record.Book)) continue;
                if (BookNamed(record.Book) is not { } b) continue;
                (int P, byte W)? at = null;
                if (PositionOf(b, record.Hint) is int hp && RecordAt(b, hp, key, record) is byte w0) at = (hp, w0);
                if (at is not { } a) { missed.Add((b, record)); continue; }
                if (!taken.Add(new Place(b.Id, a.P))) continue;
                Push(b, a.P, a.W);
                emitted++;
                found.Add((b, a.P, a.W));
            }
            var searched = new HashSet<long>();
            foreach (var (b, record) in missed)
            {
                if (emitted == MaxLinesPerHit) break;
                if (_column && record.Window == 0 && !searched.Add(b.Id)) continue;
                var first = SearchRecord(b, key, record, 1, taken);
                if (first.Count > 0)
                {
                    var (p, w) = first[0];
                    taken.Add(new Place(b.Id, p));
                    Push(b, p, w);
                    emitted++;
                    found.Add((b, p, w));
                }
            }
            // each book's other lines of the text, in the order its first was found
            int budget = MaxFailedRepeats;
            int room = MaxLinesPerHit - emitted;
            var repeats = new List<List<int>>();
            foreach (var (b, p, window) in found)
            {
                if (room == 0) break;
                List<int> held;
                if (window == AliasWindow)
                {
                    held = new List<int>();
                    if (ColumnValue(b, p) is ulong anchor)
                        foreach (int o in AnchorCandidates(b, anchor, (uint)p))
                        {
                            if (held.Count == room) break;
                            if (!taken.Contains(new Place(b.Id, o))) held.Add(o);
                        }
                }
                else held = Repeats(b, p, key, window, room, taken, ref budget);
                foreach (int o in held) taken.Add(new Place(b.Id, o));
                room -= held.Count;
                repeats.Add(held);
            }
            for (int i = 0; i < repeats.Count; i++)
            {
                var (b, _, window) = found[i];
                var held = repeats[i];
                held.Sort();
                foreach (int other in held)
                {
                    byte w = window switch
                    {
                        0 => 0,
                        AliasWindow => AliasWindow,
                        _ => WindowOf(b, other, key) ?? window,
                    };
                    Push(b, other, w);
                    emitted++;
                }
            }
            if (emitted == 0)
            {
                foreach (var r in hit.Records) if (Admitted(r.Book)) unresolvedRecords++;
                if (hit.Records.Any(r => r.Window == 0)) unresolved.Add(hitIndex);
            }
        }
        // the text moved to another book: one pass over the whole store
        if (_column && unresolved.Count > 0)
        {
            var wanted = new HashSet<ulong>();
            foreach (int h in unresolved) if (hits[h].Key.Lo != 0) wanted.Add(hits[h].Key.Lo);
            var places = MovedPlaces(wanted, cancel);
            foreach (int h in unresolved)
            {
                taken.Clear();
                var key = hits[h].Key;
                if (!places.TryGetValue(key.Lo, out var at)) continue;
                int emitted = 0;
                var seenBooks = new HashSet<long>();
                var others = new List<(BookLines B, int P)>();
                foreach (var place in at)
                {
                    if (emitted == MaxLinesPerHit) break;
                    if (taken.Contains(place)) continue;
                    if (Book(pass, place.Book) is not { } b) continue;
                    if (!Admitted(BookName(b.Id))) continue;
                    if (seenBooks.Contains(b.Id)) { others.Add((b, place.Position)); continue; }
                    taken.Add(place);
                    lines.Add(new Found(h, b.LineIds[place.Position], b.Id, 0));
                    emitted++;
                    seenBooks.Add(b.Id);
                }
                others.Sort((x, y) => x.B.Id != y.B.Id ? x.B.Id.CompareTo(y.B.Id) : x.P.CompareTo(y.P));
                foreach (var (b, p) in others)
                {
                    if (emitted == MaxLinesPerHit) break;
                    var place = new Place(b.Id, p);
                    if (taken.Add(place))
                    {
                        lines.Add(new Found(h, b.LineIds[p], b.Id, 0));
                        emitted++;
                    }
                }
            }
        }
        // occurrence penalties decide which hit is best for a line (a stable sort, best first)
        float Score(Found f)
        {
            var hit = hits[f.Hit];
            float penalty = f.Window switch { 0 => 0f, AliasWindow => options.AliasPenalty, _ => hit.WindowPenalty };
            float raised = hit.Score + hit.AppliedPenalty;
            return raised - penalty;
        }
        var scored = new (float Score, int Order, Found F)[lines.Count];
        for (int i = 0; i < lines.Count; i++) scored[i] = (Score(lines[i]), i, lines[i]);
        Array.Sort(scored, (x, y) =>
        {
            int c = TotalOrder(y.Score).CompareTo(TotalOrder(x.Score));
            return c != 0 ? c : x.Order.CompareTo(y.Order);
        });
        var seen = new HashSet<long>();
        var outp = new List<OtzariaLineHit>(scored.Length);
        foreach (var (score, _, f) in scored)
            if (seen.Add(f.LineId))
                outp.Add(new OtzariaLineHit(f.LineId, f.BookId, score, f.Window == AliasWindow ? OtzariaLineResult.ChunkBorrowed : f.Window));
        return outp;
    }

    /// <summary>f32::total_cmp as an integer order.</summary>
    private static int TotalOrder(float f)
    {
        int bits = BitConverter.SingleToInt32Bits(f);
        return bits ^ (int)((uint)(bits >> 31) >> 1);
    }

    /// <summary>moved_places: where each value is held anywhere in the library (kept for the next searches).</summary>
    private Dictionary<ulong, Place[]> MovedPlaces(HashSet<ulong> values, CancellationToken cancel)
    {
        var found = new Dictionary<ulong, Place[]>();
        var wanted = new HashSet<ulong>();
        lock (_lock)
        {
            foreach (ulong v in values)
            {
                if (_moved.TryGetValue(v, out var node))
                {
                    _movedOrder.Remove(node);
                    _movedOrder.AddFirst(node);
                    found[v] = node.Value.Places;
                }
                else wanted.Add(v);
            }
        }
        if (wanted.Count == 0) return found;
        var passed = FindEverywhere(wanted, cancel);
        lock (_lock)
        {
            Passes++;
            foreach (ulong v in wanted)
            {
                var places = passed.TryGetValue(v, out var p) ? p : [];
                if (_moved.TryGetValue(v, out var old)) { _movedOrder.Remove(old); _moved.Remove(v); }
                _moved[v] = _movedOrder.AddFirst((v, places));
                while (_moved.Count > MovedCache)
                {
                    var last = _movedOrder.Last!;
                    _movedOrder.RemoveLast();
                    _moved.Remove(last.Value.Value);
                }
                found[v] = places;
            }
        }
        return found;
    }

    /// <summary>find_everywhere: one pass over every book's keys (read one book at a time, let go after it), each
    /// value's places, each book's first lines before any book's second (FairPlaces).
    /// Books are met in ascending book id (the store's order). The engine meets them in its index's segment order
    /// (tantivy's segment readers, then documents): not a defined order (segment merges change it). Book id is the
    /// defined order the engine already uses for the rest of a moved text's lines (`others` by book id); it decides
    /// which books' lines fill the caps (MAX_MOVED_PLACES books, MAX_LINES_PER_HIT lines) and the order of equal
    /// scores when a moved text is held by several books.</summary>
    private Dictionary<ulong, Place[]> FindEverywhere(HashSet<ulong> wanted, CancellationToken cancel)
    {
        var fair = new Dictionary<ulong, FairPlaces>();
        foreach (long bookId in _store.BookIds)
        {
            cancel.ThrowIfCancellationRequested();
            var read = _store.ReadBook(bookId);
            if (read == null) continue;
            var c = read.Columns;
            int position = 0;
            for (int r = 0; r < read.RowCount; r++)
            {
                int first = c.PieceOffsets[r], count = c.PieceOffsets[r + 1] - first;
                for (int sub = 0; sub < count; sub++)
                {
                    ulong v = c.ChunkKeys[first + sub];
                    if (v == 0 || !wanted.Contains(v)) continue;
                    if (!fair.TryGetValue(v, out var places)) fair[v] = places = new FairPlaces();
                    places.Push(bookId, ((ulong)r << 8) | (uint)Math.Min(sub, 255), new Place(bookId, position + sub));
                }
                position += Math.Max(1, count);
            }
        }
        var outp = new Dictionary<ulong, Place[]>();
        foreach (var (v, p) in fair) outp[v] = p.IntoPlaces();
        return outp;
    }

    private sealed class FairPlaces
    {
        private readonly List<List<(ulong Rank, Place Place)>> _books = new();
        private readonly Dictionary<long, int> _order = new();

        public void Push(long book, ulong rank, Place place)
        {
            if (!_order.TryGetValue(book, out int at))
            {
                if (_books.Count >= MaxMovedPlaces) return;
                _books.Add(new());
                at = _order[book] = _books.Count - 1;
            }
            var places = _books[at];
            places.Add((rank, place));
            if (places.Count >= 2 * MaxLinesPerHit) FirstLines(places);
        }

        private static void FirstLines(List<(ulong Rank, Place Place)> places)
        {
            places.Sort((x, y) => x.Rank != y.Rank ? x.Rank.CompareTo(y.Rank) : x.Place.Position.CompareTo(y.Place.Position));
            if (places.Count > MaxLinesPerHit) places.RemoveRange(MaxLinesPerHit, places.Count - MaxLinesPerHit);
        }

        public Place[] IntoPlaces()
        {
            var ranked = new List<(int Rank, int Order, Place Place)>();
            for (int order = 0; order < _books.Count; order++)
            {
                var places = _books[order];
                FirstLines(places);
                for (int rank = 0; rank < places.Count; rank++) ranked.Add((rank, order, places[rank].Place));
            }
            ranked.Sort((x, y) => x.Rank != y.Rank ? x.Rank.CompareTo(y.Rank) : x.Order.CompareTo(y.Order));
            if (ranked.Count > MaxMovedPlaces) ranked.RemoveRange(MaxMovedPlaces, ranked.Count - MaxMovedPlaces);
            return [.. ranked.Select(x => x.Place)];
        }
    }

    /// <summary>semantic_resolver.rs book_name: the set's name of a library book.</summary>
    public static string BookName(long id) => "id:" + id.ToString(System.Globalization.CultureInfo.InvariantCulture);

    /// <summary>semantic_resolver.rs book_id_of (Rust's u64 parse: an optional '+', then digits).</summary>
    public static long? BookIdOf(string name)
    {
        if (!name.StartsWith("id:", StringComparison.Ordinal)) return null;
        var s = name.AsSpan(3);
        if (s.Length > 0 && s[0] == '+') s = s[1..];
        if (s.IsEmpty) return null;
        foreach (char ch in s) if (ch is < '0' or > '9') return null;
        return ulong.TryParse(s, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out ulong v)
            && v <= long.MaxValue ? (long)v : null;
    }
}

/// <summary>The chunking recipes the engine keys (seforim-vectors chunker.rs <c>ChunkerConfig</c>: production, its
/// anchor, Pardes, Daas p256), by identity.</summary>
internal static class ChunkRecipes
{
    // min_meaningful, context, max_chunk, min_embeddable, chunking, embedding text, normalization, window, overlap, max windows
    internal static readonly ulong[] ProductionFields = [20, 2, 512, 5, 2, 2, 1, 512, 128, 6];
    internal static readonly ulong[] ProductionAnchorFields = [20, 2, 512, 5, 1, 2, 1, 0, 0, 0];
    private static readonly ulong[] PardesFields = [20, 2, 512, 5, 2, 3, 2, 512, 128, 6];
    private static readonly ulong[] PardesAnchorFields = [20, 2, 512, 5, 1, 3, 2, 0, 0, 0];
    internal static readonly ulong[] DaasFields = [20, 2, 512, 5, 3, 3, 4, 512, 128, 255];

    public static readonly ulong Production = Identity(ProductionFields);
    public static readonly ulong ProductionAnchor = Identity(ProductionAnchorFields);
    private static readonly ulong Pardes = Identity(PardesFields);
    private static readonly ulong PardesAnchor = Identity(PardesAnchorFields);
    internal static readonly ulong Daas = Identity(DaasFields);

    /// <summary>keyed_chunking: production, its anchor, Pardes, Daas.</summary>
    public static bool IsKnown(ulong identity) =>
        identity == Production || identity == ProductionAnchor || identity == Pardes || identity == Daas;

    /// <summary>The identity of ChunkerConfig::anchor of a known recipe (Daas, version 3, is its own).</summary>
    public static ulong AnchorOf(ulong identity) =>
        identity == Production || identity == ProductionAnchor ? ProductionAnchor : identity == Pardes ? PardesAnchor : identity;

    /// <summary>ChunkerConfig::identity: SHA-256 of the fields (window fields from chunking version 2), first 8 bytes LE.</summary>
    private static ulong Identity(ulong[] f)
    {
        int n = f[4] >= 2 ? 10 : 7;
        var bytes = new byte[n * 8];
        for (int i = 0; i < n; i++) BinaryPrimitives.WriteUInt64LittleEndian(bytes.AsSpan(i * 8), f[i]);
        return BinaryPrimitives.ReadUInt64LittleEndian(SHA256.HashData(bytes));
    }
}
