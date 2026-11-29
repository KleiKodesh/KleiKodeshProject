using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodeshService.SeforimDb;

/// <summary>
/// Transport wrapper over <see cref="SeforimDbQueries"/> — read-only access to the user's
/// seforim.db (the large Torah-library content database).
///
/// Core owns the path resolution, the connection policy, the schema probing, the line-content
/// codec and every one of the queries below, with their SQL in SeforimDbSqlStrings. The only
/// thing this class adds is the service's ERROR POLICY: Core returns data or throws (it never
/// swallows), and a service RPC answers an empty result with a logged error rather than taking
/// the connection down. That decision belongs to a host, which is why it lives here.
///
/// The row types are Core's and are serialized straight onto the wire; there are no mirrors.
/// </summary>
public sealed class SeforimDbService(ILogger<SeforimDbService> logger)
{
    private readonly SeforimDbQueries _queries = new();

    /// <summary>The Core query object, for Core operations that take it together with another service's Core object.</summary>
    public SeforimDbQueries Queries => _queries;

    /// <summary>Whether there is a database to read — false when the user has chosen none, or
    /// the one they chose has moved.</summary>
    public bool HasDb => _queries.IsAvailable;

    public enum ReadState { Readable, Busy, Unreadable }

    private string? _lastReadFailure; // polled every few seconds: log a failure once, not per poll

    /// <summary>Whether the database exists AND answers a query. <see cref="ReadState.Busy"/>
    /// = a TRANSIENT failure (SQLITE_BUSY / SQLITE_LOCKED, a file I/O error — another process
    /// is writing or updating it) that clears by itself; <see cref="ReadState.Unreadable"/> =
    /// not a seforim database, corrupt, or missing. One cheap read; the page polls it for its
    /// "library cannot be read" banner, which it shows only for Unreadable.</summary>
    public ReadState CheckRead()
    {
        if (!HasDb) return ReadState.Unreadable;
        try
        {
            _queries.GetBookById(1);
            _lastReadFailure = null;
            return ReadState.Readable;
        }
        catch (Exception ex)
        {
            bool transient = IsTransientReadError(ex);
            string key = (transient ? "busy: " : "unreadable: ") + ex.GetType().Name + ": " + ex.Message;
            if (key != _lastReadFailure)
            {
                _lastReadFailure = key;
                if (transient) logger.LogInformation(ex, "seforim DB read check: busy (transient)");
                else logger.LogWarning(ex, "seforim DB read check: unreadable");
            }
            return transient ? ReadState.Busy : ReadState.Unreadable;
        }
    }

    private static bool IsTransientReadError(Exception ex)
    {
        for (Exception? e = ex; e != null; e = e.InnerException)
        {
            // SQLITE_BUSY = 5, SQLITE_LOCKED = 6 (primary code; extended codes keep it in the low byte).
            if (e is Microsoft.Data.Sqlite.SqliteException sql
                && ((sql.SqliteErrorCode & 0xFF) == 5 || (sql.SqliteErrorCode & 0xFF) == 6))
                return true;
            if (e is IOException) return true;
        }
        return false;
    }

    /// <summary>Idle memory trim: drop the cached book/category catalog (see Core).</summary>
    public void ClearCatalogCache() => _queries.ClearCatalogCache();

    /// <summary>
    /// Client-triggered warm-up — called by an app when IT loads (never at service boot; boot
    /// stays idle by design). Pays the one-time cold costs in the background so the user's first
    /// real query does not: loading the SQLite native library, opening the first pooled
    /// connection, running the hot read paths once (the catalog's top level) and JITting them.
    ///
    /// Fire-and-forget is the HOST's choice: Core's Warmup runs synchronously and throws what it
    /// hits, precisely so the caller decides where it runs and what a failure means. Here it
    /// means nothing — the first real query will warm instead.
    /// </summary>
    public void Warmup()
    {
        if (!HasDb) return;
        _ = Task.Run(() =>
        {
            try
            {
                _queries.Warmup();
                logger.LogInformation("seforim DB warm-up complete (client-triggered)");
            }
            catch { /* best-effort — the first real query will warm instead */ }
        });
    }

    // ── Queries ───────────────────────────────────────────────────────────────────
    //
    // Every one of these is a straight delegation. Core holds the SQL and the row reading;
    // Run supplies the "no database / failed" answer this transport wants.


    public BookInfo? GetBookById(int id) =>
        Run(() => _queries.GetBookById(id), null, "getBookById");

    public BookMetadataRow? GetBookMetadata(int bookId) =>
        Run(() => _queries.GetBookMetadata(bookId), null, "getBookMetadata");

