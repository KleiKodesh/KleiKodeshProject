using System.Collections.Generic;
using MessagePack;

namespace KitveiHakodesh.Core.SeforimDb
{
    // The row shapes the seforim-DB queries return. One file because they are one contract:
    // a SELECT list and the type it fills belong together, and jumping between 29 files to
    // read one query's result is worse than scrolling one.
    //
    // These ARE the wire types. Both transports serialize them directly, so a change to a
    // SELECT list here reaches the frontend with nothing in between to keep in step.
    // The frontend counterpart is vue-frontend/src/webview-host/queries.types.ts.
    //
    // The *Args and {Rows} envelopes that used to sit alongside these stay with the
    // transport that shapes them — they describe RPC calls, not data.

    /// <summary>The commentary panel's filter tree groups, in display order.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class CommentaryFilterGroupList
    {
        public List<CommentaryFilterGroup> Groups { get; set; } = new();
    }

    /// <summary>One filter-tree row: a book under a connection-type section (and, for
    /// commentaries and other links, a category sub-section). The frontend CommentaryGroup
    /// minus its lines.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class CommentaryFilterGroup
    {
        public int BookId { get; set; }
        public string BookTitle { get; set; } = "";
        public string Path { get; set; } = "";
        public List<string> ConnectionTypes { get; set; } = new();
        public string Category { get; set; } = "";
        public string SectionLabel { get; set; } = "";
        public string? SubSectionLabel { get; set; }
    }

    /// <summary>The book view's related-books list, sections in display order.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class RelatedBooksList
    {
        public List<RelatedBooksSection> Sections { get; set; } = new();
    }

    /// <summary>One section of the related-books list. Either a commentary-panel section
    /// (<see cref="Label"/>: the category or connection-type label the panel uses), or the
    /// commentaries of one of the book's base texts (<see cref="CommentariesOfBookId"/> set,
    /// <see cref="CommentariesOfTitle"/> its title, Label null - the UI words the caption).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class RelatedBooksSection
    {
        public string? Label { get; set; }
        public int? CommentariesOfBookId { get; set; }
        public string? CommentariesOfTitle { get; set; }
        public List<RelatedBook> Books { get; set; } = new();
    }

    /// <summary>A related book. The routing fields go back unchanged to
    /// SeforimDbQueries.ResolveRelatedTarget when the book is clicked.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class RelatedBook
    {
        public int BookId { get; set; }
        public string Title { get; set; } = "";
        /// <summary>A base text of the open book: its links point AT the open book.</summary>
        public bool IsBaseText { get; set; }
        /// <summary>Set for a commentary of a base text: its line is reached through that base.</summary>
        public int? ViaSourceBookId { get; set; }
        /// <summary>The book's own primary base, when that is a commentary on the via-base.</summary>
        public int? ChainBaseBookId { get; set; }
    }

    /// <summary>An alternate text version of a book — the version overlay picker's rows.
    /// Only versions that actually carry content are returned.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BookVersionRow
    {
        public int Id { get; set; }
        /// <summary>The upstream key, usually English. Stable; used for persistence.</summary>
        public string VersionTitle { get; set; } = "";
        /// <summary>Display name. Often absent, in which case the caller shows VersionTitle.</summary>
        public string? HeVersionTitle { get; set; }
        public string? VersionSource { get; set; }
        public string? VersionNotes { get; set; }
        public string? HeVersionNotes { get; set; }
    }

    /// <summary>The name of the upstream source a book came from.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BookSourceNameRow { public string SourceName { get; set; } = ""; }

