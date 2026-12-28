using System.Text;
using System.Text.Json;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Search;

namespace KitveiHakodesh.Core.SeforimDbCatalog;

/// <summary>
/// The SEARCH half of <see cref="SeforimDbCatalogIndex"/> - and the open index's lifecycle,
/// because an open index is not a job, it is how the searcher holds its resource. The build
/// half and the class doc live in SeforimDbCatalogIndexer.cs; one type, two files,
/// because both halves share one lock and one open index.
/// </summary>
public sealed partial class SeforimDbCatalogIndex
{
    // ── Open / release ──────────────────────────────────────────────────────────

    /// <summary>The open index with a reference count: the owner holds one reference and
    /// every search in flight (or ordered result held for paging) one more, so releasing the
    /// owner's reference while idle, or a rebuild replacing the index, never closes it under
    /// a search. The index closes when the last reference goes.</summary>
    internal sealed class IndexLease(DocumentsIndex index)
    {
        private int _refs = 1;
        private readonly ManualResetEventSlim _closed = new(false);
        public DocumentsIndex Index { get; } = index;

        /// <summary>Waits until the last reference is gone and the index closed.</summary>
        public bool WaitClosed(TimeSpan timeout) => _closed.Wait(timeout);

        public bool TryAcquire()
        {
            lock (this)
            {
                if (_refs == 0) return false;
                _refs++;
                return true;
            }
        }

        public void Release()
        {
            bool close;
            lock (this) close = --_refs == 0;
            if (!close) return;
            Index.Dispose();
            _closed.Set();
        }
    }

    /// <summary>Open the committed on-disk index if one exists. Idempotent; the index is
    /// opened once and reused. (During a build the open index is the one being built.)</summary>
    public bool TryOpenActive()
    {
        lock (_lock)
        {
            if (_lease is not null) return true;
            try
            {
                if (!File.Exists(Path.Combine(rootPath, "meta.json"))) return false;
                _lease = new IndexLease(DocumentsIndex.Open(rootPath));
                return true;
            }
            catch
            {
                return false;
            }
        }
    }

    /// <summary>A reference on the open index, released by the caller; false when none is open.</summary>
    private bool TryAcquireIndex(out IndexLease lease)
    {
        lock (_lock)
        {
            lease = _lease!;
            return _lease is not null && _lease.TryAcquire();
        }
    }

    /// <summary>Total docs in the open index (0 when none is open).</summary>
    public int DocCount()
    {
        TryOpenActive();
        if (!TryAcquireIndex(out var lease)) return 0;
        try { return (int)lease.Index.Info().NumDocs; }
        finally { lease.Release(); }
    }

    /// <summary>What this index keeps resident right now (diagnostics).</summary>
    public string DescribeResidentState()
    {
        lock (_lock)
            return $"reader={(_lease is null ? "closed" : "open")} writer={(_building ? "open" : "none")}";
    }

    /// <summary>
    /// Drop the open index so its retained state (term dictionaries, columns, caches) is freed
    /// while the service is idle — the catalog counterpart to clearing the SQLite pools. The
    /// next search reopens it lazily via <see cref="TryOpenActive"/>; the OS file cache still
    /// holds the hot index pages, so the reopen is cheap. A no-op while a build is writing
    /// into it. Returns true if the index was actually released.
    /// </summary>
    public bool ReleaseIdleReader()
    {
        lock (_lock)
        {
            if (_building) return false;      // build in flight — keep the index it writes
            if (_lease is null) return false; // nothing open
            // Drops only the OWNER's reference: a search that took its own keeps the index
            // open until it finishes.
            _lease.Release();
            _lease = null;
            return true;
        }
    }

    public void Dispose()
    {
        lock (_lock)
        {
            _lease?.Release();
            _lease = null;
        }
    }

    // ── Query trees (the engine's DocQuery JSON) ─────────────────────────────────

    /// <summary>Builds the engine's query JSON. Each method returns one node.</summary>
    internal static class Q
    {
        public static string Term(string field, string value) => $"{{\"type\":\"term\",\"field\":{Str(field)},\"value\":{Str(value)}}}";
        public static string TermU64(string field, ulong value) => $"{{\"type\":\"term\",\"field\":{Str(field)},\"value\":{value}}}";
        public static string Terms(string field, IEnumerable<string> values) => $"{{\"type\":\"terms\",\"field\":{Str(field)},\"values\":[{string.Join(",", values.Select(Str))}]}}";
        public static string Prefix(string field, string value) => $"{{\"type\":\"prefix\",\"field\":{Str(field)},\"value\":{Str(value)}}}";
        /// <summary>Lucene's FuzzyQuery(term, maxEdits): transpositions count one edit, no prefix, its 50 best terms
        /// over the whole index by similarity 1 - edits / min(length), terms of similarity 0 or less dropped.</summary>
        public static string Fuzzy(string field, string value, int distance) =>
            $"{{\"type\":\"fuzzy\",\"field\":{Str(field)},\"value\":{Str(value)},\"distance\":{distance},\"transposition\":true,\"max_expansions\":50,\"expansion_rank\":\"relative_similarity\"}}";
        public static string Const(string query, float score) =>
            $"{{\"type\":\"const\",\"score\":{score.ToString("R", System.Globalization.CultureInfo.InvariantCulture)},\"query\":{query}}}";
        public static string Bool(IEnumerable<string>? must = null, IEnumerable<string>? should = null, IEnumerable<string>? mustNot = null)
        {
            var sb = new StringBuilder("{\"type\":\"bool\"");
            void Part(string name, IEnumerable<string>? clauses)
            {
                if (clauses is null) return;
                var list = clauses.ToList();
                if (list.Count == 0) return;
                sb.Append(",\"").Append(name).Append("\":[").Append(string.Join(",", list)).Append(']');
            }
            Part("must", must);
            Part("should", should);
            Part("must_not", mustNot);
            return sb.Append('}').ToString();
        }

