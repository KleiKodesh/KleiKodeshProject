namespace FtsLib.SeforimDb
{
    /// <summary>
    /// One row returned by <see cref="FtsLib.Index.FtsSeforimIndex.Search"/>.
    /// Immutable — all properties are set at construction time.
    /// </summary>
    public sealed class SearchResult
    {
        /// <summary>The line ID in the seforim database.</summary>
        public long LineId { get; }

        /// <summary>Title of the book this line belongs to.</summary>
        public string BookTitle { get; }

        /// <summary>Raw HTML content of the line as stored in the database.</summary>
        public string Content { get; }

        /// <summary>
        /// The query groups used to find this result — one group per query token,
        /// each containing the concrete index terms that were OR-expanded from that
        /// token (e.g. all fuzzy neighbors of יצחק~ form one group).
        /// Skipped groups (e.g. wildcards with no expansions) are absent from this list.
        /// </summary>
        public System.Collections.Generic.IReadOnlyList<
            System.Collections.Generic.IReadOnlyCollection<string>> MatchedGroups { get; }

        /// <summary>
        /// The number of query groups in the original parsed query, before any
        /// zero-expansion wildcards were skipped. Used to compute word distance
        /// correctly when some groups were silently dropped.
        /// </summary>
        public int OriginalGroupCount { get; }

        /// <summary>
        /// The query's snippet-ready term→group map, prepared ONCE per query and
        /// shared by every result of that query (immutable — safe across threads).
        /// Null only for externally constructed results; the snippet pipeline then
        /// prepares from <see cref="MatchedGroups"/> on demand.
        /// </summary>
        internal Snippets.PreparedQueryGroups Prepared { get; }

        /// <summary>
        /// Where the line sits (book, position) when the corpus is an
        /// <see cref="IFtsPlacedCorpus"/>; all zero otherwise.
        /// </summary>
        public FtsDocumentPlacement Placement { get; }

        /// <summary>The line's position in the index (its result order, 1-based); 0 when the result
        /// did not come off an index walk (FtsSeforimIndex.EvaluateLines).
        /// A caller holding results keys them by it: a later search skips held positions and
        /// merges its new results in index order.</summary>
        public long IndexPosition { get; internal set; }

        /// <summary>On an index with positions, when the search was asked for its sort inputs: the words
        /// between the matched ones in the line's best window (0 = adjacent). Else 0: without positions
        /// the caller's snippet locate gives it.</summary>
        public int WordDistance { get; internal set; }

        /// <summary>With <see cref="WordDistance"/>: the index term of each matched word in that window, in
        /// document order (no context word). Else empty.</summary>
        public string[] WindowTerms { get; internal set; } = System.Array.Empty<string>();

        public SearchResult(long lineId, string bookTitle, string content,
            System.Collections.Generic.IReadOnlyList<
                System.Collections.Generic.IReadOnlyCollection<string>> matchedGroups = null,
            int originalGroupCount = 0)
        {
            LineId             = lineId;
            BookTitle          = bookTitle ?? string.Empty;
            Content            = content   ?? string.Empty;
            MatchedGroups      = matchedGroups ??
                System.Array.Empty<System.Collections.Generic.IReadOnlyCollection<string>>();
            OriginalGroupCount = originalGroupCount > 0
                ? originalGroupCount
                : MatchedGroups.Count;
        }

        internal SearchResult(long lineId, string bookTitle, string content,
            System.Collections.Generic.IReadOnlyList<
                System.Collections.Generic.IReadOnlyCollection<string>> matchedGroups,
            int originalGroupCount,
            Snippets.PreparedQueryGroups prepared)
            : this(lineId, bookTitle, content, matchedGroups, originalGroupCount)
        {
            Prepared = prepared;
        }

        internal SearchResult(long lineId, string bookTitle, string content,
            System.Collections.Generic.IReadOnlyList<
                System.Collections.Generic.IReadOnlyCollection<string>> matchedGroups,
            int originalGroupCount,
            Snippets.PreparedQueryGroups prepared,
            FtsDocumentPlacement placement)
            : this(lineId, bookTitle, content, matchedGroups, originalGroupCount, prepared)
        {
            Placement = placement;
        }

        public override string ToString() => $"[{LineId}] {BookTitle}";
    }
}