    /// <summary>
    /// Everything the library records ABOUT a book - its credits, provenance and licence - for
    /// the book view's info popover. Every field is optional: the two library schemas differ
    /// (heDesc, collectiveTitleHe and the licence tables exist in only one of them), and most
    /// books fill only a few. The lists are empty, never null, when the book has none.
    /// </summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BookMetadataRow
    {
        public string Title { get; set; } = "";
        public string? HeRef { get; set; }
        public string? CollectiveTitle { get; set; }
        public string? ShortDescription { get; set; }
        public string? Description { get; set; }
        public string? CategoryTitle { get; set; }
        public string? SourceName { get; set; }
        public List<string> Authors { get; set; } = new();
        public List<string> PublicationPlaces { get; set; } = new();
        public List<string> PublicationDates { get; set; } = new();
        public List<string> Topics { get; set; } = new();
        /// <summary>Licence codes as the library spells them (CC-BY, Public Domain, ...).</summary>
        public List<string> Licenses { get; set; } = new();
        /// <summary>Where the edition text came from - a name or a URL, as recorded.</summary>
        public List<string> EditionSources { get; set; } = new();
    }

    /// <summary>One value out of the library's schema_meta table.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class SchemaMetaValueRow { public string Value { get; set; } = ""; }

    /// <summary>A line's canonical reference and stored text, for verifying a reported mistake
    /// against what the library actually holds.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class LineRefRow
    {
        public int Id { get; set; }
        public int LineIndex { get; set; }
        /// <summary>Nullable in the database — structural lines carry no reference.</summary>
        public string? HeRef { get; set; }
        public string Content { get; set; } = "";
    }

    /// <summary>A category tree row — matches CategoryRow in webview-host/queries.types.ts.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class CategoryRow
    {
        public int Id { get; set; }
        public int? ParentId { get; set; }
        public string Title { get; set; } = "";
        public int Level { get; set; }
    }

    /// <summary>A catalog book row — matches BookRow in webview-host/queries.types.ts (query subset).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BookRow
    {
        public int Id { get; set; }
        public int CategoryId { get; set; }
        public string Title { get; set; } = "";
        public int? HasTeamim { get; set; }
        public string? Authors { get; set; }
        /// <summary>The book's precedence in the library (<see cref="SeforimDbBookTreeOrder"/>):
        /// the one order every ranking — catalog search, full-text results, commentary
        /// panel — ties on. Rows are returned sorted by it.</summary>
        public int TreeOrder { get; set; }
        /// <summary>The publisher's limits (Otzaria `book_protection`, schema 7+); null = none.</summary>
        public BookProtection? Protection { get; set; }
        /// <summary>The publisher's credit line shown above the book's text (Otzaria `banner` +
        /// `book_banner`, schema 7+), `{title}` already expanded; may hold `[label](url)` links.
        /// Null = none.</summary>
        public string? PublisherBanner { get; set; }
    }

    /// <summary>Single-book metadata — matches BookInfo in webview-host/queries.types.ts.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BookInfo
    {
        public string Title { get; set; } = "";
        /// <summary>The book's catalog categories, root first.</summary>
        public List<string> CategoryPath { get; set; } = new();
        public int TotalLines { get; set; }
        public int HasTeamim { get; set; }
        public int HasTargumConnection { get; set; }
        public int HasReferenceConnection { get; set; }
        public int HasSourceConnection { get; set; }
        public int HasCommentaryConnection { get; set; }
        public int HasOtherConnection { get; set; }
        /// <summary>1 when the library marks the book a commentary (book.dependenceType).</summary>
        public int IsCommentary { get; set; }
        /// <summary>The publisher's limits (see <see cref="BookRow.Protection"/>). Null = none.</summary>
        public BookProtection? Protection { get; set; }
        /// <summary>The publisher's credit line (see <see cref="BookRow.PublisherBanner"/>). Null = none.</summary>
        public string? PublisherBanner { get; set; }
    }

    /// <summary>A streamed line row — matches { id, lineIndex, content } in fetchRange().</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class LineRow
    {
        public int Id { get; set; }
        public int LineIndex { get; set; }
        public string Content { get; set; } = "";
    }