        /// <summary>The search's request: fast columns and the terms whose positions (or presence) to read.</summary>
        public static string Request(IEnumerable<string> fast, IEnumerable<(string Field, string Value)>? positions = null, bool scores = false,
            IEnumerable<(string Field, string Value)>? presence = null, IEnumerable<string>? flags = null)
        {
            static string TermList(IEnumerable<(string Field, string Value)> terms)
                => string.Join(",", terms.Select(p => $"{{\"field\":{Str(p.Field)},\"value\":{Str(p.Value)}}}"));
            var sb = new StringBuilder("{\"fast\":[").Append(string.Join(",", fast.Select(Str))).Append("],\"positions\":[");
            if (positions is not null) sb.Append(TermList(positions));
            sb.Append("],\"presence\":[");
            if (presence is not null) sb.Append(TermList(presence));
            sb.Append("],\"flags\":[");
            if (flags is not null) sb.Append(string.Join(",", flags));
            return sb.Append("],\"scores\":").Append(scores ? "true" : "false").Append('}').ToString();
        }

        public static string Str(string s)
        {
            var sb = new StringBuilder(s.Length + 2).Append('"');
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    default:
                        if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4", System.Globalization.CultureInfo.InvariantCulture));
                        else sb.Append(c);
                        break;
                }
            }
            return sb.Append('"').ToString();
        }
    }

    /// <summary>A u64 column as one value per match (a match without a value reads 0, as
    /// Lucene's numeric doc-values did).</summary>
    internal static ulong[] Column(DocumentMatches matches, int column)
    {
        var numbers = matches.Numbers(column);
        var values = new ulong[matches.Count];
        int at = 0;
        for (int i = 0; i < values.Length; i++)
        {
            uint n = numbers.Counts[i];
            if (n > 0) values[i] = numbers.Values[at];
            at += (int)n;
        }
        return values;
    }

    // ── Search ──────────────────────────────────────────────────────────────────

    /// <summary>
    /// Contains-all search: every query token (same normalization pipeline as indexing)
    /// must appear in ONE of the document's indexed fields — TOC path, catalog path, or
    /// author. Matching and ranking are NEVER capped. Engine scores are ignored: every
    /// match is collected with its ranking keys read from index data alone (postings,
    /// positions, doc-values — see <see cref="RankCollector"/>), ordered by
    /// <see cref="SeforimDbCatalogRankingKeys.Compare"/> and then catalog position (Level,
    /// then TreeOrder), and only the ordered top <see cref="MaterializeCap"/> are read from
    /// stored fields. No key is ever measured on stored text.
    ///
    /// Query token order: the test runs against the TOC-PATH FIELD ONLY — query tokens present
    /// among the path's tokens must appear there in typed order; tokens that aren't in the
    /// path (catalog terms, authors) don't participate by construction. When a (level, book)
    /// group contains BOTH an in-order and an out-of-order hit, the out-of-order hits are
    /// DISCARDED ("תנך בראשית ד יד" keeps פרק ד / פסוק יד and drops פרק יד / פסוק ד). Groups
    /// with no in-order hit are kept untouched, so title/catalog word order (משנה תורה vs
    /// תורה משנה) never filters anything.
    ///
    /// Per-structure level truncation (after the discard): within each book's each TOC
    /// structure (per literal block), only the shallowest level that matched is kept —
    /// its deeper-level hits are dropped. Scoped that narrowly on purpose: a structure
    /// whose sole matches are deep keeps them, and neither another book nor another
    /// structure of the SAME book (alt structures are independent address spaces) can
    /// truncate it — except that a book whose own title row is its best match collapses
    /// whole, every structure, to that row.
    /// </summary>
    /// <remarks>Without the added forms (<see cref="ReadAddedForms"/>): its callers (the completion
    /// clues) take the first hit or test for any hit, so a looser match must not answer them.</remarks>
    public List<CatalogTocHit> Search(string query, CancellationToken ct = default)
        => Search(query, null, null, ct, addedForms: false);

    /// <summary><see cref="Search(string, CancellationToken)"/> limited to books filed (at any
    /// depth) under one of <paramref name="categoryIds"/> — a FILTER clause on every query the
    /// search runs, so the ranking is the catalog's own over the scoped set. Null = unscoped;
    /// an empty set matches nothing. Scoped hits carry
    /// <see cref="CatalogTocHit.CategoryAncestors"/>.</summary>
    public List<CatalogTocHit> Search(string query, IReadOnlyCollection<int>? categoryIds, CancellationToken ct = default)
        => Search(query, categoryIds, null, ct);

    /// <summary>The scoped search, also leaving out every book under one of
    /// <paramref name="excludedCategoryIds"/> (the hidden shelf, SeforimDbHiddenShelf.cs): a
    /// query-time MUST_NOT on the category ancestors, no index change.</summary>
    public List<CatalogTocHit> Search(string query, IReadOnlyCollection<int>? categoryIds,
        IReadOnlyCollection<int>? excludedCategoryIds, CancellationToken ct = default, bool addedForms = true)
    {
        if (categoryIds is { Count: 0 }) return [];
        var tokens = SeforimDbCatalogTextNormalizer.TokenizeQuery(query);
        if (tokens.Count == 0) return [];

        // A reference is held on the index (see TryAcquireIndex), so an idle release or a
        // rebuild landing mid-search cannot close it under us. Variants are looked up in that
        // same index's term dictionary — nothing is built per index.
        if (!TryAcquireIndex(out var lease))
        {
            if (!TryOpenActive() || !TryAcquireIndex(out lease)) return [];
        }
        try
        {
            var entries = RankOnIndex(lease.Index, new VariantLookup(lease.Index), tokens, query, CategoryFilter(categoryIds),
                CategoryFilter(excludedCategoryIds is { Count: > 0 } ? excludedCategoryIds : null), ct, out var sources, addedForms);
            try
            {
                return MaterializeRange(entries, 0, Math.Min(MaterializeCap, entries.Count), categoryIds is not null, ct);
            }
            finally
            {
                DisposeAll(sources);
            }
        }
        finally
        {
            lease.Release();
        }
    }

    private static void DisposeAll(List<DocumentMatches> sources)
    {
        foreach (var m in sources) m.Dispose();
        sources.Clear();
    }

    /// <summary>The whole search up to the ordered thin list: both passes, every match, set rules and order applied, no stored field read. Nothing here is capped.</summary>
    private List<RankedEntry> RankOnIndex(
        DocumentsIndex index, VariantLookup variants,
        List<SeforimDbCatalogTextNormalizer.QueryToken> tokens, string query, string? scope, string? exclude, CancellationToken ct,
        out List<DocumentMatches> sources, bool addedForms = true)
    {
        // Every match set the passes open: the entries read their stored fields through them,
        // so the caller frees them (all of them, on any path) when it is done with the entries.
        sources = [];
        try
        {
            return RankOnIndexCore(index, variants, tokens, query, scope, exclude, ct, sources, addedForms);
        }
        catch
        {
            DisposeAll(sources);
            throw;
        }
    }

    private List<RankedEntry> RankOnIndexCore(
        DocumentsIndex index, VariantLookup variants,
        List<SeforimDbCatalogTextNormalizer.QueryToken> tokens, string query, string? scope, string? exclude, CancellationToken ct,
        List<DocumentMatches> sources, bool addedForms)
    {
        // The query as typed, and (when the library may write its words another way) with the added
        // forms: ONE search asks for both, and each row is measured by the reading that found it.
        var typed = ReadQuery(tokens, variants);
        var added = addedForms ? ReadAddedForms(index, query) : null;
        FillCoveredTitles(index, typed, added, ct);
        // The quoted acronyms the user actually typed, if any: matched against the keys the
        // index holds per book (FieldQuotedKey).
        var queryQuotedKeys = SeforimDbCatalogTextNormalizer.GetQuotedAbbreviationKeys(query);

        // Accuracy-first ranking: literal (exact / non-variant) matches rank ahead of
        // variant/fuzzy-only ones. To tag each hit, the strict literal query (no variants, no
        // fuzzy) rides along each pass as a flag: a hit is literal iff it also matches it (the
        // pass's own scope and exclusion already hold for every hit).
        var literalQuery = BuildQuery(tokens, fuzzy: false, variants: null);

        var pass = new PassInputs(typed, added, literalQuery, queryQuotedKeys, scope, exclude);

        // The search: exact + כתיב/ה-prefix variants (never fuzzy), and the added forms' rows, which
        // the ranking puts last (RankKeys.AddedForm).
        var hits = RankPass(index, pass, fuzzy: false, ct, sources);

        // SPARSE-FUZZY APPEND: when the normal result set is sparse (fewer than
        // SparseFuzzyThreshold hits — which subsumes the old "exact found nothing"
        // fallback), run a fuzzy pass and APPEND the hits it found that the normal pass
        // did not. Fuzzy edits are tried on the catalog and author fields ONLY — never
        // the TOC path, where a one-letter edit is a different chapter/verse — and only
        // for tokens of 3+ characters. The appended hits are fuzzy-only (never literal),
        // so they sit strictly AFTER every normal hit; ordered among themselves by
        // the same rules. This is a "did you mean" tail, not a reranking of the
        // confident results above it.
        int typedCount = hits.Count;
        while (typedCount > 0 && hits[typedCount - 1].Keys.AddedForm) typedCount--;
        if (typedCount < SparseFuzzyThreshold && tokens.Any(HasFuzzyableWord))
        {
            var fuzzyHits = RankPass(index, pass with { Added = null }, fuzzy: true, ct, sources);
            // A doc is one (book, TOC path): its id is the identity the append dedupes on.
            var seen = new HashSet<int>(typedCount);
            for (int i = 0; i < typedCount; i++) seen.Add(hits[i].DocId);
            fuzzyHits.RemoveAll(h => !seen.Add(h.DocId));
            // The added forms' rows stay last, after the "did you mean" tail.
            hits.RemoveAll(h => h.Keys.AddedForm && seen.Contains(h.DocId));
            hits.InsertRange(typedCount, fuzzyHits);
            typedCount += fuzzyHits.Count;
        }

        // The page pre-selects a lone exact row: an added one must not make it "not alone".
        if (typedCount > 0)
            for (int i = typedCount; i < hits.Count; i++)
            {
                var row = hits[i];
                row.Keys.IsExact = false;
                hits[i] = row;
            }
        return hits;
    }

    /// <summary>The query-side word sets every key is measured against, decided once per search.</summary>
    private static QueryReading ReadQuery(List<SeforimDbCatalogTextNormalizer.QueryToken> tokens, VariantLookup variants) => new()
    {
        Tokens = tokens,
        Variants = variants,
        QueryWords = SeforimDbCatalogRankingKeys.QueryWordSet(tokens, variants),
        TitleWords = SeforimDbCatalogRankingKeys.QueryWordSet(tokens, variants, titleForms: true),
        QueryCounts = SeforimDbCatalogRankingKeys.QueryWordCounts(tokens),
        // The typed words, not an expansion: "bamidbar" typed is the word bamidbar, and
        // ordering on its expansion "Bamidbar Rabbah" put a second "rabbah" in the sequence
        // that no path has — every hit failed the order test, so word order decided nothing.
        OrderWords = SeforimDbCatalogRankingKeys.OrderWords(tokens),
    };

    /// <summary>The query with the other ways the library writes its words
    /// (<see cref="SeforimDbCatalogAddedForms"/>, and a leading lamed on any word); null when the
    /// index holds none.</summary>
    private static QueryReading? ReadAddedForms(DocumentsIndex index, string query)
    {
        var added = SeforimDbCatalogAddedForms.Read(query);
        if (added.Tokens.Count == 0) return null;
        var variants = new VariantLookup(index, added.Forms);
        return added.Changed || added.Tokens.Any(t => t.Alternatives.Any(alt => alt.Any(variants.HasAddedForm)))
            ? ReadQuery(added.Tokens, variants)
            : null;
    }

    /// <summary>The books each reading names. The title's he-prefix and spelling are taken together
    /// ("Zohar" names "Sefer haZohar"): see VariantLookup.LookupTitleForms. Unscoped on purpose: it
    /// only marks books, and a book outside the scope never reaches the collector to be marked.</summary>
    private static void FillCoveredTitles(DocumentsIndex index, QueryReading typed, QueryReading? added, CancellationToken ct)
    {
        typed.CoveredTitles = CoveredTitles(index, typed.TitleWords, typed.QueryCounts.Values.Sum(), ct);
        if (added is null) return;
        // A lamed names no title, so most queries' title words are the same in both.
        added.CoveredTitles = added.TitleWords.SetEquals(typed.TitleWords) && added.QueryCounts.Values.Sum() == typed.QueryCounts.Values.Sum()
            ? typed.CoveredTitles
            : CoveredTitles(index, added.TitleWords, added.QueryCounts.Values.Sum(), ct);
    }

    /// <summary>
    /// The search left OPEN: every match, ordered, as a thin list, with the reader held, so rows
    /// can be read for a window [from, to) when the page asks and the rest never is. Dispose
    /// releases the reader. Null when no index is open.
    /// </summary>
    public CatalogOrderedMatches? SearchOrdered(string query, IReadOnlyCollection<int>? categoryIds,
        IReadOnlyCollection<int>? excludedCategoryIds, CancellationToken ct = default, bool booksOnly = false,
        IReadOnlySet<int>? excludedBookIds = null)
    {
        if (categoryIds is { Count: 0 }) return CatalogOrderedMatches.Empty(this);
        var tokens = SeforimDbCatalogTextNormalizer.TokenizeQuery(query);
        if (tokens.Count == 0) return CatalogOrderedMatches.Empty(this);
        if (!TryAcquireIndex(out var lease))
        {
            if (!TryOpenActive() || !TryAcquireIndex(out lease)) return null;
        }
        try
        {
            var scope = CategoryFilter(categoryIds);
            var entries = RankOnIndex(lease.Index, new VariantLookup(lease.Index), tokens, query, scope,
                CategoryFilter(excludedCategoryIds is { Count: > 0 } ? excludedCategoryIds : null), ct, out var sources);
            // Books only (the notebooks catalog): the book titles (level 0), no table-of-contents entries.
            if (booksOnly) entries.RemoveAll(e => e.Level != 0);
            // Books hidden one by one (switched-off libraries, hidden duplicates: SeforimDbLibraryBookFilter.cs).
            if (excludedBookIds is { Count: > 0 }) entries.RemoveAll(e => excludedBookIds.Contains(e.BookId));
            var paged = new CatalogOrderedMatches(this, lease, entries, sources, scope is not null);
            lock (_lock) _paged.Add(paged);
            return paged;
        }
        catch
        {
            lease.Release();
            throw;
        }
    }

    /// <summary>One search's ordered matches (thin) with its reader held; read rows by range, dispose when the next search replaces it.</summary>
    public sealed class CatalogOrderedMatches : IDisposable
    {
        private readonly SeforimDbCatalogIndex _index;
        private readonly IndexLease? _lease;
        private readonly List<RankedEntry> _entries;
        private readonly List<DocumentMatches> _sources;
        private readonly bool _scoped;
        private int _disposed;

        internal CatalogOrderedMatches(SeforimDbCatalogIndex index, IndexLease? lease, List<RankedEntry> entries, List<DocumentMatches> sources, bool scoped)
        { _index = index; _lease = lease; _entries = entries; _sources = sources; _scoped = scoped; }

        internal static CatalogOrderedMatches Empty(SeforimDbCatalogIndex index) => new(index, null, [], [], false);

        public int Count => _entries.Count;

        /// <summary>The rows [from, to) in order, read from stored fields now.</summary>
        public List<CatalogTocHit> Read(int from, int to, CancellationToken ct = default)
            => _lease is null || Volatile.Read(ref _disposed) != 0 ? [] : _index.MaterializeRange(_entries, from, to, _scoped, ct);

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
            lock (_index._lock) _index._paged.Remove(this);
            DisposeAll(_sources);
            _lease?.Release();
        }
    }

    /// <summary>Fewer than this many normal hits triggers the sparse-fuzzy append (also
    /// covers the count==0 case the old fuzzy fallback handled).</summary>
    private const int SparseFuzzyThreshold = 10;

    /// <summary>One way to read the query, and what its rows are measured against.</summary>
    private sealed class QueryReading
    {
        public required List<SeforimDbCatalogTextNormalizer.QueryToken> Tokens;
        public required VariantLookup Variants;
        public required HashSet<string> QueryWords;
        public required HashSet<string> TitleWords;
        public required Dictionary<string, int> QueryCounts;
        public required List<string> OrderWords;
        public Dictionary<int, CoveredTitle> CoveredTitles = [];
    }

    /// <summary>One search's inputs: the query as typed, with the added forms (null = none), and
    /// what both share.</summary>
    private sealed record PassInputs(
        QueryReading Typed, QueryReading? Added, string? LiteralQuery, HashSet<string>? QueryQuotedKeys, string? Scope, string? Exclude);

    /// <summary>
    /// One search pass: run the query (optionally fuzzy) through <see cref="RankCollector"/>,
    /// which hands back EVERY match with its full ranking keys (index data only — nothing is
    /// capped and no stored field is read); apply the two per-book set rules — the query-token-
    /// order discard and the per-structure level truncation — over that whole set; order it by
    /// the ranking keys, then catalog order; and materialize (read stored fields — the only
    /// expensive step) the ordered top <see cref="MaterializeCap"/>. The cap is a PERFORMANCE
    /// bound and nothing more: matching, the set rules and the ordering above are uncapped, so
    /// it only limits how many already-ordered documents are turned into full hit objects (no
    /// one scrolls past ~1000). Used for both the normal pass and the fuzzy append pass.
    /// </summary>
    /// <summary>The thin, fully ordered match list of one pass (doc id, book, level, tree order, keys): matching, both per-book set rules and the ordering, all uncapped. No stored field is read.</summary>
    private List<RankedEntry> RankPass(DocumentsIndex index, PassInputs pass, bool fuzzy, CancellationToken ct, List<DocumentMatches> sources)
    {
        ct.ThrowIfCancellationRequested();
        string Words(QueryReading reading) => BuildQuery(reading.Tokens, fuzzy, reading.Variants,
            extraMust: fuzzy ? null : SurvivorFilter(reading.Tokens, reading.Variants));
        string typedQuery = Words(pass.Typed);
        var collector = new RankCollector(ct, pass, pass.Added is null ? null : typedQuery);
        // The same words with more forms each find every typed row themselves; only a query read as
        // other words ("p' Noach") needs the typed one beside it.
        string query = pass.Added is null ? typedQuery
            : SameWords(pass.Typed.Tokens, pass.Added.Tokens) ? Words(pass.Added)
            : Q.Bool(should: [typedQuery, Words(pass.Added)]);
        var matches = index.Search(Scoped(query,
            pass.Scope, pass.Exclude), collector.Request(), ct);
        sources.Add(matches);   // freed with the search's other match sets, whatever survives
        var entries = collector.Collect(matches);
        if (entries.Count == 0) return entries;

        // Query-token-order discard: within each (level, book) group that has at least one
        // in-order hit, drop the out-of-order ones. Groups with no in-order hit are kept
        // untouched, so title/catalog word order (משנה תורה vs תורה משנה) never filters anything.
        // A row found only by an added form is judged against the typed rows too, never the reverse.
        var groupsWithInOrder = new HashSet<(bool Added, int Level, int Book)>();
        foreach (var e in entries)
            if (e.Keys.QueryInOrder && OrderCounts(e)) groupsWithInOrder.Add((e.Keys.AddedForm, e.Level, e.BookId));
        if (groupsWithInOrder.Count > 0)
            entries.RemoveAll(e => !e.Keys.QueryInOrder && OrderCounts(e) && (groupsWithInOrder.Contains((false, e.Level, e.BookId))
                || e.Keys.AddedForm && groupsWithInOrder.Contains((true, e.Level, e.BookId))));
        bool OrderCounts(in RankedEntry e) => (e.Keys.AddedForm ? pass.Added! : pass.Typed).OrderWords.Count >= 2;

        // Per-structure level truncation: within ONE book's ONE TOC structure, a hit at a
        // shallower level is the more accurate address for the query, so that structure's
        // deeper-level hits are dropped. A structure whose only hits are deep keeps them
        // all at its own shallowest level; nothing outside it ever truncates it.
        //
        // Scoped per structure, not per book: a book's alt structures (parshiot/aliyot,
        // dapim, …) are independent address spaces, so a shallow hit in the regular TOC
        // must not hide a deeper — and differently-addressed — hit in an alt structure.
        // Book-title docs and the generated Tanach verses belong to the regular structure.
        //
        // Grouped by IsLiteral too, so a literal deep hit is never discarded in favor of a
        // variant/fuzzy shallow one (accuracy-first, same as the sort).
        //
        // "Shallower" is judged among the entries whose path holds the most of the query's
        // words, repetitions included (WordsMatched): for "Magen Avot mishnah 5" the level-1
        // "perek 5" shares only the "5" with the query, while "perek 1 / mishnah 5" holds both
        // words — the deeper one is the address typed, and keeping the shallower one would
        // have hidden it. A plain title query ties every entry with the book (each holds the
        // title words once), and the book, shallowest, is what stays.
        //
        // The book's TITLE row, when it is the book's best match, is the shallowest address of
        // the WHOLE book: every structure collapses to it, also an alt structure that has no row
        // of its own at level 0 ("Tur" is the book, not six hundred of its hilchot headings).
        // An added row is judged against the typed rows too; a typed row only against typed ones.
        // Compared by the words a row LACKS: the two readings can hold a different number of words
        // (an expanded name is two typed, one as "lehaShach"), and within one reading it is the same order.
        int typedWords = pass.Typed.QueryCounts.Values.Sum(), addedWords = pass.Added?.QueryCounts.Values.Sum() ?? 0;
        int Missing(in RankedEntry e) => (e.Keys.AddedForm ? addedWords : typedWords) - e.Keys.WordsMatched;
        var bestByStructure = new Dictionary<(bool Added, bool IsLiteral, int Book, int StructureId), (int Missing, int Level)>();
        var titleMissing = new Dictionary<(bool Added, bool IsLiteral, int Book), int>();
        foreach (var e in entries)
        {
            var key = (e.Keys.AddedForm, e.Keys.IsLiteral, e.BookId, e.StructureId);
            if (!bestByStructure.TryGetValue(key, out var best)
                || Missing(e) < best.Missing
                || (Missing(e) == best.Missing && e.Level < best.Level))
                bestByStructure[key] = (Missing(e), e.Level);
            if (e.Level == 0) titleMissing[(e.Keys.AddedForm, e.Keys.IsLiteral, e.BookId)] = Missing(e);
        }
        // An entry whose OWN name holds a typed word beyond the title (LeafAddsWord) is never trimmed: a book with
        // "daf 8" in its first edition and again under "second edition" must show both.
        entries.RemoveAll(e => !e.Keys.LeafAddsWord && (Beaten(e, false) || e.Keys.AddedForm && Beaten(e, true)));
        bool Beaten(in RankedEntry e, bool byAdded)
        {
            if (bestByStructure.TryGetValue((byAdded, e.Keys.IsLiteral, e.BookId, e.StructureId), out var best)
                && (Missing(e) > best.Missing || Missing(e) == best.Missing && e.Level > best.Level)) return true;
            return e.Level > 0 && titleMissing.TryGetValue((byAdded, e.Keys.IsLiteral, e.BookId), out int byTitle) && byTitle <= Missing(e);
        }

        // The order: the ranking keys (proximity included for a 2+ word query — how tightly
        // the query's words sit together in the path, below the accuracy keys so a variant
        // match never overtakes a literal one however tightly its words cluster), then the
        // catalog's own order (Level, then TreeOrder) among hits that tie on every key.
        collector.CompleteKeys(entries);
        // The added forms' rows after the typed ones, each part sorted on its own: rows that tie on
        // every key keep the order they have without the other part (List.Sort is not stable).
        var addedRows = entries.FindAll(e => e.Keys.AddedForm);
        entries.RemoveAll(e => e.Keys.AddedForm);
        SortEntries(entries, pass.Typed.OrderWords.Count >= 2);
        if (addedRows.Count > 0)
        {
            SortEntries(addedRows, pass.Added!.OrderWords.Count >= 2);
            entries.AddRange(addedRows);
        }

        return entries;
    }

    private static bool SameWords(List<SeforimDbCatalogTextNormalizer.QueryToken> a, List<SeforimDbCatalogTextNormalizer.QueryToken> b)
        => a.Count == b.Count && a.Zip(b).All(p => p.First.Alternatives.Length == p.Second.Alternatives.Length
            && p.First.Alternatives.Zip(p.Second.Alternatives).All(alt => alt.First.SequenceEqual(alt.Second)));

    private static void SortEntries(List<RankedEntry> entries, bool proximity) => entries.Sort((a, b) =>
    {
        int c = SeforimDbCatalogRankingKeys.Compare(a.Keys, b.Keys, proximity);
        if (c != 0) return c;
        c = a.Level.CompareTo(b.Level);   // the keys rank title-or-not only; depth is catalog order
        return c != 0 ? c : a.TreeOrder.CompareTo(b.TreeOrder);
    });

    /// <summary>Reads the stored fields of the ordered entries [from, to) into hits - the only expensive step, done for the rows asked for and nothing else.</summary>
    internal List<CatalogTocHit> MaterializeRange(List<RankedEntry> entries, int from, int to, bool scoped, CancellationToken ct)
    {
        to = Math.Min(to, entries.Count);
        var hits = new List<CatalogTocHit>(Math.Max(0, to - from));
        for (int i = Math.Max(0, from); i < to; i++)
        {
            ct.ThrowIfCancellationRequested();
            var e = entries[i];
            using var doc = JsonDocument.Parse(e.Source!.Document(e.Address));
            var root = doc.RootElement;
            string fullTocPath = StoredString(root, FieldFullTocPath) ?? "";
            hits.Add(new CatalogTocHit
            {
                BookId = (int)(StoredLong(root, FieldBookId) ?? 0),
                LineIndex = (int)(StoredLong(root, FieldLineIndex) ?? -1),
                FullTocPath = fullTocPath,
                TocPath = PathWithoutTitle(root, fullTocPath, e.Level),
                Level = e.Level,
                TreeOrder = e.TreeOrder,
                StructureId = e.StructureId,
                Keys = e.Keys,
                // Read only for a scoped search (UserSpace needs it to find the hit's root).
                CategoryAncestors = scoped ? CategoryAncestorsOf(root) : [],
            });
        }
        return hits;
    }

    /// <summary>A stored document is <c>{field: [values]}</c>: the field's first value.</summary>
    private static string? StoredString(JsonElement doc, string field)
        => doc.TryGetProperty(field, out var values) && values.GetArrayLength() > 0 ? values[0].GetString() : null;

    private static long? StoredLong(JsonElement doc, string field)
        => doc.TryGetProperty(field, out var values) && values.GetArrayLength() > 0 ? values[0].GetInt64() : null;

    /// <summary>
    /// Build the contains-all query from the structured query tokens.
    ///
    /// Plain word → MUST(word matched on path OR catalog OR author). An abbreviation
    /// carrying alternatives → MUST( OR over its alternatives ), where each alternative
    /// is the AND of its words, each word matched on (path OR catalog OR author). So
    /// מג"א → MUST( (מגן AND אברהם) OR (מגיני AND ארץ) ) and the two candidate books
    /// both qualify. A single-alternative abbreviation (או"ח → אורח חיים) reduces to a
    /// plain AND of its words, exactly as before.
    ///
    /// Fuzzy mode: a WORD of 3+ chars additionally tries fuzzy matches on catalog and
    /// author (edit distance 1, or 2 for words longer than 5 chars) — never on the TOC
    /// path. Applies inside alternatives too.
    /// </summary>
    /// <summary>Words a query may drop: a title without them still matches.</summary>
    private static readonly HashSet<string> OptionalWords = new(StringComparer.Ordinal) { "פרשת" };

    /// <summary>
    /// The rows the per-structure truncation (RankPass) can keep, asked of the engine so it never
    /// returns the rest: a title row, a row whose path ADDS a query word to its parent's path
    /// words, or a row whose parent row is not indexed. Any other row has the same query words, in
    /// the same order, as its parent, which matches too and sits shallower in the same structure (or is the title):
    /// the truncation always drops it. A common title word otherwise matches every row of every
    /// such book (hundreds of thousands), each read and ranked only to be dropped.
    /// </summary>
    private static string SurvivorFilter(List<SeforimDbCatalogTextNormalizer.QueryToken> tokens, VariantLookup variants)
    {
        // Every word the words query can match (WordClause): each alternative's words and their
        // variants - more than the ranking's word set, which takes one alternative per token.
        var words = new HashSet<string>(StringComparer.Ordinal);
        foreach (var token in tokens)
            foreach (var alt in token.Alternatives)
                foreach (var word in alt)
                {
                    words.Add(word);
                    foreach (var variant in variants.Lookup(word)) words.Add(variant);
                }
        return Q.Bool(should: [Q.TermU64(FieldLevel, 0), Q.Terms(FieldAddedWords, words), Q.TermU64(FieldParentIndexed, 0)]);
    }

    private static string BuildQuery(List<SeforimDbCatalogTextNormalizer.QueryToken> tokens, bool fuzzy, VariantLookup? variants, string? lastPrefix = null, string? extraMust = null)
    {
        // The clauses in order, each a MUST or an optional SHOULD (Lucene's BooleanQuery).
        var clauses = new List<(bool Must, string Clause)>();
        foreach (var token in tokens)
        {
            if (token.IsPlain)
            {
                // "parashat vayera" also finds titles that say just "vayera": the word parashat is
                // optional when other words are typed (it still lifts rows that have it).
                clauses.Add((!(tokens.Count > 1 && OptionalWords.Contains(token.Word)), WordClause(token.Word, fuzzy, variants)));
                continue;
            }

            // Abbreviation: MUST( OR over alternatives ). One alternative that fully
            // matches satisfies the clause. Alternative = AND of its words.
            var anyAlt = new List<string>();
            foreach (var alt in token.Alternatives)
                anyAlt.Add(Q.Bool(must: alt.Select(word => WordClause(word, fuzzy, variants))));
            clauses.Add((true, Q.Bool(should: anyAlt)));
        }
        if (lastPrefix != null && clauses.Count > 0)
        {
            // The title search's prefix pass: the last clause also accepts the last word as a
            // prefix on any field, he-prefixed both ways.
            var either = new List<string> { clauses[^1].Clause };
            var stems = new List<string> { lastPrefix, "\u05D4" + lastPrefix };
            if (SeforimDbCatalogTextNormalizer.StripHePrefix(lastPrefix) is { } stripped) stems.Add(stripped);
            foreach (var field in IndexedFields)
                foreach (var stem in stems)
                    either.Add(Q.Prefix(field, stem));
            clauses[^1] = (clauses[^1].Must, Q.Bool(should: either));
        }
        // One flat query, as Lucene's: an extra MUST (the title search's level 0) makes the
        // optional words optional there too.
        if (extraMust != null) clauses.Add((true, extraMust));
        return Q.Bool(must: clauses.Where(c => c.Must).Select(c => c.Clause), should: clauses.Where(c => !c.Must).Select(c => c.Clause));
    }

    /// <summary>One word matched on any indexed field: (path OR catalog OR author), plus
    /// he-prefix and full/short skeleton variants found in the actual index vocabulary (see
    /// <see cref="VariantLookup"/> — ported from the Vue frontend's book-catalog search,
    /// always active, not gated on the fuzzy fallback), plus fuzzy catalog/author when
    /// requested and the word is long enough.</summary>
    private static string WordClause(string word, bool fuzzy, VariantLookup? variants)
    {
        var perWord = new List<string>();
        foreach (var field in IndexedFields)
            perWord.Add(Q.Term(field, word));

        if (variants is not null)
        {
            foreach (var variant in variants.Lookup(word))
                foreach (var field in IndexedFields)
                    perWord.Add(Q.Term(field, variant));
        }

        if (fuzzy && word.Length >= 3)
        {
            int maxEdits = word.Length <= 5 ? 1 : 2;
            perWord.Add(Q.Fuzzy(FieldCatalog, word, maxEdits));
            perWord.Add(Q.Fuzzy(FieldAuthor, word, maxEdits));
        }
        return Q.Bool(should: perWord);
    }

    /// <summary>The any-of category clause for a scoped search; null when unscoped.
    /// <see cref="CoveredTitles"/> stays unscoped on purpose: it only marks books the query
    /// names, and a book outside the scope never reaches the collector to be marked.</summary>
    internal static string? CategoryFilter(IReadOnlyCollection<int>? categoryIds)
    {
        if (categoryIds is null) return null;
        if (categoryIds.Count == 0) return Q.Term(FieldCategoryAncestor, ""); // matches nothing (no category id is empty), as an empty Lucene BooleanQuery
        return Q.Terms(FieldCategoryAncestor, categoryIds.Select(id => id.ToString(System.Globalization.CultureInfo.InvariantCulture)));
    }

    /// <summary>The words query AND the scope, minus the excluded categories: the scope is a
    /// MUST and the exclusion a MUST_NOT that only filter — scores are ignored by every
    /// search here anyway.</summary>
    internal static string Scoped(string query, string? scope, string? exclude = null)
    {
        if (scope is null && exclude is null) return query;
        var must = new List<string> { query };
        if (scope is not null) must.Add(scope);
        return Q.Bool(must: must, mustNot: exclude is null ? null : [exclude]);
    }

    /// <summary>The stored category ancestors of a hit's book, own category first.</summary>
    private static int[] CategoryAncestorsOf(JsonElement doc)
    {
        if (!doc.TryGetProperty(FieldCategoryAncestor, out var values)) return [];
        var ids = new int[values.GetArrayLength()];
        for (int i = 0; i < ids.Length; i++)
            ids[i] = int.Parse(values[i].GetString()!, System.Globalization.CultureInfo.InvariantCulture);
        return ids;
    }

    /// <summary>True when a query token has any word of 3+ chars — the threshold that
    /// makes the fuzzy fallback worthwhile.</summary>
    private static bool HasFuzzyableWord(SeforimDbCatalogTextNormalizer.QueryToken token)
    {
        foreach (var alt in token.Alternatives)
            foreach (var word in alt)
                if (word.Length >= 3) return true;
        return false;
    }

    /// <summary>The stored path minus its book-title head (and the " / " after it). A pre-v21
    /// segment has no title-length field; it splits at the first " / " instead, which is only
    /// wrong for a title that itself contains " / ", and only until the rebuild lands.</summary>
    private static string PathWithoutTitle(JsonElement doc, string fullTocPath, int level)
    {
        if (level == 0) return "";
        int titleLength = (int?)StoredLong(doc, FieldTitleLength)
            ?? fullTocPath.IndexOf(" / ", StringComparison.Ordinal);
        int cut = titleLength + 3;
        return titleLength >= 0 && cut <= fullTocPath.Length ? fullTocPath.Substring(cut) : fullTocPath;
    }

    // ── Query-time variant lookup (ה-prefix + חסר/מלא skeleton) ──────────────────

    /// <summary>
    /// Query-time port of the Vue frontend's book-catalog search normalization (ported from
    /// the former frontend normalizer) — NOT fuzzy/edit-distance matching. Answered from the
    /// index's own term dictionary, per search, with nothing built per reader:
    ///
    ///   - ה-prefix: a query word starting with ה also probes its stripped form, and a
    ///     query word without ה also probes its ה-prefixed form — either direction fires
    ///     as soon as THAT SPECIFIC indexed term exists in any of <see cref="IndexedFields"/>
    ///     (הרמבן ↔ רמבן).
    ///   - חסר/מלא skeleton: every indexed word sharing the query word's consonantal skeleton
    ///     with a compatible (subset) vowel-set — נידה ↔ נדה, but not שבועות ↔ שביעית. The
    ///     skeleton field indexes each word as "skeleton \u0001 word", so one term-range seek
    ///     lists the skeleton's group. The query word itself need not be indexed anywhere.
    ///
    /// <see cref="Lookup"/> returns the extra literal terms (beyond the typed word itself)
    /// that should also be probed — always applied, not gated behind the fuzzy fallback.
    /// Memoized for the one search it serves.
    ///
    /// <paramref name="addedForms"/>: only for the added reading (<see cref="ReadAddedForms"/>):
    /// each word also matches its forms there, and itself with a leading lamed put on or taken off.
    /// </summary>
    internal sealed class VariantLookup(DocumentsIndex index, Dictionary<string, string[]>? addedForms = null)
    {
        private readonly Dictionary<string, List<string>> _memo = new(StringComparer.Ordinal);

        public List<string> Lookup(string word)
        {
            if (_memo.TryGetValue(word, out var known)) return known;
            var extra = LookupSpellings(word);
            if (addedForms is not null) AddAddedForms(word, extra);
            _memo[word] = extra;
            return extra;
        }

        /// <summary>The word has an indexed form the plain search does not try.</summary>
        public bool HasAddedForm(string word) => Lookup(word).Count > LookupSpellings(word).Count;

        /// <summary>Letters a word needs, without its lamed, for the lamed forms: shorter ones
        /// are mostly numerals ("mh" = 45 is not "lmh").</summary>
        private const int MinLamedStem = 3;

        /// <summary>The indexed ones of the word's added forms, and of the word with "l" / "lh"
        /// before it or a typed lamed taken off: headings write "Temim Deim lehaRaavad" as one word.</summary>
        private void AddAddedForms(string word, List<string> extra)
        {
            void Add(string form)
            {
                if (form != word && !extra.Contains(form) && IsIndexed(form)) extra.Add(form);
            }

            if (addedForms!.TryGetValue(word, out var forms))
                foreach (var form in forms) Add(form);

            if (word.Length < MinLamedStem) return;
            Add("ל" + word);
            Add("לה" + word);
            if (word.Length == MinLamedStem) return;
            string rest = word[1..];
            if (word[0] == 'ה') Add("ל" + rest);
            if (word[0] != 'ל') return;
            Add(rest);
            Add("ה" + rest);
            Add("לה" + rest);
            if (rest[0] != 'ה' || rest.Length == MinLamedStem) return;
            Add(rest[1..]);
            Add("ל" + rest[1..]);
        }

        /// <summary>The he-prefix and full / short spelling variants alone.</summary>
        private List<string> LookupSpellings(string word)
        {
            var extra = new List<string>();
            void Add(string term)
            {
                if (term != word && !extra.Contains(term)) extra.Add(term);
            }

            string? stripped = SeforimDbCatalogTextNormalizer.StripHePrefix(word);
            if (stripped is not null && IsIndexed(stripped)) Add(stripped);
            string withHe = "ה" + word;
            if (IsIndexed(withHe)) Add(withHe);

            foreach (var candidate in SkeletonVariants(word)) Add(candidate);

            return extra;
        }

        /// <summary>
        /// <see cref="LookupSpellings"/> plus the full / short spellings of the word's he-prefixed and
        /// he-stripped forms: "Zohar" (full) is "haZohar" (short) only through both at once.
        /// Used ONLY to decide whether the query names a book's whole title - matching the
        /// search with it pulls in unrelated words (tried 2026-11-19: Mizrachi, Eruvin lost #1).
        /// </summary>
        public List<string> LookupTitleForms(string word)
        {
            var forms = LookupSpellings(word);
            void Add(string term)
            {
                if (term != word && !forms.Contains(term)) forms.Add(term);
            }
            foreach (var candidate in SkeletonVariants("ה" + word)) Add(candidate);
            string? stripped = SeforimDbCatalogTextNormalizer.StripHePrefix(word);
            if (stripped is not null)
                foreach (var candidate in SkeletonVariants(stripped)) Add(candidate);
            return forms;
        }

        /// <summary>The indexed words that are a full / short spelling of <paramref name="form"/>
        /// (the skeleton field's terms under its skeleton).</summary>
        private List<string> SkeletonVariants(string form)
        {
            var found = new List<string>();
            var decomp = SeforimDbCatalogTextNormalizer.DecomposeSkeleton(form);
            string prefix = decomp.Skeleton + SkeletonSeparator;
            // The skeleton field's terms under this skeleton, in dictionary order.
            foreach (var term in index.Terms(FieldVariantSkeleton, prefix))
            {
                string candidate = term.Key.Substring(prefix.Length);
                if (SeforimDbCatalogTextNormalizer.AreSkeletonVariants(decomp, SeforimDbCatalogTextNormalizer.DecomposeSkeleton(candidate)))
                    found.Add(candidate);
            }
            return found;
        }

        /// <summary>The term is in the dictionary of any indexed field (Lucene's DocFreq &gt; 0:
        /// deleted documents count until a merge, as there).</summary>
        private bool IsIndexed(string term)
        {
            foreach (var field in IndexedFields)
            {
                // The exact term is the first one carrying it as a prefix.
                var first = index.Terms(field, term, limit: 1);
                if (first.Length > 0 && string.Equals(first[0].Key, term, StringComparison.Ordinal) && first[0].Value > 0) return true;
            }
            return false;
        }
    }
}
