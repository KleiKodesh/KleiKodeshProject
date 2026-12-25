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

/// <summary><c>getLineCharSums</c>: line ranges [From, To) of one book, paired by position.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LineCharSumsArgs
{
    public int BookId { get; set; }
    public int[] From { get; set; } = Array.Empty<int>();
    public int[] To { get; set; } = Array.Empty<int>();
}

/// <summary>Each range's summed character count; null on a library without <c>line.charCount</c>.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LineCharSumsResult { public long[]? Sums { get; set; } }

/// <summary><c>findTocLineByTitle</c>: the book line of the TOC entry titled like a scanned edition's bookmark.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class TocLineByTitleArgs
{
    public int BookId { get; set; }
    /// <summary>The bookmarks before and after it (null at an end): the outline must run parallel to the TOC there.</summary>
    public string? PreviousTitle { get; set; }
    public string Title { get; set; } = "";
    public string? NextTitle { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class TocLineByTitleResult { public int? LineIndex { get; set; } }

/// <summary><c>getBookOpen</c>: the book and the window it opens on (see Core BookOpen).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookOpenArgs
{
    public int BookId { get; set; }
    /// <summary>First line index of the opening window.</summary>
    public int FromLineIndex { get; set; }
    public int Limit { get; set; }
    /// <summary>0 = the merged text.</summary>
    public int VersionId { get; set; }
    public bool WithDecorations { get; set; }
}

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

/// <summary>The reader's place (its line, or for a document its title path, root first) and the book to find it in.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ParallelPlaceArgs { public int ReaderBookId { get; set; } public int? ReaderLineId { get; set; } public int TargetBookId { get; set; } public List<string>? TitlePath { get; set; } }

/// <summary>Books whose parallel-place profiles to build ahead of the first follow.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ParallelPlacePrepareArgs { public List<int>? BookIds { get; set; } }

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
    /// <summary>Each line's hit index position (FtsHit.IndexPosition), in the order of LineIds: on Otzaria's
    /// shared index it finds the hit in its search's session, whose positions decide the window. Optional.</summary>
    public List<long>? Positions { get; set; }
    public int MaxWordDistance { get; set; } = 10;
    public bool RequireOrdered { get; set; }
    public int ContextWords { get; set; } = 8;
    /// <summary>The indexStamp of the search Positions came from. The index is another one now: the lines are located
    /// by their ids instead, and the answer says indexChanged. Null = not compared.</summary>
    public string? IndexStamp { get; set; }
}

/// <summary>ftsHitPlace: where a hit's marks, (start, length, termId) triples, stand in its stored line.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class FtsHitPlaceArgs
{
    public long LineId { get; set; }
    public List<int>? Marks { get; set; }
}

/// <summary>ftsIndexStamp: the identity of the index a search now would read; null while none is ready.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class FtsIndexStampResult
{
    public string? Stamp { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class FtsSearchStreamArgs
{
    public string? Query { get; set; }
    public int MaxWordDistance { get; set; } = 10;
    public bool RequireOrdered { get; set; }
    public int ContextWords { get; set; } = 8;
    /// <summary>Resume after this index position (the last hit the caller holds); 0 = from the start.</summary>
    public long ResumeAfterPosition { get; set; }
    /// <summary>The indexStamp frame's value of the results the caller holds (with ResumeAfterPosition,
    /// SkipPositions or SearchedScopes). The index changed since: all three are ignored - Selection and AtBookIds
    /// are searched whole, from the start - and that frame says restarted. Null = nothing held.</summary>
    public string? IndexStamp { get; set; }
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
    /// <summary>A search that goes on, or runs again, by itself: it waits for the running one instead of ending it.</summary>
    public bool AfterOthers { get; set; }
    // Spelling variants / related forms are per word, in the query: '^' / '+'.
}

