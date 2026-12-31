using System.Collections.Generic;
using MessagePack;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>
    /// One full-text hit, ready for the frontend: the engine's match plus its book id. The
    /// row header (TOC path) is fetched by line id for the rows the page renders.
    ///
    /// A wire type — the property names are the payload keys and must not change casually.
    /// The `Ready`/`Done`/`Error` envelopes these ride in stay with each transport. Numbers
    /// only, and the marks array is sized exactly: a broad search sends hundreds of thousands
    /// of these, so there is no list slack and nothing derivable (the matched term ids are
    /// read off <see cref="SnippetMarks"/> by the page).
    /// </summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class FtsHit
    {
        public long LineId { get; set; }
        public long BookId { get; set; }
        /// <summary>The line's position in the index (result order); 0 for a line
        /// marked by itself (<see cref="FtsMarkedLines"/>). The page keys held results by it: a later search skips them
        /// (skipPositions) and new hits merge in by it.</summary>
        public long IndexPosition { get; set; }

        public int Score { get; set; }

        /// <summary>Word distance of the window tightest in words (0 = query words adjacent). The
        /// frontend's relevancy sort key.</summary>
        public int WordDistance { get; set; }

        /// <summary>The term id of each matched word in that window, document order, no context word (so never
        /// the context setting): what the relevance sort reads of exactness and typed order. The same rule
        /// on an index with positions and without. The page turns it into two bits when the hit arrives.</summary>
        public int[] SortTerms { get; set; } = System.Array.Empty<int>();

        /// <summary>
        /// The snippet DESCRIPTOR — not its HTML — located once, by the search's own check,
        /// over the MATCHED LINE's text alone. The page fetches the line's text
        /// (<see cref="FtsSnippetText"/>) only for rows it renders and rebuilds the HTML: the
        /// window [<see cref="SnippetStart"/>, <see cref="SnippetEnd"/>) with tags and {X}
        /// markers stripped, each <see cref="SnippetMarks"/> range wrapped in &lt;mark&gt;, and
        /// "…" on each cut side. A <see cref="SnippetFlagShort"/> window additionally gets plain
        /// context from the neighbour lines around it — presentation only, never part of the
        /// descriptor. Keep in step with the page's fullTextSearchSnippets.ts.
        /// <see cref="SnippetEnd"/> 0: no descriptor yet - on an index with positions (Otzaria's) the engine decides the
        /// hit without its text, and its line is marked when its row is shown (ftsMarkLines, with the search's matcher);
        /// its <see cref="WordDistance"/> and <see cref="SortTerms"/> are final.
        /// </summary>
        /// <remarks>Raw char offsets of the rendered window in the matched line's text.</remarks>
        public int SnippetStart { get; set; }
        public int SnippetEnd { get; set; }

        /// <summary>Highlights as flat (start, length, termId) triples — raw char offsets into
        /// the matched line's text, in document order, plus the id (into the search's
        /// <see cref="FtsTermTable"/>) of the concrete index term that mark matched. The
        /// distinct term ids of a hit (the 1-3 fuzzy/wildcard expansions that actually occur
        /// in this line — what the book view highlights) are every third int here; they are
        /// not sent separately.</summary>
        public int[] SnippetMarks { get; set; } = System.Array.Empty<int>();

        /// <summary>Bit flags: <see cref="SnippetFlagLeadingEllipsis"/> ("…" before the
        /// window — it starts mid-text), <see cref="SnippetFlagTrailingEllipsis"/> ("…" after
        /// it — it ends early), <see cref="SnippetFlagShort"/> (the window holds fewer words
        /// than the requested context: the line itself is too short to fill it, so the page
        /// fetches its neighbour lines with it). An int, not bools: every hit field is a number
        /// so the page's IndexedDB cache and the wire carry numbers only.</summary>
        public int SnippetFlags { get; set; }

        public const int SnippetFlagLeadingEllipsis = 1;
        public const int SnippetFlagTrailingEllipsis = 2;
        public const int SnippetFlagShort = 4;

        // Hit -> source (issue #13): a hit in a virtual notes book (LineId >= 2^52, see
        // SeforimDb.SeforimDbNoteIds) opens its SOURCE line with the note shown. Derived from
        // the ids, so not on the wire (the page decodes the same way).

        /// <summary>The hit is a footnote (a line of a virtual notes book).</summary>
        [IgnoreMember] public bool IsNote => SeforimDb.SeforimDbNoteIds.IsVirtual(LineId);
        /// <summary>The line to open: the note's source line, else <see cref="LineId"/>.</summary>
        [IgnoreMember] public long SourceLineId => SeforimDb.SeforimDbNoteIds.SourceLineOf(LineId);
        /// <summary>The note's index in its source line; -1 for a plain line.</summary>
        [IgnoreMember] public int NoteIndex => SeforimDb.SeforimDbNoteIds.TryDecodeLine(LineId, out _, out int n) ? n : -1;
        /// <summary>The book to open: the notes book's source book, else <see cref="BookId"/>.</summary>
        [IgnoreMember] public long SourceBookId => SeforimDb.SeforimDbNoteIds.SourceBookOf(BookId);
    }

    /// <summary>
    /// A snippet's TEXT: the matched line's own text and, for a short window only, the plain
    /// context around it — the same book's non-empty lines up to
    /// <see cref="SeforimDbFtsCorpus.SnippetNeighbourLineRadius"/> before and after, each side
    /// joined by single spaces in document order. Empty sides for a line that is not short.
    /// </summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class FtsSnippetText
    {
        public long LineId { get; set; }
        public string Text { get; set; } = "";
        public string Before { get; set; } = "";
        public string After { get; set; } = "";
        /// <summary>The line's row could not be decoded: <see cref="Text"/> is empty (issue #13).</summary>
        public bool Unreadable { get; set; }
        /// <summary>The row header's TOC path (a note's: its source line's); "" when the line has
        /// none; null when it was not read (<see cref="FtsResultRows"/> reads it).</summary>
        public string? TocPath { get; set; }
        /// <summary>The summary of the row's book (a note's: its source book), on the first row of
        /// each book of the answer only; null on the others and when not read.</summary>
        public KitveiHakodesh.Core.SeforimDb.BookSummaryRow? Book { get; set; }
        /// <summary>Only the header was asked (ftsResultRows HeaderOnly): <see cref="Text"/> is not
        /// the line's, the page keeps the text it holds.</summary>
        public bool HeaderOnly { get; set; }
    }

    /// <summary>
    /// One search's matched-term strings, numbered in first-seen order. Hits carry ids into
    /// it (the term id of each <see cref="FtsHit.SnippetMarks"/> triple); a transport sends the strings once — streamed as
    /// they appear (<see cref="TakeNewTerms"/>) or whole at the end (<see cref="All"/>).
    /// Thread-safe: hits are built across cores. Reads are lock-free — a search has a
    /// handful of distinct terms but millions of marks, so after the first few hits every
    /// <see cref="IdOf"/> is a lookup of a term already there.
    /// </summary>
    /// <summary>A scope a search already ran in (its results are held): selection rules and
    /// '@' books, as the search took them.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class FtsSearchedScope
    {
        public List<KitveiHakodesh.Core.SeforimDb.BookSelectionRule>? Selection { get; set; }
        public List<int>? AtBookIds { get; set; }
    }

    /// <summary>ftsMarkLines: the given lines' snippets (those whose text matches) with the term table their marks
    /// index into, and the texts to show them by.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class FtsMarkedLines
    {
        public List<FtsHit> Hits { get; set; } = new();
        public List<string> Terms { get; set; } = new();
        public List<FtsSnippetText> SnippetTexts { get; set; } = new();
        /// <summary>The matcher's bytes are damaged or another engine version's: nothing is marked, the caller searches
        /// again and keeps the new search's.</summary>
        public bool Refused { get; set; }
    }

    public sealed class FtsTermTable
    {
        private readonly System.Collections.Concurrent.ConcurrentDictionary<string, int> _ids =
            new System.Collections.Concurrent.ConcurrentDictionary<string, int>();
        private readonly List<string> _terms = new List<string>();
        private int _sent;

        public int IdOf(string term)
        {
            if (_ids.TryGetValue(term, out int id)) return id;   // lock-free: the common case
            lock (_terms)
            {
                if (_ids.TryGetValue(term, out id)) return id;    // added by another core meanwhile
                id = _terms.Count;
                _terms.Add(term);
                _ids[term] = id;
                return id;
            }
        }

        /// <summary>The terms added since the previous call, in id order — ids continue
        /// from where the previous call ended, so a receiver just appends them.</summary>
        public List<string> TakeNewTerms()
        {
            lock (_terms)
            {
                var fresh = _terms.GetRange(_sent, _terms.Count - _sent);
                _sent = _terms.Count;
                return fresh;
            }
        }

        /// <summary>Every term so far, indexed by id.</summary>
        public List<string> All()
        {
            lock (_terms) return new List<string>(_terms);
        }
    }

    /// <summary>The values of <see cref="FtsIndexStatus.Stage"/>; the page has a text for each
    /// (fullTextSearch.indexStage.*).</summary>
    public static class FtsIndexStage
    {
        public const string Preparing = "preparing";
        public const string Moving = "moving";
        public const string Clearing = "clearing";
        public const string Indexing = "indexing";
        public const string Extras = "extras";
        public const string Updating = "updating";
        public const string Merging = "merging";
        public const string Finishing = "finishing";
        public const string WaitingForLibrary = "waitingForLibrary";
        public const string WaitingForOtherProgram = "waitingForOtherProgram";
        public const string Retrying = "retrying";
    }

    /// <summary>
    /// Where background indexing stands — what the frontend's indexing overlay renders.
    /// "Chunks" are lines; the names are historical and on the wire, so they stay.
    /// </summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class FtsIndexStatus
    {
        public bool IsReady { get; set; }
        public bool IsIndexing { get; set; }
        /// <summary>The searchable index is being changed, by this program or another one that shares it: each commit
        /// is another index for held results, so the caller compares them once this is over.</summary>
        public bool IsUpdating { get; set; }
        public double Percentage { get; set; }
        public int ProcessedChunks { get; set; }
        public int TotalChunks { get; set; }

        /// <summary>True when no seforim database exists at the resolved path — there is
        /// nothing to index, which is a different message than "still building".</summary>
        public bool DbMissing { get; set; }

        /// <summary>True when the build ended without a searchable index and nothing will retry
        /// it. TERMINAL, like <see cref="IsReady"/> and <see cref="DbMissing"/>: without it a
        /// failed build reported "not ready, not indexing" forever and every progress stream
        /// waited on it.</summary>
        public bool Failed { get; set; }

        /// <summary>True when the index folder the user chose cannot be reached (a removed
        /// drive, a disconnected share); <see cref="Failed"/> is true with it. Reconnecting the
        /// drive and searching again clears it.</summary>
        public bool IndexFolderUnreachable { get; set; }

        /// <summary>True while the index is being carried over to a folder the user just chose
        /// (minutes for a large index to another drive); search is unavailable until it is done.</summary>
        public bool IsMovingIndex { get; set; }

        /// <summary>The folder the index lives in, for the message that names it.</summary>
        public string IndexFolder { get; set; } = "";

        /// <summary>True while the build is in its final force-merge phase. That phase has no
        /// line-level progress — <see cref="Percentage"/> necessarily sits at its last value for
        /// minutes — so a host needs to be told it is a distinct phase rather than a stalled
        /// bar.</summary>
        public bool IsMerging { get; set; }

        /// <summary>Force-merge passes committed so far, and the CURRENT ESTIMATE of the total.
        /// The estimate MOVES as the merge proceeds, so it drives a phase indicator and never
        /// an ETA.</summary>
        public int MergePassesDone { get; set; }
        public int MergePassesExpected { get; set; }

        /// <summary>What the index is doing now (<see cref="FtsIndexStage"/>); "" when nothing.</summary>
        public string Stage { get; set; } = "";

        /// <summary>Time left of the stage, from its current speed; null when it cannot be measured (yet).</summary>
        public int? EtaSeconds { get; set; }

        /// <summary><see cref="Failed"/>, because another program keeps rebuilding this folder from another library:
        /// a rebuild does not help, a folder of its own does.</summary>
        public bool SharedWithOtherLibrary { get; set; }

        /// <summary>Why the index last started building, and when; null if it never has in
        /// this process.</summary>
        public KitveiHakodesh.Core.Common.IndexBuildReason? BuildReason { get; set; }

        /// <summary>The order the index stores its books in - the order results stream in
        /// (<see cref="SeforimDbFtsBookOrder"/>): "catalogOrder", "bookName", "authorName" or
        /// "chronological".</summary>
        public string BookOrder { get; set; } = SeforimDbFtsBookOrder.Catalog;
    }

    /// <summary>
    /// Substring search candidates inside given line ranges (SeforimDbLineSubstringSearch: the book
    /// view's in-book search, the commentary panel's search). <c>Answered</c> false: the
    /// index cannot answer exactly right now, and the caller reads the lines itself.
    /// Otherwise the three parallel arrays name every line that MAY contain the query —
    /// the caller confirms the exact substring on the text.
    /// </summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class FtsLinesSearchResult
    {
        public bool Answered { get; set; }
        public int[] BookIds { get; set; } = System.Array.Empty<int>();
        public int[] LineIndexes { get; set; } = System.Array.Empty<int>();
        /// <summary>The same lines' ids — to fetch their text by.</summary>
        public long[] LineIds { get; set; } = System.Array.Empty<long>();
    }

    /// <summary>One (book, first lineIndex, last lineIndex) range of a scoped substring search, inclusive.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class FtsLineRange
    {
        public int BookId { get; set; }
        public int FirstLineIndex { get; set; }
        public int LastLineIndex { get; set; }
    }

    /// <summary>FTS result set. <c>Ready</c> is false while the index is still building.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class FtsSearchResult
    {
        public bool Ready { get; set; }
        public string? Error { get; set; }
        public List<FtsHit> Results { get; set; } = new List<FtsHit>();
        /// <summary>The matched-term strings the hits' mark term ids index into.</summary>
        public List<string> Terms { get; set; } = new List<string>();
        /// <summary>As <see cref="FtsStreamChunk.Matcher"/>.</summary>
        public byte[]? Matcher { get; set; }
        /// <summary>Snippet texts for the FIRST hits, so the page can render their snippets
        /// without a fetch. Per result set, never per hit — hits stay numbers only. See
        /// <see cref="FtsStreamChunk.SnippetTexts"/>.</summary>
        public List<FtsSnippetText> SnippetTexts { get; set; } = new List<FtsSnippetText>();
        /// <summary>Matched rows the search could not decode (skipped as empty, issue #13): a
        /// count above 0 means the hits may be incomplete ("N rows unreadable").</summary>
        public int UnreadableRowCount { get; set; }
        /// <summary>Their line ids (virtual ids for notes).</summary>
        public List<long> UnreadableLineIds { get; set; } = new List<long>();
        /// <summary>The first decode error, naming its line.</summary>
        public string? UnreadableError { get; set; }
    }

    /// <summary>One pushed frame of a streaming search. The final frame has <c>Done</c> true
    /// (and the connection closes after it). <c>Ready</c> false = index still building —
    /// sent as the first and only frame.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class FtsStreamChunk
    {
        public bool Ready { get; set; } = true;
        public List<FtsHit> Results { get; set; } = new List<FtsHit>();
        /// <summary>Matched-term strings first seen in this frame, in id order: the receiver
        /// appends them to its table, which the hits' mark term ids index into.</summary>
        public List<string> NewTerms { get; set; } = new List<string>();
        /// <summary>Snippet texts riding on the FRAME, for the first hits of the search only
        /// (<see cref="SeforimDbFtsSearcher.SeedSnippetTextHitCount"/>): the page seeds its
        /// snippet-text cache from them before it renders, so the first screen shows snippets
        /// at once instead of placeholders. Later frames carry none. Hits themselves stay
        /// numbers only.</summary>
        public List<FtsSnippetText> SnippetTexts { get; set; } = new List<FtsSnippetText>();
        /// <summary>A follow-up to a frame that carried <see cref="SnippetTexts"/>: the same lines'
        /// <see cref="FtsSnippetText.TocPath"/> and <see cref="FtsSnippetText.Book"/> (no text); TocPath
        /// null = could not be read. Each such frame gets exactly one, sent before Done.</summary>
        public List<FtsSnippetText>? SeedReferences { get; set; }
        public bool Done { get; set; }
        public string? Error { get; set; }
        /// <summary>The identity of the index snapshot this search reads (<see cref="FtsLib.FtsSnapshot.Stamp"/>),
        /// once, on a frame before the first results. The receiver keeps it with the results: the hits'
        /// <see cref="FtsHit.IndexPosition"/> and the result set itself hold for this stamp only.</summary>
        public string? IndexStamp { get; set; }
        /// <summary>On the <see cref="IndexStamp"/> frame: the search's matcher (<see cref="FtsLib.FtsSnapshot.Matcher"/>),
        /// kept with the results: every row shown later is marked with it (ftsMarkLines). Null: nothing can match.</summary>
        public byte[]? Matcher { get; set; }
        /// <summary>On the <see cref="IndexStamp"/> frame: the index changed since the results the caller holds
        /// (ftsSearchStream's indexStamp), so the search runs from the start: the receiver drops them.</summary>
        public bool Restarted { get; set; }
        /// <summary>The last frame of a search that a change of the index stopped before it was done: what was sent
        /// is only a part. The receiver runs the search again once the index is ready.</summary>
        public bool Stopped { get; set; }
        /// <summary>The last frame of a search that a newer one ended before it was done: what was sent is only a part.
        /// The receiver, if it still shows this search, goes on with it after the newer one (afterOthers).</summary>
        public bool Superseded { get; set; }
        /// <summary>What the engine is doing right now (stable ASCII key: validate, rewrite,
        /// parse, expand, lookup, fetch, snippets, enrich). Until the first results frame, a
        /// stage change is a frame of its own carrying no results; after it, the latest stage
        /// rides on the next results frame.</summary>
        public string? Stage { get; set; }
        /// <summary>Matched rows first found undecodable in this frame (skipped as empty, issue
        /// #13); the receiver sums them. The Done frame carries the total in
        /// <see cref="UnreadableRowCount"/> with the first error.</summary>
        public List<long> UnreadableLineIds { get; set; } = new List<long>();
        public int UnreadableRowCount { get; set; }
        public string? UnreadableError { get; set; }
        /// <summary>A FOLLOW-UP frame (no hits): flat (bookId, flags) pairs for every book first seen in
        /// one hits frame (flags 0 or <see cref="BookFlagNonBase"/>). Read off the search thread after
        /// that hits frame, so it may arrive after later hits frames - never before its own, and always
        /// before Done. The receiver applies them to every hit of the book it holds (a note hit takes
        /// its source book's flags).</summary>
        public List<int> BookFlags { get; set; } = new List<int>();
        /// <summary>Rides on the same follow-up frame as <see cref="BookFlags"/>: each of its new books'
        /// category chain (root first, as getBookCategoryChains answers it), in the same order. An EMPTY
        /// CategoryIds = could not be read: the receiver fetches that book's chain itself. Null on
        /// frames without book flags.</summary>
        public List<KitveiHakodesh.Core.SeforimDb.BookCategoryChain>? BookChains { get; set; }

        /// <summary>The library does not mark the book a base book (book.isBaseBook): the
        /// relevance sort ranks its hits down.</summary>
        public const int BookFlagNonBase = 1;

        /// <summary>A pair's flags could not be read: the page treats the search as incomplete
        /// (its results are not kept for a later visit).</summary>
        public const int BookFlagUnknown = -1;
    }
}