    public List<BookVersionRow> GetBookVersions(int bookId) =>
        Run(() => _queries.GetBookVersions(bookId), new List<BookVersionRow>(), "getBookVersions");

    public List<LineRow> GetLinesPaged(int bookId, int limit, int offset, int versionId = 0) =>
        Run(() => _queries.GetLinesPaged(bookId, limit, offset, versionId), new List<LineRow>(), "getLinesPaged");

    /// <summary>The in-book / commentary substring search, whole (Core decides index vs scan).</summary>
    public List<global::KitveiHakodesh.Core.SeforimDb.SeforimDbLineTextScan.RangeHit> SubstringSearch(
        global::KitveiHakodesh.Core.SeforimDbFullTextSearch.SeforimDbFtsIndexCoordinator index,
        string query, IReadOnlyList<global::KitveiHakodesh.Core.SeforimDbFullTextSearch.FtsLineRange> ranges, int versionId) =>
        Run(() => global::KitveiHakodesh.Core.SeforimDb.SeforimDbLineSubstringSearch.Search(index, _queries, query, ranges, versionId),
            new List<global::KitveiHakodesh.Core.SeforimDb.SeforimDbLineTextScan.RangeHit>(), "linesSubstringSearch");

    public int[] GetLineIds(int bookId, int fromIndex, int toIndex) =>
        Run(() => _queries.GetLineIds(bookId, fromIndex, toIndex), Array.Empty<int>(), "getLineIds");

    public int FindLineByPageMarker(int bookId, string overlay, List<string> values, int fromIndex, int toIndex) =>
        Run(() => _queries.FindLineByPageMarker(bookId, overlay, values, fromIndex, toIndex), -1, "findLineByPageMarker");

    public int FindLineByHeRefSuffix(int bookId, string suffix) =>
        Run(() => _queries.FindLineByHeRefSuffix(bookId, suffix), -1, "findLineByHeRefSuffix");

    public int[]? GetLineCharCounts(int bookId) =>
        Run(() => _queries.GetLineCharCounts(bookId), null, "getLineCharCounts");

    public List<TocEntryRow> GetAllTocEntries(int bookId) =>
        Run(() => _queries.GetAllTocEntries(bookId), new List<TocEntryRow>(), "getAllTocEntries");

    public List<TocEntryRow> GetAllAltTocEntries(int structureId) =>
        Run(() => _queries.GetAllAltTocEntries(structureId), new List<TocEntryRow>(), "getAllAltTocEntries");

    public List<AltTocStructureRow> GetAltTocStructures(int bookId) =>
        Run(() => _queries.GetAltTocStructures(bookId), new List<AltTocStructureRow>(), "getAltTocStructures");

    public List<AltTocStructureWithEntries> GetAltTocForBook(int bookId) =>
        Run(() => _queries.GetAltTocForBook(bookId), new List<AltTocStructureWithEntries>(), "getAltTocForBook");

    public List<TocPrefixRow> GetTocEntryByTextPrefix(int bookId, string pattern) =>
        Run(() => _queries.GetTocEntryByTextPrefix(bookId, pattern), new List<TocPrefixRow>(), "getTocEntryByTextPrefix");

    public List<TocTitleRow> GetTocTitlesForBooks(List<int> bookIds, string? filterWord) =>
        Run(() => _queries.GetTocTitlesForBooks(bookIds, filterWord), new List<TocTitleRow>(), "getTocTitlesForBooks");

    public List<CommentaryLinkRow> GetCommentaryLinksForSourceLineRange(List<int> lineIds) =>
        Run(() => _queries.GetCommentaryLinksForSourceLineRange(lineIds), new List<CommentaryLinkRow>(), "getCommentaryLinksForSourceLineRange");

    // A failed or DB-less call answers Supported = true with no rows. Supported = false means
    // "this schema has no link_anchor", which the page caches until it reloads — a transient
    // failure must not switch word links off for the rest of the session.
    public WordLinkAnchorsResult GetWordLinkAnchorsForLines(List<int> lineIds) =>
        Run(() => _queries.GetWordLinkAnchorsForLines(lineIds), new WordLinkAnchorsResult { Supported = true }, "getWordLinkAnchorsForLines");

    // Same contract as GetWordLinkAnchorsForLines: a failure answers Supported = true, no rows.
    public LineNotesResult GetLineNotesForLines(List<int> lineIds) =>
        Run(() => _queries.GetLineNotesForLines(lineIds), new LineNotesResult { Supported = true }, "getLineNotesForLines");

    // Same contract per half as the two calls it joins: a failure answers Supported = true, no rows.
    public LineDecorationsResult GetLineDecorationsForLines(List<int> anchorLineIds, List<int> noteLineIds) =>
        Run(() => _queries.GetLineDecorationsForLines(anchorLineIds, noteLineIds),
            new LineDecorationsResult { Anchors = new WordLinkAnchorsResult { Supported = true }, Notes = new LineNotesResult { Supported = true } },
            "getLineDecorationsForLines");