    /// <summary>Main/alt TOC entry — matches TocEntry (TreeNodeItem + lineId/lineIndex).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class TocEntryRow
    {
        public int Id { get; set; }
        public int? ParentId { get; set; }
        public int Level { get; set; }
        public int? LineId { get; set; }
        public int HasChildren { get; set; }
        public string Text { get; set; } = "";
        public int? LineIndex { get; set; }
        /// <summary>Set on main-TOC rows merged in from an alt structure (the seifim): that
        /// structure's id. Null on the book's own TOC rows and on alt-TOC rows.</summary>
        public int? AltStructureId { get; set; }
    }

    /// <summary>Alt-TOC structure — matches AltTocStructure.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class AltTocStructureRow
    {
        public int Id { get; set; }
        public string Key { get; set; } = "";
        public string? Title { get; set; }
        public string? HeTitle { get; set; }
    }

    /// <summary>A line found by (bookId, lineIndex) - GetLinesByBookIndexes.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BookLineRow
    {
        public int Id { get; set; }
        public int BookId { get; set; }
        public int LineIndex { get; set; }
        public string Content { get; set; } = "";
    }

    /// <summary>One alt-TOC structure of a book with all its entries (GetAltTocForBook).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class AltTocStructureWithEntries
    {
        public AltTocStructureRow Structure { get; set; } = new();
        public List<TocEntryRow> Entries { get; set; } = new();
    }

    /// <summary>TOC-search row — matches TocRow { id, parentId, bookId, text, lineIndex }.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class TocTitleRow
    {
        public int Id { get; set; }
        public int? ParentId { get; set; }
        public int BookId { get; set; }
        public string Text { get; set; } = "";
        public int? LineIndex { get; set; }
    }

    /// <summary>Daf-yomi prefix hit — matches { id, lineIndex }.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class TocPrefixRow { public int Id { get; set; } public int? LineIndex { get; set; } }

    /// <summary>Links-only commentary row — matches useCommentary's forward query shape.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class CommentaryLinkRow
    {
        public int TargetBookId { get; set; }
        public int TargetLineId { get; set; }
        public int ConnectionTypeId { get; set; }
        public int LineIndex { get; set; }
    }

    /// <summary>Forward commentary links for a range of source lines, grouped by target book and
    /// connection type: one entry per (book, type) with its DISTINCT target line ids and their
    /// line indexes as parallel arrays. Ids and numbers only — a whole-book range (~55k links)
    /// is a few hundred KB instead of the ~4 MB the per-row shape cost.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class CommentaryLinkGroupRow
    {
        public int TargetBookId { get; set; }
        public int ConnectionTypeId { get; set; }
        public int[] LineIds { get; set; } = System.Array.Empty<int>();
        public int[] LineIndexes { get; set; } = System.Array.Empty<int>();
    }

    /// <summary>A link group seen from its TARGET end: the source book and ITS lines that point
    /// at the lines asked about. Same parallel-array shape as CommentaryLinkGroupRow.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class IncomingLinkGroupRow
    {
        public int SourceBookId { get; set; }
        public int ConnectionTypeId { get; set; }
        public int[] LineIds { get; set; } = System.Array.Empty<int>();
        public int[] LineIndexes { get; set; } = System.Array.Empty<int>();
    }

    /// <summary>Everything the commentary pane needs for a range of lines, in ONE call: the
    /// forward link groups, the links pointing AT those lines (the other end of links Sefaria
    /// stored in alphabetical order - see SeforimDbSqlStrings.GetIncomingLinkGroupsForTargetLineRange),
    /// and which of the incoming books the catalogue files as commentaries on this book
    /// (SeforimDbSqlStrings.GetCatalogCommentaryBooks), so the pane can shelve those with
    /// the commentaries and the rest under links.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class CommentaryLinkGroups
    {
        public List<CommentaryLinkGroupRow> Rows { get; set; } = new();
        public List<IncomingLinkGroupRow> Incoming { get; set; } = new();
        public int[] CatalogCommentaryBookIds { get; set; } = System.Array.Empty<int>();
    }

