using System;
using System.Collections.Generic;
using System.Text;
using System.Threading;
using FtsLib;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>
    /// The seforim database, served to the FTS engine through its corpus seam
    /// (<see cref="IFtsCorpus"/>) — Core reads the lines, the engine indexes and searches them,
    /// and the engine's own built-in reader is never used.
    ///
    /// The engine is constructed as
    /// <c>FtsSeforimIndex(indexPath, () => new SeforimDbFtsCorpus(dbPath))</c> and opens no
    /// content database of its own.
    ///
    /// ONE CONNECTION PER INSTANCE, ONE INSTANCE PER OPERATION — that is the seam's contract
    /// (see IFtsCorpus: lazy result sequences need the corpus to outlive the call, and
    /// concurrent searches must never share a connection). Construction is cheap: the corpus
    /// is read-only so pooling stays on, and "open" is a pooled-handle checkout.
    ///
    /// The reads go through a <see cref="SeforimDbQueries.ScanSession"/> (SeforimDbQueries.cs):
    /// one connection for the corpus's life, streaming rows, instead of the per-method connection
    /// the request/response queries use. This file holds no SQL and no connection.
    /// </summary>
    public sealed class SeforimDbFtsCorpus : IFtsCorpus, IFtsScopedCorpus, IFtsPlacedCorpus, ISeforimDbFtsSearchCorpus
    {
        /// <summary>SQLite's default variable limit is 999; staying under it caps the IN-lists.
        /// How many ids a fetch is asked for at a time is the CALLER's decision (the searcher's
        /// batch plan); this only splits a request that would not fit one statement.</summary>
        private const int SqliteInListChunkSize = 999;

        /// <summary>The one connection, with its readers, the schema and the content decoder:
        /// probing the schema once and loading the zstd dictionary once is the point, over
        /// millions of rows. Single-threaded, like this class.</summary>
        private readonly SeforimDbQueries.ScanSession _session;
        private readonly SeforimDbLineContentCodec _codec;

        /// <summary>The database has a <c>line_note</c> table (Otzaria schema 7): each book with
        /// footnotes gets a virtual notes book right after it (<see cref="SeforimDbNoteIds"/>,
        /// issue #13). False = every read is exactly as before.</summary>
        private readonly bool _hasNotes;

        private readonly string _databasePath;

        /// <summary>The library as Otzaria's index holds it (<see cref="OtzariaLayout"/>): each line with its
        /// footnotes laid out after it as text parts, no notes books, books in Otzaria's catalog order.</summary>
        private readonly bool _otzariaLayout;
        private KitveiHakodesh.SeforimDbReading.OtzariaIndex.OtzariaSeforimSource? _otzariaSource;
        private KitveiHakodesh.SeforimDbReading.OtzariaIndex.OtzariaSeforimSource OtzariaSource =>
            _otzariaSource ??= new KitveiHakodesh.SeforimDbReading.OtzariaIndex.OtzariaSeforimSource(_databasePath);

        /// <summary>The order the index lays its books out in (<see cref="SeforimDbFtsBookOrder"/>):
        /// catalog tree order, or a book order the user made the default.</summary>
        private readonly string _bookOrder;

        /// <param name="includeNotes">False leaves a <c>line_note</c> table unread: an extra library's
        /// lines are lifted into a band the notes id encoding cannot hold
        /// (<see cref="SeforimDbFtsCompositeCorpus"/>).</param>
        /// <param name="scanTuning">False opens the connection without the index build's bigger page cache (a
        /// long-lived reader of a few rows at a time).</param>
        /// <param name="otzariaLayout">The corpus of an index of Otzaria's format (its build feed,
        /// <c>OtzariaIndexBuilder.BookLineDocuments</c>): a line's text is the line laid out with its footnotes
        /// (<c>OtzariaNoteLayout.LaidOutText</c>), there are no notes books, and the books follow Otzaria's catalog
        /// order (<c>OtzariaSeforimSource.CatalogBookOrder</c>), the order the index's positions follow.</param>
        public SeforimDbFtsCorpus(string databasePath, string? bookOrder = null, bool includeNotes = true, bool scanTuning = true,
                                  bool otzariaLayout = false)
        {
            _databasePath = databasePath;
            _bookOrder = SeforimDbFtsBookOrder.Normalize(bookOrder);
            // Scan tuning on top of the standard corpus-read policy: an index build reads every
            // line of a multi-gigabyte file in one pass, which earns a bigger page cache.
            _session = SeforimDbQueries.OpenScanSession(databasePath, scanTuning);
            _codec = _session.Codec;
            _otzariaLayout = otzariaLayout;
            _hasNotes = includeNotes && !otzariaLayout && _session.Schema.HasLineNoteTable;
        }

        public long CountDocuments()
        {
            long lines = _session.ReadLineCount();
            if (!_hasNotes) return lines;
            return lines + _session.ReadNoteCount();
        }

        public long CountDocumentsUpTo(long upToId) => _session.ReadLineCountUpTo(upToId);

        public string? GetDocumentText(long id)
        {
            if (_hasNotes && SeforimDbNoteIds.IsVirtual(id))
            {
                foreach (var note in FetchNotes(new[] { id })) return DecodeNote(note.Body, id);
                return null;
            }
            return _codec.Decode(_session.ReadLineContent(id), id);
        }

        public IEnumerable<(long Id, string Text)> ReadDocuments(int limit, CancellationToken ct = default)
        {
            foreach (var (id, content) in _session.ReadLines(limit))
            {
                ct.ThrowIfCancellationRequested();
                yield return (id, _codec.Decode(content, id) ?? string.Empty);
            }
        }

        /// <summary>
        /// Every line in the order the app shows the library: books in catalog tree order
        /// (<see cref="SeforimDbBookTreeOrder"/>, the frontend's treeOrder), each book's lines
        /// in reading order — so the full-text index stores, and returns, lines in that order.
        /// Lines of a book the catalog does not list (none in the shipped databases) follow at
        /// the end, by book id, so every line is indexed exactly once. <paramref name="skip"/>
        /// counts lines in this order: whole books are skipped by their line counts.
        /// </summary>
        public IEnumerable<(long Id, string Text)> ReadDocumentsInResultOrder(long skip, CancellationToken ct = default)
        {
            EnsureNoteIdsRepresentable();
            var (bookOrder, lineCounts) = BooksInResultOrderOnce();

            foreach (long bookId in bookOrder)
            {
                long lines = lineCounts[bookId];
                if (skip >= lines) { skip -= lines; continue; }
                long bookSkip = skip;
                skip = 0;
                foreach (var row in ReadBlockDocuments(bookId, bookSkip, ct)) yield return row;
            }
        }

        /// <summary>Rows <paramref name="firstRow"/> .. <paramref name="firstRow"/> + <paramref name="count"/> of one
        /// book (<paramref name="count"/> -1: to its end) in <c>lineIndex, id</c> order with their notes, as
        /// stored; only those rows are read (the C# semantic resolver's
        /// chunk-key library). A notes book has none.</summary>
        public List<KitveiHakodesh.Semantic.ChunkKeys.ChunkKeyRow> ChunkKeyRowsOfBook(long bookId, long firstRow, long count)
        {
            var rows = new List<KitveiHakodesh.Semantic.ChunkKeys.ChunkKeyRow>();
            if (SeforimDbNoteIds.TryDecodeBook(bookId, out _) || count == 0) return rows;
            var lines = _session.ReadSemanticBookLinesWindow(bookId, firstRow, count);
            var notesOf = new Dictionary<long, List<KitveiHakodesh.Semantic.ChunkKeys.ChunkKeyNote>>();
            foreach (var (id, _) in lines) notesOf[id] = new();
            if (_session.Schema.HasLineNoteTable)
                foreach (var n in _session.ReadSemanticBookNotesWindow(bookId, firstRow, count))
                    if (notesOf.TryGetValue(n.LineId, out var notes))
                    {
                        notes.Add(new(n.LineIndex, n.CharPos, n.HasMarker, _codec.DecodeAsStored(n.Body, n.LineId) ?? ""));
                    }
            foreach (var (id, content) in lines)
                rows.Add(new(id, StoredBytes(content, id), notesOf[id]));
            return rows;
        }

        private byte[] StoredBytes(object? content, long lineId)
        {
            string? text = _codec.DecodeAsStored(content, lineId);
            return text == null ? Array.Empty<byte>() : System.Text.Encoding.UTF8.GetBytes(text);
        }


        /// <summary>The guard, once per build: an id the notes encoding cannot hold fails the build
        /// here, naming it, instead of colliding silently.</summary>
        public void EnsureNoteIdsRepresentable()
        {
            if (!_hasNotes) return;
            var m = _session.ReadNoteIdMaxima();
            SeforimDbNoteIds.EnsureRepresentable(m.MaxLineId, m.MaxBookId, m.MaxNoteLineId, m.MinNoteIndex, m.MaxNoteIndex);
        }

        /// <summary>
        /// The lines of ONE block (a book, or a notes book by its virtual id), in reading order, after
        /// skipping <paramref name="skip"/> of them. A merged corpus lays the books of several files out in
        /// one order and reads them block by block.
        /// </summary>
        public IEnumerable<(long Id, string Text)> ReadBlockDocuments(long blockId, long skip, CancellationToken ct = default)
        {
            if (SeforimDbNoteIds.TryDecodeBook(blockId, out long sourceBookId))
            {
                // A notes book: the source book's notes in source order, the body alone.
                foreach (var (lineId, noteIndex, body) in _session.ReadBookNotes(sourceBookId, skip))
                {
                    ct.ThrowIfCancellationRequested();
                    long id = SeforimDbNoteIds.EncodeLine(lineId, noteIndex);
                    yield return (id, DecodeNote(body, id));
                }
                yield break;
            }
            foreach (var (id, content) in _session.ReadBookLines(blockId, skip))
            {
                ct.ThrowIfCancellationRequested();
                yield return (id, _codec.Decode(content, id) ?? string.Empty);
            }
        }

        /// <summary>
        /// The books in result order with their line counts — THE definition of the index's
        /// order, read by the build (<see cref="ReadDocumentsInResultOrder"/>) and by
        /// <see cref="BookPositionRanges"/>, so the two can never disagree.
        /// </summary>
        /// <summary>
        /// <see cref="BooksInResultOrder"/>, worked out once per corpus: it is a pass over the
        /// whole line table and the notes table (seconds on the full library), and a build asks
        /// for it twice - the block positions it stores, then the lines it streams.
        /// </summary>
        private (List<long> BookOrder, Dictionary<long, long> LineCounts) BooksInResultOrderOnce() =>
            _booksInResultOrder ??= BooksInResultOrder();
        private (List<long> BookOrder, Dictionary<long, long> LineCounts)? _booksInResultOrder;

        /// <summary>
        /// The books (and notes books) in result order with their line counts - the blocks the
        /// index stores, so an in-book or commentary search finds a book's positions with one
        /// lookup (<see cref="IFtsOrderedCorpus.BlocksInResultOrder"/>).
        /// </summary>
        public IReadOnlyList<(long BlockId, long Count)> BlocksInResultOrder()
        {
            var (bookOrder, lineCounts) = BooksInResultOrderOnce();
            var blocks = new List<(long BlockId, long Count)>(bookOrder.Count);
            foreach (long bookId in bookOrder) blocks.Add((bookId, lineCounts[bookId]));
            return blocks;
        }

        /// <summary>
        /// Each book's scope keys - its own and every category above it - so a full-text search
        /// can be confined to a book selection inside the index (<see cref="SeforimDbFtsSelectionScope"/>).
        /// A footnotes book carries its book's keys: the filter treats notes as their book.
        /// </summary>
        public IReadOnlyDictionary<long, IReadOnlyList<string>> BlockScopeKeys()
        {
            var (bookOrder, _) = BooksInResultOrderOnce();
            var sourceIds = new List<int>(bookOrder.Count);
            foreach (long blockId in bookOrder)
                if (!SeforimDbNoteIds.IsVirtual(blockId)) sourceIds.Add(checked((int)blockId));
            var chains = new SeforimDbQueries(_databasePath).GetBookCategoryChains(sourceIds);
            var keysOfBook = new Dictionary<long, IReadOnlyList<string>>(chains.Count);
            foreach (var chain in chains)
            {
                var keys = new List<string>(chain.CategoryIds.Count + 1) { SeforimDbFtsSelectionScope.BookKey(chain.BookId) };
                foreach (int categoryId in chain.CategoryIds) keys.Add(SeforimDbFtsSelectionScope.CategoryKey(categoryId));
                keysOfBook[chain.BookId] = keys;
            }
            var keysOfBlock = new Dictionary<long, IReadOnlyList<string>>(bookOrder.Count);
            foreach (long blockId in bookOrder)
                if (keysOfBook.TryGetValue(SeforimDbNoteIds.SourceBookOf(blockId), out var keys)) keysOfBlock[blockId] = keys;
            return keysOfBlock;
        }

        private (List<long> BookOrder, Dictionary<long, long> LineCounts) BooksInResultOrder()
        {
            if (_otzariaLayout)
            {
                // the order Otzaria's builder numbers the positions in (OtzariaIndexBuilder.BuildFeed)
                var counts = _session.ReadLineCountsByBook();
                var order = new List<long>();
                foreach (long b in OtzariaSource.CatalogBookOrder())
                {
                    if (SeforimDbNoteIds.IsVirtual(b)) continue;
                    order.Add(b);
                    if (!counts.ContainsKey(b)) counts[b] = 0;
                }
                return (order, counts);
            }
            var (categories, books) = _session.ReadTreeOrderInputs();
            var treeOrder = SeforimDbBookTreeOrder.Compute(categories, books);

            var lineCounts = _session.ReadLineCountsByBook();

            var bookOrder = new List<long>(lineCounts.Keys);
            bookOrder.Sort((a, b) =>
            {
                bool hasA = treeOrder.TryGetValue(checked((int)a), out int rankA), hasB = treeOrder.TryGetValue(checked((int)b), out int rankB);
                if (hasA != hasB) return hasA ? -1 : 1;
                return hasA ? rankA.CompareTo(rankB) : a.CompareTo(b);
            });
            if (_bookOrder != SeforimDbFtsBookOrder.Catalog)
                bookOrder = SeforimDbFtsBookOrder.Apply(new SeforimDbQueries(_databasePath), bookOrder, _bookOrder);
            if (!_hasNotes) return (bookOrder, lineCounts);

            // Each book with notes is followed by its notes book (issue #13).
            var noteCounts = _session.ReadNoteCountsByBook();
            if (noteCounts.Count == 0) return (bookOrder, lineCounts);
            var withNotes = new List<long>(bookOrder.Count + noteCounts.Count);
            foreach (long bookId in bookOrder)
            {
                withNotes.Add(bookId);
                if (!noteCounts.TryGetValue(bookId, out long notes)) continue;
                long notesBook = SeforimDbNoteIds.EncodeBook(bookId);
                withNotes.Add(notesBook);
                lineCounts[notesBook] = notes;
            }
            return (withNotes, lineCounts);
        }

        /// <summary>
        /// Each book's block of index positions: the build numbers lines 1, 2, 3… in result
        /// order, a book's lines in reading order, so a book is the contiguous run
        /// [First, First + Count - 1] and its line at lineIndex i is position First + i.
        /// </summary>
        public Dictionary<long, (long First, long Count)> BookPositionRanges()
        {
            var (bookOrder, lineCounts) = BooksInResultOrderOnce();
            var ranges = new Dictionary<long, (long First, long Count)>(bookOrder.Count);
            long next = 1;
            foreach (long bookId in bookOrder)
            {
                long count = lineCounts[bookId];
                ranges[bookId] = (next, count);
                next += count;
            }
            return ranges;
        }

        public IEnumerable<(long Id, string Text)> ReadDocumentsAfter(long afterId, int limit = 0, CancellationToken ct = default)
        {
            foreach (var (id, content) in _session.ReadLinesAfter(afterId, limit))
            {
                ct.ThrowIfCancellationRequested();
                yield return (id, _codec.Decode(content, id) ?? string.Empty);
            }
        }

        /// <summary>Search-result content without placement - the plain corpus seam, and the
        /// searcher's verification fetch: id and text only, by primary key from the table that
        /// holds the text (<see cref="SeforimDbSqlStrings.FtsFetchLines"/>). The Title slot is
        /// left empty on purpose: Core enriches hits with their book ID instead and never reads
        /// the engine's title. The engine's own diagnostics run over the test corpus, which
        /// does fill it.</summary>
        public IEnumerable<(long Id, string Text, string Title)> FetchDocuments(IEnumerable<long> ids)
        {
            var chunk = new List<long>(SqliteInListChunkSize);
            List<long>? noteIds = null;

            foreach (long id in ids)
            {
                if (_hasNotes && SeforimDbNoteIds.IsVirtual(id)) { (noteIds ??= new List<long>()).Add(id); continue; }
                chunk.Add(id);
                if (chunk.Count == SqliteInListChunkSize)
                {
                    foreach (var row in FetchTextChunk(chunk)) yield return row;
                    chunk.Clear();
                }
            }

            if (chunk.Count > 0)
                foreach (var row in FetchTextChunk(chunk)) yield return row;

            if (noteIds != null)
                foreach (var note in FetchNotes(noteIds))
                    yield return (note.Id, DecodeNoteForSearch(note.Body, note.Id), "");
        }

        private IEnumerable<(long Id, string Text, string Title)> FetchTextChunk(List<long> ids)
        {
            var notes = NotesOf(ids);
            foreach (var (id, content) in _session.ReadLinesByIds(ids))
                yield return (id, LaidOut(id, DecodeForSearch(content, id), notes), "");
        }

        /// <summary>Otzaria's layout: the footnote rows of these lines (null otherwise, or without notes).</summary>
        private Dictionary<long, List<KitveiHakodesh.SeforimDbReading.OtzariaIndex.OtzariaLineNote>>? NotesOf(IReadOnlyList<long> ids) =>
            _otzariaLayout && _session.Schema.HasLineNoteTable ? OtzariaSource.LineNoteRows(ids) : null;

        /// <summary>A line's text as an index of Otzaria's format holds it: laid out with its footnotes.</summary>
        private static string LaidOut(long id, string text,
            Dictionary<long, List<KitveiHakodesh.SeforimDbReading.OtzariaIndex.OtzariaLineNote>>? notes) =>
            notes != null && notes.TryGetValue(id, out var rows)
                ? KitveiHakodesh.SeforimDbReading.OtzariaIndex.OtzariaNoteLayout.LaidOutText(text, rows) : text;

        /// <summary>
        /// The placement (book id, lineIndex) of each line, no text - what the
        /// searcher reads AFTER verification, for the hits that passed
        /// (<see cref="SeforimDbSqlStrings.FtsFetchPlacements"/>). An id with no line is absent.
        /// </summary>
        public Dictionary<long, FtsDocumentPlacement> FetchPlacements(IReadOnlyList<long> ids)
        {
            var placements = new Dictionary<long, FtsDocumentPlacement>(ids?.Count ?? 0);
            if (ids == null || ids.Count == 0) return placements;

            // A note is placed in its notes book; lineIndex = its source line's.
            if (_hasNotes)
            {
                List<long>? noteIds = null, realIds = null;
                foreach (long id in ids)
                    if (SeforimDbNoteIds.IsVirtual(id)) (noteIds ??= new List<long>()).Add(id);
                    else (realIds ??= new List<long>()).Add(id);
                if (noteIds != null)
                {
                    foreach (var note in FetchNotes(noteIds))
                        placements[note.Id] = new FtsDocumentPlacement(SeforimDbNoteIds.EncodeBook(note.BookId), note.LineIndex);
                    ids = realIds ?? (IReadOnlyList<long>)Array.Empty<long>();
                    if (ids.Count == 0) return placements;
                }
            }

            for (int start = 0; start < ids.Count; start += SqliteInListChunkSize)
            {
                int count = Math.Min(SqliteInListChunkSize, ids.Count - start);
                var part = new List<long>(count);
                for (int i = 0; i < count; i++) part.Add(ids[start + i]);
                foreach (var (id, bookId, lineIndex) in _session.ReadPlacements(part))
                    placements[id] = new FtsDocumentPlacement(bookId: bookId, lineIndex: lineIndex);
            }
            return placements;
        }

        /// <summary>
        /// The line's index position — where a search resumed after it continues
        /// (<see cref="BookPositionRanges"/>: the book's first position plus the line's rank in
        /// the book). Two primary-key / index reads. Null for a line that no longer exists or a
        /// book the ranges do not hold.
        /// </summary>
        public long? PositionOfLine(long lineId, Dictionary<long, (long First, long Count)> books)
        {
            if (SeforimDbNoteIds.TryDecodeLine(lineId, out long sourceLineId, out int noteIndex))
            {
                foreach (var note in FetchNotes(new[] { lineId }))
                {
                    if (!books.TryGetValue(SeforimDbNoteIds.EncodeBook(note.BookId), out var notesBook)) return null;
                    long noteRank = _session.ReadNoteRankInBook(note.BookId, note.LineIndex, sourceLineId, noteIndex);
                    return noteRank < notesBook.Count ? notesBook.First + noteRank : null;
                }
                return null;
            }
            var placement = FetchPlacements(new[] { lineId });
            if (!placement.TryGetValue(lineId, out var at) || !books.TryGetValue(at.BookId, out var book)) return null;
            long rank = _session.ReadLineRankInBook(at.BookId, at.LineIndex, lineId);
            return rank < book.Count ? book.First + rank : null;
        }

        /// <summary>Search-result content plus each line's placement (book id, lineIndex),
        /// from the one `line` row the content fetch reads - what lets the
        /// searcher finish a hit without a second query. See
        /// <see cref="SeforimDbSqlStrings.FtsFetchPlacedLines"/>.</summary>
        public IEnumerable<(long Id, string Text, FtsDocumentPlacement Placement)> FetchPlacedDocuments(IEnumerable<long> ids)
        {
            var chunk = new List<long>(SqliteInListChunkSize);
            List<long>? noteIds = null;

            foreach (long id in ids)
            {
                if (_hasNotes && SeforimDbNoteIds.IsVirtual(id)) { (noteIds ??= new List<long>()).Add(id); continue; }
                chunk.Add(id);
                if (chunk.Count == SqliteInListChunkSize)
                {
                    foreach (var row in FetchPlacedChunk(chunk)) yield return row;
                    chunk.Clear();
                }
            }

            if (chunk.Count > 0)
                foreach (var row in FetchPlacedChunk(chunk)) yield return row;

            if (noteIds != null)
                foreach (var note in FetchNotes(noteIds))
                    yield return (note.Id, DecodeNoteForSearch(note.Body, note.Id),
                                  new FtsDocumentPlacement(SeforimDbNoteIds.EncodeBook(note.BookId), note.LineIndex));
        }

        private IEnumerable<(long Id, string Text, FtsDocumentPlacement Placement)> FetchPlacedChunk(List<long> ids)
        {
            var notes = NotesOf(ids);
            foreach (var (id, content, bookId, lineIndex) in _session.ReadPlacedLinesByIds(ids))
                yield return (id, LaidOut(id, DecodeForSearch(content, id), notes), new FtsDocumentPlacement(bookId: bookId, lineIndex: lineIndex));
        }

        /// <summary>How many lines per side a SHORT snippet's context reaches (same book only).
        /// Two fills the snippet's visual space (~4 clamped lines) and reaches about the
        /// requested per-side word context for prose.</summary>
        public const int SnippetNeighbourLineRadius = 2;

        /// <summary>
        /// The snippet texts of the given lines — ONE statement per chunk
        /// (<see cref="SeforimDbSqlStrings.FtsFetchSnippetLines"/>): every line's own text, and
        /// for the lines in <paramref name="shortLineIds"/> also their non-empty same-book
        /// neighbours within <see cref="SnippetNeighbourLineRadius"/>, each side joined by
        /// single spaces in document order. A line with no text row is absent. A short id
        /// need not also appear in <paramref name="lineIds"/>.
        /// </summary>
        public List<FtsSnippetText> FetchSnippetTexts(IReadOnlyList<long> lineIds, IReadOnlyCollection<long> shortLineIds)
        {
            var shortSet = new HashSet<long>(shortLineIds);
            var plain = new List<long>(lineIds.Count);
            foreach (long id in lineIds) if (!shortSet.Contains(id)) plain.Add(id);
            var shortIds = new List<long>(shortSet);

            var texts = new Dictionary<long, string>(plain.Count + shortIds.Count);
            var unreadable = new HashSet<long>();

            // A note's snippet is its text alone: no neighbour context (issue #13).
            List<long>? noteIds = null;
            if (_hasNotes)
            {
                foreach (long id in plain) if (SeforimDbNoteIds.IsVirtual(id)) (noteIds ??= new List<long>()).Add(id);
                foreach (long id in shortIds) if (SeforimDbNoteIds.IsVirtual(id)) (noteIds ??= new List<long>()).Add(id);
                if (noteIds != null)
                {
                    plain.RemoveAll(SeforimDbNoteIds.IsVirtual);
                    shortIds.RemoveAll(SeforimDbNoteIds.IsVirtual);
                    foreach (var note in FetchNotes(noteIds))
                        texts[note.Id] = DecodeNoteForSearch(note.Body, note.Id, unreadable);
                }
            }
            var before = new Dictionary<long, SortedList<int, string>>();
            var after = new Dictionary<long, SortedList<int, string>>();

            // One chunk stays under SQLite's 999 variables (@radius is one more).
            const int perStatement = SqliteInListChunkSize - 1;
            int p = 0, q = 0;
            while (p < plain.Count || q < shortIds.Count)
            {
                int plainCount = Math.Min(perStatement, plain.Count - p);
                int shortCount = Math.Min(perStatement - plainCount, shortIds.Count - q);
                var rows = _session.ReadSnippetLines(plain, p, plainCount, shortIds, q, shortCount, SnippetNeighbourLineRadius);
                Dictionary<long, List<KitveiHakodesh.SeforimDbReading.OtzariaIndex.OtzariaLineNote>>? notes = null;
                if (_otzariaLayout)
                {
                    var own = new List<long>(plainCount + shortCount);
                    for (int k = 0; k < plainCount; k++) own.Add(plain[p + k]);
                    for (int k = 0; k < shortCount; k++) own.Add(shortIds[q + k]);
                    notes = NotesOf(own);
                }
                p += plainCount;
                q += shortCount;

                foreach (var (id, delta, content) in rows)
                {
                    // A neighbour that cannot be read is context only: it is left out, and
                    // only the matched line itself is reported unreadable.
                    string text = delta == 0
                        ? DecodeForSearch(content, id, unreadable, alwaysLenient: true)
                        : DecodeForSearch(content, -1, null, alwaysLenient: true);
                    // Otzaria's layout: the line with its footnotes, part breaks shown as spaces (offsets hold)
                    if (delta == 0) { texts[id] = notes == null ? text : SeforimDbFtsSearcher.ShownText(LaidOut(id, text, notes)); continue; }
                    if (text.Length == 0) continue;   // empty neighbours are skipped, not joined
                    var side = delta < 0 ? before : after;
                    if (!side.TryGetValue(id, out var parts)) side[id] = parts = new SortedList<int, string>();
                    parts[delta] = text;
                }
            }

            var result = new List<FtsSnippetText>(texts.Count);
            foreach (var entry in texts)
            {
                result.Add(new FtsSnippetText
                {
                    LineId = entry.Key,
                    Text = entry.Value,
                    Before = before.TryGetValue(entry.Key, out var b) ? string.Join(" ", b.Values) : "",
                    After = after.TryGetValue(entry.Key, out var a) ? string.Join(" ", a.Values) : "",
                    Unreadable = unreadable.Contains(entry.Key),
                });
            }
            return result;
        }

        public IDictionary<long, (string Previous, string Next)> FetchNeighbourText(
            IReadOnlyList<long> ids, int radius)
        {
            var neighbours = new Dictionary<long, (string Previous, string Next)>(ids?.Count ?? 0);
            foreach (var entry in FetchNeighbourLines(ids, radius))
                neighbours[entry.Key] = (entry.Value.Previous, entry.Value.Next);
            return neighbours;
        }

        /// <summary>
        /// <see cref="FetchNeighbourText"/> plus WHICH lines each side was joined from, in the
        /// same document order. Empty neighbour lines are skipped on both counts, so joining
        /// the ids' texts with single spaces reproduces <c>Previous</c> / <c>Next</c>. One
        /// self-join per chunk of ids; the searcher does not use this (snippet context is
        /// <see cref="FetchSnippetTexts"/>) — it only backs the plain corpus seam.
        /// </summary>
        private IDictionary<long, SeforimDbFtsNeighbourLines> FetchNeighbourLines(
            IReadOnlyList<long>? ids, int radius)
        {
            var neighbours = new Dictionary<long, SeforimDbFtsNeighbourLines>(ids?.Count ?? 0);
            if (ids == null || ids.Count == 0 || radius <= 0) return neighbours;

            // Neighbour lines per matched id, keyed by their lineIndex delta, so each side joins
            // back in document order: previous = negative deltas ascending, next = positive.
            var previousParts = new Dictionary<long, SortedList<int, (long Id, string Text)>>();
            var nextParts = new Dictionary<long, SortedList<int, (long Id, string Text)>>();

            for (int start = 0; start < ids.Count; start += SqliteInListChunkSize)
            {
                int count = Math.Min(SqliteInListChunkSize, ids.Count - start);
                var part = new List<long>(count);
                for (int i = 0; i < count; i++) part.Add(ids[start + i]);

                foreach (var (matchedId, delta, content, neighbourId) in _session.ReadNeighbourLines(part, radius))
                {
                    string text = _codec.Decode(content, neighbourId) ?? string.Empty;
                    if (text.Length == 0) continue;

                    var side = delta < 0 ? previousParts : nextParts;
                    if (!side.TryGetValue(matchedId, out var parts))
                        side[matchedId] = parts = new SortedList<int, (long, string)>();
                    parts[delta] = (neighbourId, text);
                }
            }

            foreach (long id in ids)
            {
                var entry = new SeforimDbFtsNeighbourLines();
                if (previousParts.TryGetValue(id, out var p)) Collect(p, entry.PreviousIds, out entry.Previous);
                if (nextParts.TryGetValue(id, out var n)) Collect(n, entry.NextIds, out entry.Next);
                if (entry.Previous.Length > 0 || entry.Next.Length > 0) neighbours[id] = entry;
            }

            return neighbours;

            static void Collect(SortedList<int, (long Id, string Text)> parts, List<long> idsOut, out string joined)
            {
                var texts = new List<string>(parts.Count);
                foreach (var part in parts.Values)
                {
                    idsOut.Add(part.Id);
                    texts.Add(part.Text);
                }
                joined = string.Join(" ", texts);
            }
        }

        /// <summary>
        /// The notes behind the given virtual line ids, with their source placement (book id,
        /// lineIndex) and RAW body; the caller decodes. A note with no row (or no line row) is
        /// absent. One statement per chunk of distinct source lines.
        /// </summary>
        private IEnumerable<(long Id, object? Body, long BookId, int LineIndex)> FetchNotes(IEnumerable<long> virtualIds)
        {
            if (!_hasNotes) yield break;
            var wanted = new HashSet<long>();
            var sourceLines = new List<long>();
            var seenLines = new HashSet<long>();
            foreach (long id in virtualIds)
            {
                if (!SeforimDbNoteIds.TryDecodeLine(id, out long lineId, out _) || !wanted.Add(id)) continue;
                if (seenLines.Add(lineId)) sourceLines.Add(lineId);
            }
            for (int start = 0; start < sourceLines.Count; start += SqliteInListChunkSize)
            {
                int count = Math.Min(SqliteInListChunkSize, sourceLines.Count - start);
                foreach (var (lineId, noteIndex, body, bookId, lineIndex) in _session.ReadNotesOfLines(sourceLines, start, count))
                {
                    if (lineId < 0 || lineId > SeforimDbNoteIds.MaxSourceLineId || noteIndex < 0 || noteIndex > SeforimDbNoteIds.MaxNoteIndex) continue;
                    long id = SeforimDbNoteIds.EncodeLine(lineId, noteIndex);
                    if (!wanted.Contains(id)) continue;
                    yield return (id, body, bookId, lineIndex);
                }
            }
        }

        /// <summary>A note body, strict (the index build): an undecodable body throws an error
        /// naming the note and its line.</summary>
        private string DecodeNote(object? body, long virtualId)
        {
            try { return _codec.Decode(body) ?? string.Empty; }
            catch (SeforimDbContentCodecException exception)
            {
                SeforimDbNoteIds.TryDecodeLine(virtualId, out long lineId, out int noteIndex);
                throw new SeforimDbContentCodecException("Note " + noteIndex + " of line " + lineId + ": " + exception.Message);
            }
        }

        /// <summary>
        /// A line's text on the SEARCH path. Inside a search's
        /// <see cref="SeforimDbFtsUnreadableRows"/> scope (or with <paramref name="alwaysLenient"/>)
        /// an undecodable row reads as empty and is recorded with its id (in the scope and in
        /// <paramref name="unreadable"/>); otherwise it throws, naming the line (issue #8).
        /// </summary>
        private string DecodeForSearch(object? content, long lineId,
                                       HashSet<long>? unreadable = null, bool alwaysLenient = false)
        {
            try { return _codec.Decode(content, lineId) ?? string.Empty; }
            catch (SeforimDbContentCodecException exception)
                when (alwaysLenient || SeforimDbFtsUnreadableRows.Current != null)
            {
                if (lineId >= 0)
                {
                    SeforimDbFtsUnreadableRows.Current?.Add(lineId, exception.Message);
                    unreadable?.Add(lineId);
                }
                return string.Empty;
            }
        }

        /// <summary>DecodeForSearch for a note body. Snippet texts (<paramref name="unreadable"/>
        /// given) are always lenient.</summary>
        private string DecodeNoteForSearch(object? body, long virtualId, HashSet<long>? unreadable = null)
        {
            try { return DecodeNote(body, virtualId); }
            catch (SeforimDbContentCodecException exception)
                when (unreadable != null || SeforimDbFtsUnreadableRows.Current != null)
            {
                SeforimDbFtsUnreadableRows.Current?.Add(virtualId, exception.Message);
                unreadable?.Add(virtualId);
                return string.Empty;
            }
        }

        /// <summary>Releases the codec (megabytes of zstd dictionary) and the connection, with
        /// the standard read pragmas put back on the pooled handle (ScanSession.Dispose).</summary>
        public void Dispose()
        {
            _session.Dispose();
            _otzariaSource?.Dispose();
        }
    }

    /// <summary>One matched line's same-book neighbours: each side's joined text and the ids
    /// it was joined from, in document order. See <see cref="SeforimDbFtsCorpus.FetchNeighbourText"/>.</summary>
    internal sealed class SeforimDbFtsNeighbourLines
    {
        public string Previous = "";
        public string Next = "";
        public readonly List<long> PreviousIds = new List<long>();
        public readonly List<long> NextIds = new List<long>();
    }
}