    public WordLinkPreviewResult GetWordLinkPreview(int lineId) =>
        Run(() => _queries.GetWordLinkPreview(lineId), new WordLinkPreviewResult(), "getWordLinkPreview");

    public WordLinkTargetsResult GetWordLinkAnchorTargetsForBook(int bookId) =>
        Run(() => _queries.GetWordLinkAnchorTargetsForBook(bookId), new WordLinkTargetsResult { Supported = true }, "getWordLinkAnchorTargetsForBook");

    public List<LineContentRow> GetLineContents(List<int> lineIds) =>
        Run(() => _queries.GetLineContents(lineIds), new List<LineContentRow>(), "getLineContents");

    public List<ConnectionTypeRow> GetAllConnectionTypes() =>
        Run(() => _queries.GetAllConnectionTypes(), new List<ConnectionTypeRow>(), "getAllConnectionTypes");

    public List<DefaultCommentatorRow> GetDefaultCommentators(int bookId) =>
        Run(() => _queries.GetDefaultCommentators(bookId), new List<DefaultCommentatorRow>(), "getDefaultCommentators");

    public List<ReverseLineRow> GetReverseLineData(List<int> lineIds, List<int> typeIds) =>
        Run(() => _queries.GetReverseLineData(lineIds, typeIds), new List<ReverseLineRow>(), "getReverseLineData");

    public List<ReverseBookRow> GetReverseBooks(int bookId, List<int> typeIds) =>
        Run(() => _queries.GetReverseBooks(bookId, typeIds), new List<ReverseBookRow>(), "getReverseBooks");

    public List<StaticFilterRow> GetStaticFilterBooks(int sourceBookId, List<int> typeIds) =>
        Run(() => _queries.GetStaticFilterBooks(sourceBookId, typeIds), new List<StaticFilterRow>(), "getStaticFilterBooks");

    public List<SectionNavRow> GetSectionWithCommentary(int mainBookId, int commentaryBookId, int lineIndex, bool next) =>
        Run(() => _queries.GetSectionWithCommentary(mainBookId, commentaryBookId, lineIndex, next), new List<SectionNavRow>(), "getSectionWithCommentary");

    public List<TocSectionRow> GetTocSectionWithCommentary(int mainBookId, int commentaryBookId, List<int> rangePairs, bool next) =>
        Run(() => _queries.GetTocSectionWithCommentary(mainBookId, commentaryBookId, rangePairs, next), new List<TocSectionRow>(), "getTocSectionWithCommentary");

    public CommentaryFilterGroupList GetCommentaryFilterGroups(int bookId) =>
        Run(() => _queries.GetCommentaryFilterGroups(bookId), new CommentaryFilterGroupList(), "getCommentaryFilterGroups");

    public RelatedBooksList GetRelatedBooks(int bookId) =>
        Run(() => _queries.GetRelatedBooks(bookId), new RelatedBooksList(), "getRelatedBooks");

    public int? ResolveRelatedTarget(int fromBookId, int topLineIndex, RelatedBook target) =>
        Run(() => _queries.ResolveRelatedTarget(fromBookId, topLineIndex, target), (int?)null, "resolveRelatedTarget");


    public TocPathsForLinesResult GetTocPathsForLines(List<int> lineIds) =>
        Run(() => _queries.GetTocPathsForLines(lineIds), new TocPathsForLinesResult(), "getTocPathsForLines");


    public List<int> OrderBooks(List<int> bookIds, string order) =>
        Run(() => _queries.OrderBooks(bookIds, order), bookIds, "orderBooks");

    public CategoryContents GetCategoryContents(int? categoryId) =>
        Run(() => _queries.GetCategoryContents(categoryId), new CategoryContents(), "getCategoryContents");

    public List<CategoryChainStep> GetCategoryChain(int categoryId) =>
        Run(() => _queries.GetCategoryChain(categoryId), new List<CategoryChainStep>(), "getCategoryChain");

    // A failure answers an empty chain per id, as N getCategoryChain calls would.
    public List<List<CategoryChainStep>> GetCategoryChains(List<int> categoryIds) =>
        Run(() => _queries.GetCategoryChains(categoryIds),
            categoryIds.Select(_ => new List<CategoryChainStep>()).ToList(), "getCategoryChains");

    public CatalogPathMatch ResolveCatalogPath(List<string> titles) =>
        Run(() => _queries.ResolveCatalogPath(titles), new CatalogPathMatch(), "resolveCatalogPath");

