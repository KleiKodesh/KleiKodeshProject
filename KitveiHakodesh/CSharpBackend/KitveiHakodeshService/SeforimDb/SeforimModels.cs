// The row types below are KitveiHakodesh.Core's — aliased, not redeclared. Core's models ARE
// the wire types: they carry the same [MessagePackObject(keyAsPropertyName: true)] contract and
// the same property names, so what reaches the frontend is unchanged, and there is no mirror set
// to keep in step with a SELECT list. What remains in this file is the *Args / *Result ENVELOPES,
// which shape RPC calls rather than data, and so belong to the transport.

namespace KitveiHakodeshService.SeforimDb;

// Result-row DTOs for the seforim DB, matching the Vue row shapes exactly
// (camelCase on the wire), serialized by the source-generated MessagePack resolver.
//
// The frontend counterpart is vue-frontend/src/webview-host/queries.types.ts — the row
// types live beside the SQL that produces them, so both sides of the wire point at the
// same place. Keep the two files in step when a SELECT list changes.


// ── Book + lines ──────────────────────────────────────────────────────────────

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookByIdArgs { public int Id { get; set; } }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookByIdResult { public BookInfo? Book { get; set; } }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LinesPagedArgs
{
    public int BookId { get; set; }
    public int Limit { get; set; }
    public int Offset { get; set; }
    /// <summary>Read the page through this version's overlay. 0 = the merged text.</summary>
    public int VersionId { get; set; }
    /// <summary><c>getBookLineWindow</c>: also the library's anchors and inline notes.</summary>
    public bool WithDecorations { get; set; }
}

// ── Book metadata (info popover) ──────────────────────────────────────────────

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookMetadataArgs { public int BookId { get; set; } }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookMetadataResult { public BookMetadataRow? Metadata { get; set; } }