    /// <summary>Word-level link anchor (link_anchor ⋈ link) for a source line. CharStart/CharEnd
    /// are visible-char offsets into the line's raw content (upstream countVisibleChars convention:
    /// tags = 0, entity = 1, everything else — including diacritics — = 1). CharEnd null = point
    /// anchor (inline marker); Label = the printed marker letter when the source declares one.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class WordLinkAnchorRow
    {
        public int LineId { get; set; }
        public int CharStart { get; set; }
        public int? CharEnd { get; set; }
        public string? Label { get; set; }
        public int TargetBookId { get; set; }
        public int TargetLineId { get; set; }
        public int TargetLineIndex { get; set; }
        public int SourceBookId { get; set; }
        /// <summary>The target book's title, joined in the query.</summary>
        public string? TargetBookTitle { get; set; }
    }

    /// <summary>One inline note (footnote) of a line, from Otzaria's `line_note` table (schema 7+).
    /// HasMarker = the line keeps a `&lt;sup class="footnote-marker"&gt;` for it: the k-th note with a
    /// marker belongs to the k-th such marker of the line (Otzaria's own matching). CharPos = UTF-16
    /// offset in the rehydrated line, -1 when unknown. Body = the decoded note HTML.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class LineNoteRow
    {
        public int LineId { get; set; }
        public int NoteIndex { get; set; }
        public int CharPos { get; set; }
        public bool HasMarker { get; set; }
        public string Body { get; set; } = "";
    }

    /// <summary>Supported=false → the open DB has no line_note table; callers should stop asking.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class LineNotesResult
    {
        public bool Supported { get; set; }
        public List<LineNoteRow> Rows { get; set; } = new();
    }

    /// <summary>Supported=false → the open DB's schema predates link_anchor; callers should stop asking.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class WordLinkAnchorsResult
    {
        public bool Supported { get; set; }
        public List<WordLinkAnchorRow> Rows { get; set; } = new();
    }

    /// <summary>One distinct (commentary book, anchor label) pair of a source book's word-link
    /// anchors. Feeds the frontend's per-book fallback-treatment ranking and its sign-vocabulary
    /// guard — see SeforimDbSqlStrings.GetWordLinkAnchorTargetsForBook.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class WordLinkTargetRow
    {
        public int TargetBookId { get; set; }
        public string? Label { get; set; }
        /// <summary>The commentary book's title, joined in the query.</summary>
        public string? TargetTitle { get; set; }
    }

    /// <summary>Supported=false → the open DB's schema predates link_anchor; callers should stop asking.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class WordLinkTargetsResult
    {
        public bool Supported { get; set; }
        public List<WordLinkTargetRow> Rows { get; set; } = new();
    }

    /// <summary>The lines view's per-window decorations: word-link anchors + inline notes.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class LineDecorationsResult
    {
        public WordLinkAnchorsResult Anchors { get; set; } = new();
        public LineNotesResult Notes { get; set; } = new();
    }

    /// <summary>A word-link target's TOC section: its lines, the cited one at FocusIndex.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class WordLinkPreviewSection
    {
        public string TocText { get; set; } = "";
        public int FocusIndex { get; set; }
        public List<LineRow> Lines { get; set; } = new();
    }

    /// <summary>A word-link hover preview. Empty Content = nothing to show.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class WordLinkPreviewResult
    {
        public int BookId { get; set; }
        public string BookTitle { get; set; } = "";
        public int LineIndex { get; set; }
        public string Content { get; set; } = "";
        public string TocPath { get; set; } = "";
        public WordLinkPreviewSection? Section { get; set; }
    }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class LineContentRow { public int Id { get; set; } public string Content { get; set; } = ""; }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class ConnectionTypeRow { public int Id { get; set; } public string Name { get; set; } = ""; }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class DefaultCommentatorRow { public int CommentatorBookId { get; set; } }