    public List<BookCategoryChain> GetBookCategoryChains(List<int> bookIds) =>
        Run(() => _queries.GetBookCategoryChains(bookIds), new List<BookCategoryChain>(), "getBookCategoryChains");

    // Fails closed to the given ids: a filter that cannot be evaluated hides nothing.
    public List<int> FilterBooksBySelection(List<int> bookIds, List<BookSelectionRule> rules) =>
        Run(() => _queries.FilterBooksBySelection(bookIds, rules), bookIds, "filterBooksBySelection");

    // Throws instead of answering empty: the page holds a missing row as "not in the library"
    // for good, so a passing failure (DB not open yet) would blank those titles forever.
    public List<BookSummaryRow> GetBookSummaries(List<int> bookIds) =>
        HasDb ? _queries.GetBookSummaries(bookIds) : throw new InvalidOperationException("seforim DB not available");

    public List<CatalogBookRow> FindCatalogBooks(string query, int limit) =>
        Run(() => _queries.FindCatalogBooks(query, limit), new List<CatalogBookRow>(), "findCatalogBooks");

    public BookSummaryRow? ResolveCatalogBook(int? bookId, string? title) =>
        Run(() => _queries.ResolveCatalogBook(bookId, title), (BookSummaryRow?)null, "resolveCatalogBook");

    public CatalogTreeNode? GetCatalogTree(string? path, bool includeBooks) =>
        Run(() => _queries.GetCatalogTree(path, includeBooks), (CatalogTreeNode?)null, "getCatalogTree");

    public CommentaryList GetCommentaryList(List<int> lineIds, int bookId, int fromIndex, int toIndex) =>
        Run(() => _queries.GetCommentaryList(lineIds, bookId, fromIndex, toIndex), new CommentaryList(), "getCommentaryList");

    public List<LineBookRow> GetBookIdsForLines(List<int> lineIds) =>
        Run(() => _queries.GetBookIdsForLines(lineIds), new List<LineBookRow>(), "getBookIdsForLines");

    public List<LineIndexRow> GetLineIndexFromLineId(int lineId) =>
        Run(() => _queries.GetLineIndexFromLineId(lineId), new List<LineIndexRow>(), "getLineIndexFromLineId");

    public List<BookIdRow> GetBookIdsByTitlePattern(string pattern) =>
        Run(() => _queries.GetBookIdsByTitlePattern(pattern), new List<BookIdRow>(), "getBookIdsByTitlePattern");

    public List<int> FindBooksByName(List<List<BookNameQuery>> groups) =>
        Run(() => _queries.FindBooksByName(groups), new List<int>(), "findBooksByName");

    public List<BookIdRow> GetBookIdByExactTitle(string title) =>
        Run(() => _queries.GetBookIdByExactTitle(title), new List<BookIdRow>(), "getBookIdByExactTitle");

    public List<RawLineRow> GetLineByBookAndLineIndex(int bookId, int lineIndex) =>
        Run(() => _queries.GetLineByBookAndLineIndex(bookId, lineIndex), new List<RawLineRow>(), "getLineByBookAndLineIndex");

    public List<BookLineRow> GetLinesByBookIndexes(List<BookLineIndexPair> pairs) =>
        Run(() => _queries.GetLinesByBookIndexes(pairs.ConvertAll(p => (p.BookId, p.LineIndex))),
            new List<BookLineRow>(), "getLinesByBookIndexes");

    public List<BookSourceNameRow> GetBookSourceName(int bookId) =>
        Run(() => _queries.GetBookSourceName(bookId), new List<BookSourceNameRow>(), "getBookSourceName");

    public List<SchemaMetaValueRow> GetLibraryDbVersion() =>
        Run(() => _queries.GetLibraryDbVersion(), new List<SchemaMetaValueRow>(), "getLibraryDbVersion");

    public List<LineRefRow> GetLineRefAndContent(int bookId, int lineIndex) =>
        Run(() => _queries.GetLineRefAndContent(bookId, lineIndex), new List<LineRefRow>(), "getLineRefAndContent");
    /// <summary>Runs one Core query under the service's error policy: no database, or a query
    /// that threw, becomes <paramref name="whenUnavailable"/> plus a log line — never an
    /// exception escaping into the RPC loop.</summary>
    private T Run<T>(Func<T> query, T whenUnavailable, string op)
    {
        if (!HasDb)
        {
            logger.LogWarning("seforim DB not available (path={Path})", _queries.DatabasePath ?? "<unset>");
            return whenUnavailable;
        }
        try { return query(); }
        catch (Exception ex)
        {
            logger.LogError(ex, "{Op} failed", op);
            return whenUnavailable;
        }
    }
}