// ── Versions ────────────────────────────────────────────────────────────────

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookVersionsArgs { public int BookId { get; set; } }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookVersionsResult { public List<BookVersionRow> Rows { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LinesByIndexesArgs { public int BookId { get; set; } public List<int>? LineIndexes { get; set; } public int VersionId { get; set; } }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LinesResult { public List<LineRow> Rows { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LineCharCountsArgs { public int BookId { get; set; } }

/// <summary>The in-book / commentary substring search: the query as typed, the ranges to
/// search as flat triples (bookId, firstLineIndex, lastLineIndex — flat so a panel's
/// thousands of ranges stay small on the wire), and the version to read through (0 = the
/// merged text).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LinesSubstringSearchArgs
{
    public string? Query { get; set; }
    public int[]? RangeTriples { get; set; }
    public int VersionId { get; set; }
    /// <summary>The page's id for this search (optional): <c>linesSubstringSearchCancel</c> with it stops the
    /// search at the service when the page no longer wants the answer (a newer query).</summary>
    public string? SearchId { get; set; }
}

/// <summary>Stops a running <c>linesSubstringSearch</c> by its <see cref="LinesSubstringSearchArgs.SearchId"/>.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LinesSubstringSearchCancelArgs
{
    public string? SearchId { get; set; }
}

/// <summary>Parallel arrays: the lines holding the query, by book in first-seen order then
/// reading order, and how many times each holds it. Exactly what the find-in-text results
/// need (the line positions and their counts); line ids are not sent - nothing reads them.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LinesSubstringSearchResult
{
    public int[] BookIds { get; set; } = Array.Empty<int>();
    public int[] LineIndexes { get; set; } = Array.Empty<int>();
    public int[] Counts { get; set; } = Array.Empty<int>();
    /// <summary>True when the page cancelled the search (linesSubstringSearchCancel): the arrays are empty.</summary>
    public bool Cancelled { get; set; }
}

/// <summary>The in-book / commentary search in the library search's query language: the ranges as flat triples
/// (bookId, firstLineIndex, lastLineIndex), one version (0 = the merged text), the language's word distance
/// (null = no limit) and word order.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LinesLanguageSearchArgs
{
    public string? Query { get; set; }
    public int[]? RangeTriples { get; set; }
    public int VersionId { get; set; }
    public int? MaxWordDistance { get; set; }
    public bool RequireOrdered { get; set; }
}

/// <summary>The matching lines (reading order), the matched-word count of each, and the words that matched
/// (the page marks those). Language false: the query needed no language (one plain word) and nothing was
/// searched - the caller uses the substring search.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LinesLanguageSearchResult
{
    public bool Language { get; set; }
    public int[] BookIds { get; set; } = Array.Empty<int>();
    public int[] LineIndexes { get; set; } = Array.Empty<int>();
    public int[] Counts { get; set; } = Array.Empty<int>();
    public string[] Words { get; set; } = Array.Empty<string>();
}


[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LineIdsByRangeArgs { public int BookId { get; set; } public int FromIndex { get; set; } public int ToIndex { get; set; } }

/// <summary>Ids of the lines in [FromIndex, ToIndex) placed by lineIndex, 0 where a lineIndex has no row.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LineIdsByRangeResult { public int[] Ids { get; set; } = Array.Empty<int>(); }

/// <summary>Counts by lineIndex as little-endian uint16 (a MessagePack bin: 2 bytes a line, not
/// an int array - 7414's 151 KB of ints); a count over 65535 is clamped (the bar's estimate
/// only). Null when the library has no <c>line.charCount</c> column.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LineCharCountsResult
{
    public byte[]? Packed { get; set; }

    public static LineCharCountsResult Pack(int[]? counts)
    {
        if (counts == null) return new LineCharCountsResult();
        var bytes = new byte[counts.Length * 2];
        for (int i = 0; i < counts.Length; i++)
        {
            int c = Math.Clamp(counts[i], 0, ushort.MaxValue);
            bytes[2 * i] = (byte)c;
            bytes[2 * i + 1] = (byte)(c >> 8);
        }
        return new LineCharCountsResult { Packed = bytes };
    }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LineDecorationsArgs { public List<int> AnchorLineIds { get; set; } = new(); public List<int> NoteLineIds { get; set; } = new(); }

// ── TOC ─────────────────────────────────────────────────────────────────────

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class TocByBookArgs { public int BookId { get; set; } }

/// <summary>
/// A TOC as columns, not one keyed record per entry: entry i is the i-th value of every
/// array. Field names go over the wire once instead of once per entry, and each distinct
/// text once (`Texts`, indexed by `TextIndex`) - TOC texts repeat heavily ("seif a"...).
/// Absent values: ParentIds/LineIds/AltStructureIds 0 (database ids start at 1),
/// LineIndexes -1. Decoded back to TocEntry rows by the frontend's seforimApi.
/// </summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class TocEntriesResult
{
    public long[] Ids { get; set; } = [];
    public long[] ParentIds { get; set; } = [];
    public int[] Levels { get; set; } = [];
    public long[] LineIds { get; set; } = [];
    public int[] LineIndexes { get; set; } = [];
    public byte[] HasChildren { get; set; } = [];
    public string[] Texts { get; set; } = [];
    public int[] TextIndex { get; set; } = [];
    /// <summary>Null when no entry came from an alt structure (the usual case).</summary>
    public int[]? AltStructureIds { get; set; }

    public static TocEntriesResult From(List<TocEntryRow> rows)
    {
        int n = rows.Count;
        var result = new TocEntriesResult
        {
            Ids = new long[n], ParentIds = new long[n], Levels = new int[n], LineIds = new long[n],
            LineIndexes = new int[n], HasChildren = new byte[n], TextIndex = new int[n],
        };
        var textIndexOf = new Dictionary<string, int>(StringComparer.Ordinal);
        var texts = new List<string>();
        for (int i = 0; i < n; i++)
        {
            var r = rows[i];
            result.Ids[i] = r.Id;
            result.ParentIds[i] = r.ParentId ?? 0;
            result.Levels[i] = r.Level;
            result.LineIds[i] = r.LineId ?? 0;
            result.LineIndexes[i] = r.LineIndex ?? -1;
            result.HasChildren[i] = r.HasChildren != 0 ? (byte)1 : (byte)0;
            if (!textIndexOf.TryGetValue(r.Text, out var t))
            {
                t = texts.Count;
                textIndexOf[r.Text] = t;
                texts.Add(r.Text);
            }
            result.TextIndex[i] = t;
            if (r.AltStructureId is int structureId)
            {
                result.AltStructureIds ??= new int[n];
                result.AltStructureIds[i] = structureId;
            }
        }
        result.Texts = texts.ToArray();
        return result;
    }
}


/// <summary><c>getAltTocForBook</c>: Structures[i]'s entries are Entries[i] (columnar, as getAllAltTocEntries).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class AltTocForBookResult
{
    public List<AltTocStructureRow> Structures { get; set; } = new();
    public List<TocEntriesResult> Entries { get; set; } = new();

    public static AltTocForBookResult From(List<AltTocStructureWithEntries> rows)
    {
        var result = new AltTocForBookResult();
        foreach (var r in rows)
        {
            result.Structures.Add(r.Structure);
            result.Entries.Add(TocEntriesResult.From(r.Entries));
        }
        return result;
    }
}





// ── Commentary / links ────────────────────────────────────────────────────────

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LineIdsArgs
{
    /// <summary>long: a line of an additional library has an id above 2^40.</summary>
    public List<long> LineIds { get; set; } = new();

    /// <summary>The ids of the primary library as int. The calls below read the primary library only, so a
    /// library line (id above 2^40) finds nothing there instead of overflowing an int.</summary>
    public List<int> Primary() =>
        (LineIds ?? new()).FindAll(id => id < (1L << 40)).ConvertAll(id => (int)id);
}
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookIdArgs { public int BookId { get; set; } }


[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LineContentsResult { public List<LineContentRow> Rows { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ConnectionTypesResult { public List<ConnectionTypeRow> Rows { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class DefaultCommentatorsResult { public List<DefaultCommentatorRow> Rows { get; set; } = new(); }

// ── Related books (book view toolbar) ───────────────────────────────────────────

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class RelatedBooksArgs { public int BookId { get; set; } }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class RelatedTargetArgs
{
    public int FromBookId { get; set; }
    public int TopLineIndex { get; set; }
    /// <summary>The clicked row as getRelatedBooks returned it.</summary>
    public RelatedBook Target { get; set; } = new();
}

/// <summary>Wrapped, not a bare int?: the line the target opens at, null = its start.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class RelatedTargetResult { public int? LineIndex { get; set; } }

// ── Commentary navigation ──────────────────────────────────────────────────────

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class SectionNavArgs
{
    public int MainBookId { get; set; }
    public int CommentaryBookId { get; set; }
    public int LineIndex { get; set; }
    public string? Direction { get; set; } // "next" | "prev"
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class SectionNavResult { public List<SectionNavRow> Rows { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class TocSectionArgs
{
    public int MainBookId { get; set; }
    public int CommentaryBookId { get; set; }
    public List<int> RangePairs { get; set; } = new();
    public string? Direction { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class TocSectionResult { public List<TocSectionRow> Rows { get; set; } = new(); }


// ── TOC paths & line→book/index helpers ────────────────────────────────────────


[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookIdsArgs { public List<int> BookIds { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class OrderBooksArgs { public List<int> BookIds { get; set; } = new(); public string Order { get; set; } = ""; }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class NonBaseBookIdsArgs { public List<int> BookIds { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class OrderBooksResult { public List<int> BookIds { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class FtsSetBookOrderArgs { public string BookOrder { get; set; } = ""; }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class FtsSetBookOrderResult { public string BookOrder { get; set; } = ""; }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class CategoryIdArgs { public int? CategoryId { get; set; } }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class CategoryChainResult { public List<CategoryChainStep> Rows { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class CategoryIdsArgs { public List<int> CategoryIds { get; set; } = new(); }

/// <summary><c>getCategoryChains</c>: Chains[i] is CategoryIds[i]'s chain, root first.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class CategoryChainsResult { public List<List<CategoryChainStep>> Chains { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class CatalogPathArgs { public List<string> Titles { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookCategoryChainsResult { public List<BookCategoryChain> Rows { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class IsSelectionWithinArgs
{
    public List<BookSelectionRule> Rules { get; set; } = new();
    /// <summary>The '@' books on top of Rules; null = no '@' filter.</summary>
    public List<int>? AtBookIds { get; set; }
    /// <summary>The scopes already searched; the selection must lie inside their union.</summary>
    public List<global::KitveiHakodesh.Core.SeforimDbFullTextSearch.FtsSearchedScope> Outers { get; set; } = new();
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class IsSelectionWithinResult { public bool Within { get; set; } }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class FilterBooksBySelectionArgs { public List<int> BookIds { get; set; } = new(); public List<BookSelectionRule> Rules { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookSummariesResult { public List<BookSummaryRow> Rows { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class FindCatalogBooksArgs { public string Query { get; set; } = ""; public int Limit { get; set; } public bool Prefix { get; set; } }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class CatalogBooksResult { public List<CatalogBookRow> Rows { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ResolveCatalogBookArgs { public int? BookId { get; set; } public string? Title { get; set; } }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class CatalogBookResult { public BookSummaryRow? Book { get; set; } }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class CatalogTreeArgs { public string? Path { get; set; } public bool IncludeBooks { get; set; } = true; }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class CatalogTreeResult { public CatalogTreeNode? Tree { get; set; } }

/// <summary>The lines whose commentary panel is wanted: their ids, or - when LineIds is empty -
/// the lines of BookId with lineIndex in [FromIndex, ToIndex). BookId is the book the lines
/// belong to (0 = unknown). The result is Core's CommentaryList as-is.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class CommentaryListArgs
{
    /// <summary>long: a line of an extra library has an id above 2^40 (its links come from its
    /// external_link table, GetCommentaryListAcrossLibraries).</summary>
    public List<long> LineIds { get; set; } = new();

    public int BookId { get; set; }
    public int FromIndex { get; set; }
    public int ToIndex { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LineIdArgs { public int LineId { get; set; } }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LinePositionsResult { public List<LinePositionRow> Rows { get; set; } = new(); }

// ── Dictionary sources in the seforim DB ───────────────────────────────────────



[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LineByIndexArgs { public int BookId { get; set; } public int LineIndex { get; set; } }


// ── Error-report provenance ───────────────────────────────────────────────────
// What a "report a mistake" stamps itself with: which corpus and which library build
// the reported text came from, and the line's canonical reference.

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookSourceNameResult { public List<BookSourceNameRow> Rows { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class SchemaMetaValueResult { public List<SchemaMetaValueRow> Rows { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LineRefResult { public List<LineRefRow> Rows { get; set; } = new(); }

// ── Full-text search (FtsLib) ──────────────────────────────────────────────────



// ── Streaming FTS (ftsSearchStream) — the service PUSHES result frames continuously
//    over one pipe connection until the search finishes. No polling anywhere. ──

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class FtsSnippetTextsArgs
{
    /// <summary>Lines whose own text is wanted.</summary>
    public List<long>? LineIds { get; set; }
    /// <summary>Lines flagged short: their text plus neighbour context.</summary>
    public List<long>? ShortLineIds { get; set; }
}

/// <summary>ftsEvaluateLines: held results' lines rebuilt under the given settings, no search.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class FtsEvaluateLinesArgs
{
    public string? Query { get; set; }
    public List<long>? LineIds { get; set; }
    public int MaxWordDistance { get; set; } = 10;
    public bool RequireOrdered { get; set; }
    public int ContextWords { get; set; } = 8;
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class FtsSearchStreamArgs
{
    public string? Query { get; set; }
    public int MaxWordDistance { get; set; } = 10;
    public bool RequireOrdered { get; set; }
    public int ContextWords { get; set; } = 8;
    /// <summary>Resume after this line (the last hit the caller holds); 0 = from the start.</summary>
    public long ResumeAfterLineId { get; set; }
    /// <summary>The search filter's book selection rules: only the books they select are searched
    /// (inside the index). Null / empty = the whole library.</summary>
    public List<global::KitveiHakodesh.Core.SeforimDb.BookSelectionRule>? Selection { get; set; }
    /// <summary>The search bar's '@' filter: only these books, on top of Selection. Null = no
    /// '@' filter; empty = no book.</summary>
    public List<int>? AtBookIds { get; set; }
    /// <summary>Scopes already searched with these settings whose results the caller keeps (a
    /// widened filter): left out, so only the added books are searched.</summary>
    public List<global::KitveiHakodesh.Core.SeforimDbFullTextSearch.FtsSearchedScope>? SearchedScopes { get; set; }
    /// <summary>Index positions the caller already holds (bitmap: bit p of byte p / 8): skipped
    /// before any check - a search with loosened settings checks only what did not pass before.</summary>
    public byte[]? SkipPositions { get; set; }
    // Spelling variants / related forms are per word, in the query: '^' / '+'.
}


// ── TOC by window (the book view) ────────────────────────────────────────────

/// <summary>Every book-TOC op: the book, and the pane title of each alt structure by id (the
/// client's translated names; absent = the Hebrew title).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public class BookTocArgs
{
    public int BookId { get; set; }
    /// <summary>Parallel to <see cref="StructureTitles"/> (a map with number keys does not
    /// survive the page's encoder as one).</summary>
    public int[]? StructureIds { get; set; }
    public string[]? StructureTitles { get; set; }

    /// <summary>The two arrays as a map (null when absent).</summary>
    public Dictionary<int, string>? TitleMap()
    {
        if (StructureIds is not { } ids || StructureTitles is not { } titles) return null;
        var map = new Dictionary<int, string>(ids.Length);
        for (int i = 0; i < ids.Length && i < titles.Length; i++) map[ids[i]] = titles[i];
        return map;
    }
}

/// <summary><c>tocOutline</c>: the panes' sizes and the alt structures, preferred first.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocOutlineResult
{
    public int MainCount { get; set; }
    public int AltCount { get; set; }
    public int AltLevelOffset { get; set; }
    public List<AltTocStructureRow> Structures { get; set; } = new();
}

/// <summary><c>tocRows</c> / <c>tocReveal</c>: pane 0 = main, 1 = alt; the open node ids.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocRowsArgs : BookTocArgs
{
    public int Pane { get; set; }
    public long[] Expanded { get; set; } = [];
    public int From { get; set; }
    public int To { get; set; }
    /// <summary><c>tocReveal</c> only: the node to show.</summary>
    public long RevealId { get; set; }
    /// <summary><c>tocRows</c>: the expand state before this change; the result then carries
    /// the changed runs of rows (Spans), so the scroller keeps the reader's row still.</summary>
    public long[]? PreviousExpanded { get; set; }
    /// <summary><c>tocHeaderPath</c>: the row whose ancestors the sticky header shows.</summary>
    public int RowIndex { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocRowSpan
{
    public int At { get; set; }
    public int Removed { get; set; }
    public int Inserted { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocIndexedNode
{
    public BookTocNode Node { get; set; } = new();
    public int Index { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocHeaderPathResult
{
    public List<BookTocIndexedNode> Path { get; set; } = new();
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocVisibleRow
{
    public BookTocNode Node { get; set; } = new();
    public bool Expanded { get; set; }
}

/// <summary><c>tocRows</c>: all visible rows and the window's rows. <c>tocReveal</c>: also the
/// row index of the revealed node (-1: none) and the expand state with its ancestors open.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocRowsResult
{
    public int Total { get; set; }
    public List<BookTocVisibleRow> Rows { get; set; } = new();
    public int RevealIndex { get; set; } = -1;
    public long[]? Expanded { get; set; }
    public List<BookTocRowSpan>? Spans { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocSearchArgs : BookTocArgs
{
    public string Query { get; set; } = "";
    public int Limit { get; set; } = 100;
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocSearchHit
{
    public int Pane { get; set; }
    public BookTocNode Node { get; set; } = new();
    public string Path { get; set; } = "";
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocSearchResult
{
    /// <summary>False while the catalog index has no reader yet (first build): show "indexing".</summary>
    public bool Ready { get; set; }
    /// <summary>A newer search took over: discard this answer.</summary>
    public bool Superseded { get; set; }
    public List<BookTocSearchHit> Hits { get; set; } = new();
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocAtLineArgs : BookTocArgs
{
    public int LineIndex { get; set; }
}

/// <summary><c>tocAtLine</c>: the main TOC's entry for the line and its path; the preferred alt
/// structure's entry; every alt structure's path covering the line.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocAtLineResult
{
    public BookTocNode? Main { get; set; }
    public List<BookTocNode> MainChain { get; set; } = new();
    public BookTocNode? Alt { get; set; }
    public List<string> AltPaths { get; set; } = new();
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocLineRangeArgs : BookTocArgs
{
    public int FromLine { get; set; }
    public int ToLine { get; set; }
}

/// <summary><c>tocInLineRange</c>: per alt structure (preferred first), its rows in the line range.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocLineRangeResult
{
    public List<BookTocNode> Main { get; set; } = new();
    public List<List<BookTocNode>> Alt { get; set; } = new();
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocChildrenArgs : BookTocArgs
{
    public int Pane { get; set; }
    public long? ParentId { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocChildrenResult
{
    public List<BookTocNode> Rows { get; set; } = new();
}

// ── TOC lookups (the book view's whole-TOC questions, asked of the service) ──

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocLookupArgs : BookTocArgs
{
    public int Pane { get; set; }
    public long? Id { get; set; }
    public long? LineId { get; set; }
    public int LineIndex { get; set; }
    public long? AnchorLineId { get; set; }
    public int? FollowedLevel { get; set; }
    /// <summary>"next" or "previous".</summary>
    public string Direction { get; set; } = "next";
    public int FromLine { get; set; }
    public int ToLine { get; set; }
    public string[]? Labels { get; set; }
    public string[]? OutlineTexts { get; set; }
}

/// <summary>One entry, or none (tocEntryById, tocEntryByLineId, tocAdjacent).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocEntryResult
{
    public BookTocNode? Entry { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocSectionAtResult
{
    public BookTocNode? Entry { get; set; }
    public int? Level { get; set; }
}

/// <summary>tocHeadingSection: Found false when the line is no heading; ToIndex -1 = the book's end.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocHeadingSectionResult
{
    public bool Found { get; set; }
    public int FromIndex { get; set; }
    public int ToIndex { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocCommentaryCandidate
{
    public BookTocNode Entry { get; set; } = new();
    public int SectionEnd { get; set; }
}

/// <summary>tocCommentaryCandidates: Found false when the selected line is no entry.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocCommentaryCandidatesResult
{
    public bool Found { get; set; }
    public List<BookTocCommentaryCandidate> Candidates { get; set; } = new();
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocLandmarkTier
{
    public int Level { get; set; }
    public List<int> LineIndexes { get; set; } = new();
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocLandmarksResult
{
    public List<BookTocLandmarkTier> Tiers { get; set; } = new();
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocBreadcrumbSegmentWire
{
    public string Label { get; set; } = "";
    public BookTocNode? Entry { get; set; }
    public List<BookTocNode> Siblings { get; set; } = new();
    public List<BookTocNode> Children { get; set; } = new();
    public bool IsActive { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocBreadcrumbResult
{
    public List<BookTocBreadcrumbSegmentWire> Segments { get; set; } = new();
    public List<BookTocNode> Roots { get; set; } = new();
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocLabelsResult
{
    public List<BookTocLineLabels> Lines { get; set; } = new();
}

/// <summary>tocScannedMatch: per outline row its entry (null: none); Matched false when the
/// outline is not the book's TOC.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocScannedMatchResult
{
    public bool Matched { get; set; }
    public List<BookTocNode?> Entries { get; set; } = new();
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookTocPathResult
{
    public string? Path { get; set; }
    public List<BookTocNode> Chain { get; set; } = new();
}