    /// <summary>Reverse-lookup source/targum line — matches the reverse-query row shape.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class ReverseLineRow
    {
        public int SourceBookId { get; set; }
        public int SourceLineId { get; set; }
        public int LineIndex { get; set; }
        public string Content { get; set; } = "";
    }

    /// <summary>A ReverseLineRow without its text: one base-text line (see GetReverseLines).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class ReverseLineRefRow
    {
        public int SourceBookId { get; set; }
        public int SourceLineId { get; set; }
        public int LineIndex { get; set; }
    }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class ReverseBookRow { public int SourceBookId { get; set; } }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class StaticFilterRow { public int TargetBookId { get; set; } public int ConnectionTypeId { get; set; } }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class SectionNavRow { public int Id { get; set; } public int LineIndex { get; set; } }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class TocSectionRow { public int SectionStart { get; set; } }


    /// <summary>Which TOC entry a requested line sits under. The path TEXT is not here: lines of one
    /// section share an entry, so the text rides once per entry in <see cref="TocEntryPathRow"/>.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class LineTocEntryRow { public int LineId { get; set; } public int BookId { get; set; } public int TocEntryId { get; set; } }

    /// <summary>Full TOC path (root to leaf, space-joined, book-title root stripped) of one entry.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class TocEntryPathRow { public int TocEntryId { get; set; } public string Path { get; set; } = ""; }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class TocPathsForLinesResult
    {
        public List<LineTocEntryRow> Lines { get; set; } = new();
        public List<TocEntryPathRow> Paths { get; set; } = new();
    }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class EnclosingTocPathRow { public int GroupKey { get; set; } public int BookId { get; set; } public string TocPath { get; set; } = ""; }

    // ── Plain data the SQL calls hand to the thinking files (not wire types) ──────────────────

    /// <summary>A book's own rows as read: its metadata plus the raw protection level and banner.</summary>
    internal sealed record BookInfoData(BookInfo Info, int? ProtectionLevel, string? BannerText, string? BannerBookTitle);

    /// <summary>What a commentary list needs to know of a set of books, as read: their title and
    /// category, the folder titles of those categories (leaf first), and the stored tree orders.</summary>
    internal sealed class BookFactsData
    {
        public Dictionary<int, (string Title, int? CategoryId)> Books { get; } = new();
        public Dictionary<int, List<string>> CategoryChains { get; } = new();
        public Dictionary<int, int> TreeOrders { get; } = new();
    }

    /// <summary>Everything one commentary list is built from, read on ONE connection.</summary>
    internal sealed record CommentaryListData(
        Dictionary<int, string> TypeNames,
        CommentaryLinkGroups LinkGroups,
        List<ReverseLineRefRow> ReverseRows,
        BookFactsData Facts);

    /// <summary>What the stored tree order is judged stale by: do the tables exist, what were they
    /// built from, and the library's totals now.</summary>
    internal sealed record BookTreeOrderState(bool TablesExist, string? StoredSignature, long[] CategoryTotals, long[] BookTotals);

    /// <summary>One row group of the commentary panel: a book in one section, with the lines of
    /// the tapped line(s) it comments on - ids and indexes only, the text comes per window.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class CommentaryListGroup
    {
        public int BookId { get; set; }
        public string BookTitle { get; set; } = "";
        public string Path { get; set; } = "";
        public string[] ConnectionTypes { get; set; } = System.Array.Empty<string>();
        /// <summary>The group's lines, ascending by line index (parallel to <see cref="LineIndexes"/>).</summary>
        public int[] LineIds { get; set; } = System.Array.Empty<int>();
        public int[] LineIndexes { get; set; } = System.Array.Empty<int>();
        /// <summary>The section the book's folders put it in.</summary>
        public string Category { get; set; } = "";
        public string SectionLabel { get; set; } = "";
        public string? SubSectionLabel { get; set; }
        /// <summary>The chapter path shown beside the book's title in the group's header: the path of
        /// the group's first line, or - for a whole section - of the section enclosing the group's lines.
        /// "" when the book has none.</summary>
        public string TocPath { get; set; } = "";
        /// <summary>The publisher's limits on the book (copy limit); null = none.</summary>
        public BookProtection? Protection { get; set; }
    }

