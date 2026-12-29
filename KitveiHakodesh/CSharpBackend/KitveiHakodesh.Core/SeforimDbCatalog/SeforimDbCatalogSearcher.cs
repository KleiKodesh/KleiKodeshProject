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
        public static string TermsU64(string field, IEnumerable<int> values) => $"{{\"type\":\"terms\",\"field\":{Str(field)},\"values\":[{string.Join(",", values)}]}}";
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

        // The steps of an order (the engine's documents search "order"). A step with a "when" query
        // tells apart only the rows matching it.

        /// <summary>By the first of the queries a row matches, rows matching none last.</summary>
        public static string FirstOf(IEnumerable<string> queries, string? when = null) => $"{{\"by\":\"first_of\",\"queries\":[{string.Join(",", queries)}]{When(when)}}}";
        /// <summary>By a fast field's value, smallest first.</summary>
        public static string ByColumn(string field) => $"{{\"by\":\"column\",\"field\":{Str(field)}}}";
        /// <summary>By the words of the sets (<see cref="WordSet"/>) a row lacks, fewest first.</summary>
        public static string FewestMissing(string field, IEnumerable<string> sets) => $"{{\"by\":\"words\",\"field\":{Str(field)},\"sets\":[{string.Join(",", sets)}]}}";
        /// <summary>One word in any of its forms, counted up to the times wanted. With a "when" query the other rows lack none of it.</summary>
        public static string WordSet(IEnumerable<string> forms, int wanted, string? when = null)
            => $"{{\"values\":[{string.Join(",", forms.Select(Str))}],\"wanted\":{wanted}{When(when)}}}";
        /// <summary>More of the words found first, then in the typed order, then closest together.</summary>
        public static string Closeness(string field, IEnumerable<string> words, string? when = null)
            => $"{{\"by\":\"closeness\",\"field\":{Str(field)},\"words\":[{string.Join(",", words.Select(Str))}]{When(when)}}}";
        /// <summary>Inside a step: every word the row has in the field is one of the values
        /// (<paramref name="count"/>: the column holding how many different ones it has).</summary>
        public static string Covered(string field, IEnumerable<string> values, string count)
            => $"{{\"type\":\"covered\",\"field\":{Str(field)},\"values\":[{string.Join(",", values.Select(Str))}],\"count\":{Str(count)}}}";
        /// <summary>Inside a step: the words the row has stand there in the order given.</summary>
        public static string InOrder(string field, IEnumerable<string> words) => $"{{\"type\":\"in_order\",\"field\":{Str(field)},\"words\":[{string.Join(",", words.Select(Str))}]}}";
        public const string All = "{\"type\":\"all\"}";
        /// <summary>Leaves out a row when another row equal in the <paramref name="group"/> steps (one matching
        /// <paramref name="against"/>, if given) comes before it by the <paramref name="by"/> steps; never a row matching <paramref name="unless"/>.</summary>
        public static string LeaveOut(IEnumerable<string> group, IEnumerable<string> by, string? against = null, string? unless = null)
            => $"{{\"group\":[{string.Join(",", group)}],\"by\":[{string.Join(",", by)}]{(against is null ? "" : $",\"against\":{against}")}{(unless is null ? "" : $",\"unless\":{unless}")}}}";
        /// <summary>A query the request defines (<see cref="Definitions"/>).</summary>
        public static string Named(string name) => $"{{\"type\":\"named\",\"name\":{Str(name)}}}";
        private static string When(string? query) => query is null ? "" : $",\"when\":{query}";

        /// <summary>The search's request: fast columns, the terms whose positions to read,
        /// the rows to leave out, and the order the matches come in (none: index order).</summary>
        public static string Request(IEnumerable<string> fast, IEnumerable<(string Field, string Value)>? positions = null, bool scores = false,
            IEnumerable<string>? flags = null,
            IEnumerable<string>? leaveOut = null, IEnumerable<string>? order = null, Definitions? definitions = null)
        {
            static string TermList(IEnumerable<(string Field, string Value)> terms)
                => string.Join(",", terms.Select(p => $"{{\"field\":{Str(p.Field)},\"value\":{Str(p.Value)}}}"));
            var sb = new StringBuilder("{\"fast\":[").Append(string.Join(",", fast.Select(Str))).Append("],\"positions\":[");
            if (positions is not null) sb.Append(TermList(positions));
            sb.Append("],\"flags\":[");
            if (flags is not null) sb.Append(string.Join(",", flags));
            sb.Append(']');
            if (leaveOut is not null) sb.Append(",\"leave_out\":[").Append(string.Join(",", leaveOut)).Append(']');
            if (order is not null) sb.Append(",\"order\":[").Append(string.Join(",", order)).Append(']');
            if (definitions is not null) sb.Append(",\"queries\":[").Append(string.Join(",", definitions.All)).Append(']');
            return sb.Append(",\"scores\":").Append(scores ? "true" : "false").Append('}').ToString();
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

    /// <summary>The queries one request asks in several places: each is stated once and named.</summary>
    internal sealed class Definitions
    {
        private readonly Dictionary<string, string> _names = new(StringComparer.Ordinal);

        /// <summary>The same query, by its name.</summary>
        public string Define(string query)
        {
            if (!_names.TryGetValue(query, out var name)) _names.Add(query, name = "q" + _names.Count.ToString(System.Globalization.CultureInfo.InvariantCulture));
            return Q.Named(name);
        }

        /// <summary>In the order defined: a query can name those before it.</summary>
        public IEnumerable<string> All => _names.Select(q => $"{{\"name\":{Q.Str(q.Value)},\"query\":{q.Key}}}");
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
    /// author. One engine search finds every match and hands them back in the catalog's order
    /// (<see cref="CatalogRules"/>); matching and ranking are NEVER capped, and only the first
    /// <see cref="MaterializeCap"/> are read from stored fields.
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
        var tokens = SeforimDbCatalogTextNormalizer.TokenizeCatalogQuery(query);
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
            using var rows = FindOrdered(lease.Index, tokens, query, CategoryFilter(categoryIds),
                CategoryFilter(excludedCategoryIds is { Count: > 0 } ? excludedCategoryIds : null), ct, addedForms: addedForms);
            return rows.Read(0, MaterializeCap, categoryIds is not null, ct);
        }
        finally
        {
            lease.Release();
        }
    }

    /// <summary>The whole search: every match, found and ordered by the engine, no stored field read. Nothing here is capped.</summary>
    private OrderedRows FindOrdered(DocumentsIndex index, List<SeforimDbCatalogTextNormalizer.QueryToken> tokens, string query,
        string? scope, string? exclude, CancellationToken ct, bool addedForms = true, IReadOnlySet<int>? excludedBookIds = null)
    {
        // The query as typed, and (when the library may write its words another way) with the added
        // forms: ONE search asks for both, and each row is measured by the reading that found it.
        var typed = ReadQuery(tokens, new VariantLookup(index));
        var added = addedForms ? ReadAddedForms(index, query) : null;
        FillCoveredTitles(index, typed, added, ct);
        // Accuracy first: a literal match (no spelling variant, no typing mistake) before any other.
        string literal = BuildQuery(tokens, fuzzy: false, variants: null);
        // The quoted acronyms the user actually typed, matched against the index's own (FieldQuotedKey).
        var quoted = SeforimDbCatalogTextNormalizer.GetQuotedAbbreviationKeys(query);
        string[] fast = excludedBookIds is { Count: > 0 } ? [FieldBookIdDv] : [];

        var rows = new OrderedRows(typed, added, excludedBookIds);
        try
        {
            rows.Add(Ask(new CatalogRules(typed, added, literal, quoted, scope, exclude)));
            // Few rows: ask also for the words a typing mistake away. Tried on the category path and
            // the author ONLY - never the TOC path, where a one-letter edit is a different chapter -
            // and only for words of 3+ letters.
            if (rows.TypedFound < SparseFuzzyThreshold && tokens.Any(HasFuzzyableWord))
                rows.AddNearMisses(Ask(new CatalogRules(typed, null, literal, quoted, scope, exclude, nearMisses: true)));
            return rows;
        }
        catch { rows.Dispose(); throw; }

        DocumentMatches Ask(CatalogRules rules)
        {
            var (rowsFound, request) = rules.Ask(fast);
            return index.Search(rowsFound, request, ct);
        }
    }

    /// <summary>One search's rows in their order, read by range: the typed ones, the near misses, then
    /// those an added form finds.</summary>
    internal sealed class OrderedRows(QueryReading typed, QueryReading? added, IReadOnlySet<int>? excludedBookIds) : IDisposable
    {
        private DocumentMatches? _found, _nearMisses;
        /// <summary>The addresses of the rows shown, in order: the first <see cref="_typed"/> are typed,
        /// the next <see cref="_near"/> near misses.</summary>
        private ulong[] _rows = [];
        private int _typed, _near;

        /// <summary>How many rows the typed query found, hidden books included.</summary>
        public int TypedFound { get; private set; }

        public int Count => _rows.Length;

        /// <summary>The search's rows: the typed ones stand before the others.</summary>
        public void Add(DocumentMatches found)
        {
            _found = found;
            var flags = found.Flags();
            TypedFound = found.Count;
            if (flags.WordsPerMatch > 0)
            {
                int first = 0;
                while (first < TypedFound)
                {
                    int middle = first + (TypedFound - first) / 2;
                    if (flags.Holds(middle, 0)) first = middle + 1; else TypedFound = middle;
                }
            }
            (_rows, _typed) = Shown(found, TypedFound);
        }

        /// <summary>The rows not typed go after the typed ones; one an added form found too moves here.</summary>
        public void AddNearMisses(DocumentMatches found)
        {
            _nearMisses = found;
            var typedRows = _rows[.._typed];
            var near = Shown(found, 0).Rows.Except(typedRows).ToArray();
            _rows = [.. typedRows, .. near, .. _rows[_typed..].Except(near)];
            _near = near.Length;
        }

        /// <summary>The rows without the books hidden one by one (switched-off libraries, hidden duplicates:
        /// SeforimDbLibraryBookFilter.cs), and how many of the first <paramref name="among"/> are left.</summary>
        private (ulong[] Rows, int Left) Shown(DocumentMatches found, int among)
        {
            var addresses = found.Addresses();
            if (excludedBookIds is not { Count: > 0 }) return (addresses, among);
            var books = Column(found, 0);
            var shown = new List<ulong>(addresses.Length);
            int left = 0;
            for (int i = 0; i < addresses.Length; i++)
            {
                if (excludedBookIds.Contains((int)books[i])) continue;
                shown.Add(addresses[i]);
                if (i < among) left++;
            }
            return (shown.ToArray(), left);
        }

        /// <summary>The rows [from, to), read from stored fields now.</summary>
        public List<CatalogTocHit> Read(int from, int to, bool scoped, CancellationToken ct)
        {
            to = Math.Min(to, Count);
            var hits = new List<CatalogTocHit>(Math.Max(0, to - from));
            for (int i = Math.Max(0, from); i < to; i++)
            {
                ct.ThrowIfCancellationRequested();
                bool isNear = i >= _typed && i < _typed + _near;
                var hit = ReadRow((isNear ? _nearMisses! : _found!).Document(_rows[i]), scoped);
                // The page pre-selects a lone exact row: an added one must not make it "not alone".
                if (i < _typed) hit.IsExact = typed.IsAddress(hit);
                else if (_typed + _near == 0) hit.IsExact = added!.IsAddress(hit);
                hits.Add(hit);
            }
            return hits;
        }

        public void Dispose()
        {
            _found?.Dispose();
            _nearMisses?.Dispose();
        }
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
    /// only marks books, and a book outside the scope is never found.</summary>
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
    /// The search left OPEN: every match, in order, with the reader held, so rows can be read for a
    /// window [from, to) when the page asks and the rest never is. Dispose releases the reader.
    /// Null when no index is open.
    /// </summary>
    public CatalogOrderedMatches? SearchOrdered(string query, IReadOnlyCollection<int>? categoryIds,
        IReadOnlyCollection<int>? excludedCategoryIds, CancellationToken ct = default, bool booksOnly = false,
        IReadOnlySet<int>? excludedBookIds = null)
    {
        if (categoryIds is { Count: 0 }) return CatalogOrderedMatches.Empty(this);
        var tokens = SeforimDbCatalogTextNormalizer.TokenizeCatalogQuery(query);
        if (tokens.Count == 0) return CatalogOrderedMatches.Empty(this);
        if (!TryAcquireIndex(out var lease))
        {
            if (!TryOpenActive() || !TryAcquireIndex(out lease)) return null;
        }
        try
        {
            var scope = CategoryFilter(categoryIds);
            // Books only (the notebooks catalog): the book titles (level 0), no table-of-contents entries.
            // Few titles bring the books a typing mistake away, after them.
            string? found = !booksOnly ? scope : scope is null ? Q.TermU64(FieldLevel, 0) : Q.Bool(must: [scope, Q.TermU64(FieldLevel, 0)]);
            var rows = FindOrdered(lease.Index, tokens, query, found,
                CategoryFilter(excludedCategoryIds is { Count: > 0 } ? excludedCategoryIds : null), ct, excludedBookIds: excludedBookIds);
            var paged = new CatalogOrderedMatches(this, lease, rows, scope is not null);
            lock (_lock) _paged.Add(paged);
            return paged;
        }
        catch
        {
            lease.Release();
            throw;
        }
    }

    /// <summary>One search's ordered matches with its reader held; read rows by range, dispose when the next search replaces it.</summary>
    public sealed class CatalogOrderedMatches : IDisposable
    {
        private readonly SeforimDbCatalogIndex _index;
        private readonly IndexLease? _lease;
        private readonly OrderedRows? _rows;
        private readonly bool _scoped;
        private int _disposed;

        internal CatalogOrderedMatches(SeforimDbCatalogIndex index, IndexLease? lease, OrderedRows? rows, bool scoped)
        { _index = index; _lease = lease; _rows = rows; _scoped = scoped; }

        internal static CatalogOrderedMatches Empty(SeforimDbCatalogIndex index) => new(index, null, null, false);

        public int Count => _rows?.Count ?? 0;

        /// <summary>The rows [from, to) in order, read from stored fields now.</summary>
        public List<CatalogTocHit> Read(int from, int to, CancellationToken ct = default)
            => _rows is null || Volatile.Read(ref _disposed) != 0 ? [] : _rows.Read(from, to, _scoped, ct);

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
            lock (_index._lock) _index._paged.Remove(this);
            _rows?.Dispose();
            _lease?.Release();
        }
    }

    /// <summary>Fewer typed hits than this bring the rows a typing mistake away too.</summary>
    private const int SparseFuzzyThreshold = 10;

    /// <summary>One row from its stored fields.</summary>
    private static CatalogTocHit ReadRow(string stored, bool scoped)
    {
        using var doc = JsonDocument.Parse(stored);
        var root = doc.RootElement;
        string fullTocPath = StoredString(root, FieldFullTocPath) ?? "";
        int level = (int)(StoredLong(root, FieldLevel) ?? 0);
        return new CatalogTocHit
        {
            BookId = (int)(StoredLong(root, FieldBookId) ?? 0),
            LineIndex = (int)(StoredLong(root, FieldLineIndex) ?? -1),
            FullTocPath = fullTocPath,
            TocPath = PathWithoutTitle(root, fullTocPath, level),
            Level = level,
            TreeOrder = StoredLong(root, FieldTreeOrder) ?? 0,
            // Read only for a scoped search (UserSpace needs it to find the hit's root).
            CategoryAncestors = scoped ? CategoryAncestorsOf(root) : [],
        };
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
    /// The rows that say something of the query themselves: a title row, a row whose path ADDS a query
    /// word to its parent's path words, or a row whose parent row is not indexed. Any other row matches
    /// only by what its parent (or its book's title) already holds, and that row is found. A common title
    /// word otherwise finds every row of every such book (hundreds of thousands).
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
        List<string> forms = [word, .. variants?.Lookup(word) ?? []];
        List<string> perWord = [.. IndexedFields.Select(field => Q.Terms(field, forms))];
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
    /// names, and a book outside the scope is never found.</summary>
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