    /// <summary>The commentary panel's whole structure for the tapped line(s), in display order -
    /// built by Core in one call (see SeforimDbCommentaryList.cs).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class CommentaryList
    {
        public List<CommentaryListGroup> Groups { get; set; } = new();
    }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BookSummaryRow
    {
        public int Id { get; set; }
        public string Title { get; set; } = "";
        /// <summary>The book's catalog categories, root first.</summary>
        public List<string> CategoryPath { get; set; } = new();
        /// <summary>The book's authors, ', '-joined; "" when it has none.</summary>
        public string Authors { get; set; } = "";
    }

    /// <summary>A catalog book found by title: its id and title.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class CatalogBookRow
    {
        public int Id { get; set; }
        public string Title { get; set; } = "";
    }

    /// <summary>One folder of the nested catalog tree (GetCatalogTree), in the Otzaria plugin API's
    /// getTree shape: Path is the '/'-joined titles from the top ("" for the whole library).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class CatalogTreeNode
    {
        public string Title { get; set; } = "";
        public string Path { get; set; } = "";
        public List<CatalogTreeNode> Categories { get; set; } = new();
        public List<CatalogTreeBook> Books { get; set; } = new();
    }

    /// <summary>A book in a CatalogTreeNode: BookId is the title (the Otzaria API's book key),
    /// Type is always "text", Author the ', '-joined authors or null when it has none.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class CatalogTreeBook
    {
        public int Id { get; set; }
        public string BookId { get; set; } = "";
        public string Title { get; set; } = "";
        public string Type { get; set; } = "text";
        public string? Author { get; set; }
    }

    /// <summary>A subcategory in a folder's list: just what the list shows.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class CategoryFolderRow
    {
        public int Id { get; set; }
        public string Title { get; set; } = "";
        /// <summary>Books in the folder's whole subtree.</summary>
        public int BookCount { get; set; }
    }

    /// <summary>One catalog folder, thin: its subfolders and the ids of the books filed in it
    /// (titles and authors come per rendered row from GetBookSummaries).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class CategoryContents
    {
        public List<CategoryFolderRow> Folders { get; set; } = new();
        public List<int> BookIds { get; set; } = new();
    }

    /// <summary>How far a path of catalog titles walks the catalog. MatchedDepth = titles consumed
    /// (folders, plus the book when BookId is set). BookId set: the walk ended on a book; else
    /// CategoryId is the deepest folder reached (null = the top level).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class CatalogPathMatch
    {
        public int? CategoryId { get; set; }
        public int? BookId { get; set; }
        public int MatchedDepth { get; set; }
    }

    /// <summary>One step of a category's chain, root first.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class CategoryChainStep
    {
        public int Id { get; set; }
        public string Title { get; set; } = "";
    }

    /// <summary>A book's category ids, root first (thin). A book with no category row has the
    /// orphan folder's id alone.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BookCategoryChain
    {
        public int BookId { get; set; }
        public List<int> CategoryIds { get; set; } = new();
    }

    /// <summary>One rule of a book selection: a category (CategoryId; -1 = the whole library) or a
    /// book (BookId) set checked or unchecked. The deepest rule over a book wins; none = checked.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BookSelectionRule
    {
        public int? CategoryId { get; set; }
        public int? BookId { get; set; }
        public bool Checked { get; set; }
    }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class LineBookRow { public int LineId { get; set; } public int BookId { get; set; } }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class LineIndexRow { public int LineIndex { get; set; } public int BookId { get; set; } }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BookIdRow { public int Id { get; set; } }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class RawLineRow { public int Id { get; set; } public int LineIndex { get; set; } public string Content { get; set; } = ""; }
}
