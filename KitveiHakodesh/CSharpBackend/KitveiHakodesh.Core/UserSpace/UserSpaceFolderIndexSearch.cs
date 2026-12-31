using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.PdfText;
using global::FastDocView;
using KitveiHakodesh.Search;
using KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// One search over several folder indexes as ONE engine search (a <see cref="UserSpaceIndexSet"/>: the union of their segments,
/// so every count, cap and BM25 statistic is global), filtered to the requested folders by path prefix. Hits stream in the
/// engine's order as they are decided; each page of hits gets its snippets located and goes out packed as the no-index folder
/// search packs its hits (<see cref="UserSpaceFolderTextSearchChunk"/>), so the page reuses its results list.
/// <para>Texts for the snippets: the index keeps no text, only postings and positions. A PDF hit's page is read again with PDFium
/// (<see cref="PdfiumTextExtractor.ExtractPages"/>, the reading it was indexed with; an index built before kept it,
/// <see cref="UserSpaceIndexSet.LineTexts"/>). A FastDocView file's blocks and notes are read back by locator through FastDocView's random-access index (the sidecar kept in
/// the folder index's directory) with the very text path they were indexed with (<see cref="UserSpaceFolderIndexFastDocViewText"/>),
/// and handed to the engine with the hit's line id (<see cref="SearchSession.LocateLines"/>), as a library host does.</para>
/// The caller holds the search gate (a set re-attaches indexes to its lead) for the whole run.
/// </summary>
internal static class UserSpaceFolderIndexSearch
{
    /// <summary>Hits per pull: small first, so the first rows go out at once; then large (a pending hit is a few numbers).</summary>
    private const int FirstPage = 64;
    private const int Page = 4096;
    /// <summary>A pull waits at most this long (the session is locked meanwhile: a snippet request waits at most this).</summary>
    private const int PullWaitMs = 30;
    private const int OpenDocumentsKept = 64;

    /// <summary>The search the page shows: kept after its stream ends, so the rows the page scrolls to get their snippets from it.
    /// Every call on its session is under <see cref="Lock"/> (a session is not thread-safe); the files' texts are read outside it
    /// (<see cref="OpenDocuments"/> locks per file), so one request's file reads never hold up another's.</summary>
    internal sealed class Live : IDisposable
    {
        // ids start from the clock, so a restored tab's id from an earlier run of the service never names another search of this one
        // (milliseconds x 1000 stay under 2^53, a JS number's exact range)
        private static long _nextId = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() * 1000;
        public long Id { get; } = Interlocked.Increment(ref _nextId);
        public object Lock { get; } = new();
        public required UserSpaceIndexSet Set { get; init; }
        public required SearchSession Session { get; init; }
        public required OpenDocuments Documents { get; init; }
        /// <summary>Each document's path by its book id, over every index of the set (read once).</summary>
        public required Dictionary<long, string> PathOfBook { get; init; }
        /// <summary>What the searched folders' indexes held when the search opened (<see cref="ContentStamp"/>).</summary>
        public required string IndexStamp { get; init; }
        /// <summary>Read under <see cref="Lock"/>.</summary>
        public bool Disposed { get; private set; }

        /// <summary>True while its stream runs (<see cref="RunAsync"/>; set by the caller before the search is kept): never closed
        /// to make room then.</summary>
        public bool IsStreaming { get => Volatile.Read(ref _streaming); set => Volatile.Write(ref _streaming, value); }
        private bool _streaming;

        /// <summary>A search over the shared <paramref name="set"/> (every open index, <paramref name="entries"/>), filtered to
        /// <paramref name="pathPrefixes"/>.</summary>
        public static Live Open(UserSpaceIndexSet set, IReadOnlyList<UserSpaceFolderIndexEntry> entries, IReadOnlyList<string> pathPrefixes,
            UserSpaceFolderIndexSearchOptions request, CancellationToken token)
        {
            var terms = FtsLib.Index.FtsQuerySyntax.Terms(request.Query ?? "");
            if (request.OcrVariants) AddOcrVariants(terms);
            List<long> books = set.BooksUnder(pathPrefixes);
            IReadOnlyList<UserDocumentInfo> held = set.Documents();
            // taken before the search opens: a commit in between makes the stamp older than the hits, never newer
            string stamp = ContentStamp(held, books);
            var options = new SearchOptions(terms)
            {
                Books = books,
                MaxWordDistance = request.MaxWordDistance,
                RequireOrdered = request.RequireOrdered,
                ContextWords = request.ContextWords ?? 8,
                WithScores = true,   // each hit's global BM25: the page's "best match" order
            };
            var pathOfBook = new Dictionary<long, string>();
            foreach (UserDocumentInfo document in held) pathOfBook[document.BookId] = UserSpaceFolderIndexPaths.WindowsForm(document.Path);
            var documents = new OpenDocuments(entries);
            SearchSession session;
            try { session = set.Index.SearchStreaming(options, token); }
            catch { documents.Dispose(); throw; }
            return new Live { Set = set, Session = session, Documents = documents, PathOfBook = pathOfBook, IndexStamp = stamp };
        }

        public void Dispose()
        {
            lock (Lock)
            {
                if (Disposed) return;
                Disposed = true;
                Session.Dispose();
                Documents.Dispose();
            }
        }
    }

    /// <summary>One text for what the indexes hold under a search's folders: every document's number, path and file stamp. It changes when a
    /// file there was indexed, indexed again or removed, and stays the same over restarts, merges and passes that found nothing.</summary>
    internal static string ContentStamp(IReadOnlyList<UserDocumentInfo> documents, IEnumerable<long> books)
    {
        var wanted = new HashSet<long>(books);
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        foreach (UserDocumentInfo document in documents)   // in book id order
            if (wanted.Contains(document.BookId))
                hash.AppendData(Encoding.UTF8.GetBytes(FormattableString.Invariant($"{document.BookId}|{document.Path}|{document.Stamp}\n")));
        return Convert.ToHexString(hash.GetHashAndReset(), 0, 16);
    }

    /// <summary>Adds each plain word's common Hebrew OCR misreadings (FtsLib's <c>HebrewOcrConfusions</c>) to its alternatives, so
    /// a scanned PDF's misread copy of the word is found too. Excluded, wildcard and fuzzy words are left as typed.</summary>
    private static void AddOcrVariants(List<WordSpec> terms)
    {
        foreach (WordSpec term in terms)
        {
            WordOptions o = term.Options;
            if (o.Exclude == true || o.Wildcard is not null || o.FuzzyDistance is not null) continue;
            var spellings = new List<string> { term.Text };
            spellings.AddRange(o.AlternativeWords.Where(a => a.Options.Wildcard is null && a.Options.FuzzyDistance is null).Select(a => a.Text));
            var have = new HashSet<string>(spellings, StringComparer.Ordinal);
            foreach (string spelling in spellings)
                foreach (string variant in FtsLib.Search.HebrewOcrConfusions.Variants(spelling))
                {
                    if (!have.Add(variant)) continue;
                    var alt = new WordSpec(variant);
                    alt.Options.FtsLibGrammarPrefixes = o.FtsLibGrammarPrefixes;
                    alt.Options.FtsLibGrammarSuffixes = o.FtsLibGrammarSuffixes;
                    alt.Options.KtivMaleHaser = o.KtivMaleHaser;
                    alt.Options.KtivRules = o.KtivRules;
                    o.AlternativeWords.Add(alt);
                }
        }
    }

    /// <summary>Streams the live search's hits: path and relevance per hit as soon as the engine decides it, pending (their snippets
    /// are asked for when their rows are shown, <see cref="Snippets"/>).</summary>
    internal static async Task RunAsync(Live live, List<string> notIndexedFolders, Func<UserSpaceFolderIndexSearchFrame, Task> emit, CancellationToken token)
    {
        live.IsStreaming = true;
        try { await StreamAsync(live, notIndexedFolders, emit, token).ConfigureAwait(false); }
        finally { live.IsStreaming = false; }
    }

    private static async Task StreamAsync(Live live, List<string> notIndexedFolders, Func<UserSpaceFolderIndexSearchFrame, Task> emit, CancellationToken token)
    {
        List<string> notices;
        lock (live.Lock) notices = live.Session.GetInfo().Notices.ToList();
        bool firstFrame = true;
        long offset = 0;
        int unreadable = 0;
        while (true)
        {
            token.ThrowIfCancellationRequested();
            bool complete;
            PlacedHit[] hits;
            int page = offset == 0 ? FirstPage : Page;
            lock (live.Lock)
            {
                // closed (a removal, the shutdown): the stream still ends with Done, so the page stops waiting
                if (live.Disposed) break;
                complete = live.Session.Pull(offset + page, PullWaitMs);
                hits = live.Session.GetHits(offset, page);
            }
            if (hits.Length == 0)
            {
                if (complete) break;
                continue;
            }
            long firstHitIndex = offset;
            offset += hits.Length;
            var pending = new List<(string, float, long)>(hits.Length);
            foreach (PlacedHit hit in hits) pending.Add(PendingHit(live, hit));
            var frame = new UserSpaceFolderIndexSearchFrame
            {
                Chunks = UserSpaceFolderTextSearchChunk.PackPending(pending),
                HitsDelivered = offset,
                HitCount = offset,
                UnreadableHits = unreadable,
            };
            if (firstFrame) { frame.NotIndexedFolders = notIndexedFolders; frame.Notices = notices; frame.SearchId = live.Id; frame.IndexStamp = live.IndexStamp; firstFrame = false; }
            await emit(frame).ConfigureAwait(false);
        }
        var last = new UserSpaceFolderIndexSearchFrame { HitsDelivered = offset, HitCount = offset, UnreadableHits = unreadable, Done = true };
        if (firstFrame) { last.NotIndexedFolders = notIndexedFolders; last.Notices = notices; last.SearchId = live.Id; last.IndexStamp = live.IndexStamp; }
        await emit(last).ConfigureAwait(false);
    }

    private static (string, float, long) PendingHit(Live live, PlacedHit hit)
    {
        live.PathOfBook.TryGetValue(hit.BookId, out string? path);
        return (path ?? "", hit.Score ?? float.NaN, hit.LineId);
    }

    /// <summary>The snippets of hits the page shows, by their place in the live search's order, packed in the order asked; null when
    /// the search was closed meanwhile.</summary>
    internal static UserSpaceFolderTextSearchChunk? Snippets(Live live, long[] hitIndexes, long[] lineIds)
    {
        var hits = new PlacedHit[hitIndexes.Length];
        for (int i = 0; i < hits.Length; i++) hits[i] = new PlacedHit(0, lineIds[i], 0);
        lock (live.Lock)
        {
            if (live.Disposed) return null;
            // a search opened again for a restored tab has pulled nothing yet: its hits up to the ones asked come first
            if (hitIndexes.Length > 0) live.Session.Pull(hitIndexes.Max() + 1);
        }
        if (Locate(live, hits, hitIndexes) is not { } located) return null;
        return located.Count == 0 ? new UserSpaceFolderTextSearchChunk() : UserSpaceFolderTextSearchChunk.PackAll(located, withIndexColumns: true)[0];
    }

    /// <summary>The snippets of hits, one entry per hit in order. A hit whose file changed (or was deleted) since the search read its
    /// index is marked so (<see cref="UserSpaceFolderTextSearchPreview.IsFileChanged"/>) and gets no text, so never a snippet of another
    /// text; one whose text cannot be read now for another reason keeps an empty text. The texts are read outside <see cref="Live.Lock"/>; only locating them takes it. Null
    /// when the search was closed meanwhile.</summary>
    private static List<(string, UserSpaceFolderTextSearchPreview)>? Locate(Live live, PlacedHit[] hits, long[] hitIndexes)
    {
        var ids = hits.Select(h => h.LineId).ToList();
        IReadOnlyList<UserLineSource?> sources = live.Set.LineSources(ids);
        IReadOnlyList<string?> storedTexts = sources.Any(s => s is { Stored: true }) ? live.Set.LineTexts(ids) : new string?[ids.Count];
        var lines = new List<HitLines>(hits.Length);
        var slots = new List<int>(hits.Length);
        var result = new List<(string Path, UserSpaceFolderTextSearchPreview Hit)>(hits.Length);
        var texts = new string?[hits.Length];
        var labels = new string[hits.Length];
        var reads = new List<(int Slot, string Path, int Block, int Note)>();
        var pdfReads = new List<(int Slot, string Path, int Page)>();
        for (int i = 0; i < hits.Length; i++)
        {
            UserLineSource? source = sources[i];
            var hit = new UserSpaceFolderTextSearchPreview { Relevance = hits[i].Score, LineId = hits[i].LineId };
            string path = source is null ? "" : UserSpaceFolderIndexPaths.WindowsForm(source.Path);
            result.Add((path, hit));
            if (source is null)
            {
                // its document was replaced or deleted in the index after the search ran
                hit.IsFileChanged = true;
                hit.BlockIndex = -1;
                continue;
            }
            if (source.Stored)
            {
                texts[i] = storedTexts[i];
                hit.IsPdfPage = true;
                hit.BlockIndex = (int)source.Locator;
            }
            else if (UserSpaceFolderIndexPass.IsPdf(path))
            {
                hit.IsPdfPage = true;
                hit.BlockIndex = (int)source.Locator;
                pdfReads.Add((i, path, (int)source.Locator));
            }
            else
            {
                (int block, int noteIndex, bool isEndnote) = UserSpaceFolderIndexLocator.Decode(source.Locator);
                hit.BlockIndex = block;
                hit.NoteIndex = noteIndex;
                reads.Add((i, path, block, noteIndex));
                if (noteIndex >= 0) { hit.IsNote = true; hit.IsEndnote = isEndnote; }
            }
        }
        // the texts read back, one task per file (opening a file is most of the cost; each file is read by one task only)
        Parallel.ForEach(reads.GroupBy(r => r.Path, StringComparer.OrdinalIgnoreCase), file =>
        {
            foreach ((int slot, string path, int block, int note) in file)
            {
                texts[slot] = live.Documents.ReadText(path, block, note, out string label);
                labels[slot] = label;
            }
        });
        live.Documents.Trim();
        // a changed FastDocView file was not read (OpenDocuments.Get)
        foreach (var file in reads.Where(r => texts[r.Slot] is null).GroupBy(r => r.Path, StringComparer.OrdinalIgnoreCase).ToList())
        {
            if (!live.Documents.IsFileChanged(file.Key)) continue;
            foreach ((int slot, _, _, _) in file) result[slot].Hit.IsFileChanged = true;
        }
        // PDF pages: each file read once, its pages asked together (PDFium runs one document at a time)
        foreach (var file in pdfReads.GroupBy(r => r.Path, StringComparer.OrdinalIgnoreCase))
        {
            var asked = file.ToList();
            // changed since it was indexed: its pages now are not the ones the hits were found in
            if (live.Documents.IsFileChanged(file.Key))
            {
                foreach ((int slot, _, _) in asked) result[slot].Hit.IsFileChanged = true;
                continue;
            }
            try
            {
                // FAST: read from the file only where PDFium needs it (a scanned book can be a hundred MB; reading it whole cost ~4 s
                // per snippet request), the file kept open for the strips that follow
                string?[] pages = PdfiumTextExtractor.ExtractPages(file.Key, asked.Select(r => r.Page).ToList());
                for (int k = 0; k < asked.Count; k++) texts[asked[k].Slot] = pages[k];
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or InvalidDataException or DllNotFoundException)
            {
                // gone, locked or unreadable since its pass: its hits keep an empty text
                HandledErrorLog.Report($"Folder search: the pages of {file.Key} could not be read for snippets", exception);
            }
        }
        for (int i = 0; i < hits.Length; i++)
        {
            if (result[i].Hit.IsNote) result[i].Hit.NoteLabel = labels[i] ?? "";
            if (string.IsNullOrEmpty(texts[i])) continue;
            lines.Add(new HitLines(hitIndexes[i], new[] { (hits[i].LineId, texts[i]!) }));
            slots.Add(i);
        }
        Snippet?[] snippets;
        lock (live.Lock)
        {
            if (live.Disposed) return null;
            snippets = lines.Count > 0 ? live.Session.LocateLines(lines) : Array.Empty<Snippet?>();
        }
        for (int k = 0; k < slots.Count; k++)
        {
            // no snippet: the text read back does not pass the snippet rules
            if (snippets[k] is not { } snippet) continue;
            int i = slots[k];
            string text = texts[i]!;
            UserSpaceFolderTextSearchPreview hit = result[i].Hit;
            string lead = snippet.LeadingEllipsis ? "… " : "";
            int start = Math.Clamp(snippet.Start, 0, text.Length);
            int end = Math.Clamp(snippet.End, start, text.Length);
            hit.Text = lead + text[start..end] + (snippet.TrailingEllipsis ? " …" : "");
            var marks = new List<int>(snippet.Marks.Length / 3 * 2);
            for (int m = 0; m + 2 < snippet.Marks.Length; m += 3)
            {
                int markStart = snippet.Marks[m] - start;
                int markLength = snippet.Marks[m + 1];
                if (markStart < 0 || markStart + markLength > end - start) continue;   // outside the window shown
                marks.Add(lead.Length + markStart);
                marks.Add(markLength);
            }
            hit.Marks = marks.ToArray();
            hit.Score = snippet.Score;
            hit.WordDistance = snippet.WordDistance;
            // a PDF hit is shown as the strip of its page around its words. FAST: only their rough place is sent here; the exact boxes
            // are found when the strip is drawn (PdfiumPageImages), never for every hit while answering snippets (that cost seconds)
            if (hit.IsPdfPage && text.Length > 0)
                hit.PdfCenter = (float)(snippet.Marks.Length >= 2 ? Math.Clamp(snippet.Marks[0], 0, text.Length) : start) / text.Length;
        }
        return result;
    }

    /// <summary>The FastDocView documents a search reads its snippet texts from, opened with the sidecar kept in their folder
    /// index's directory; the last few stay open (rows near each other often share a file), all closed with the search.
    /// <see cref="ReadText"/> may run on several threads at once for DIFFERENT files; <see cref="Trim"/> runs between batches.
    /// <paramref name="rememberFailedOpens"/>: a file that failed to open is not tried again (a search's batch of its hits); false
    /// for the long-lived reads of TOC paths and previews, where a file locked a moment ago is tried again on the next call.</summary>
    internal sealed class OpenDocuments(IReadOnlyList<UserSpaceFolderIndexEntry> entries, bool rememberFailedOpens = true) : IDisposable
    {
        private readonly Dictionary<string, IWordWindowedDocument?> _open = new(StringComparer.OrdinalIgnoreCase);
        private readonly LinkedList<string> _order = new();
        /// <summary>Per folder index (by directory): the stamp each file was indexed at, read once per search when first needed.</summary>
        private readonly Dictionary<string, Dictionary<string, string>> _stamps = new(StringComparer.OrdinalIgnoreCase);
        private readonly object _sync = new();

        /// <summary>Per file: held while it is opened, read, closed (a FastDocView document is read by one thread at a time).</summary>
        private readonly Dictionary<string, object> _fileLocks = new(StringComparer.OrdinalIgnoreCase);
        private bool _disposed;

        /// <summary>True once closed: a null answer then means "closed", not "unreadable" (the caller asks a fresh one).</summary>
        public bool IsDisposed { get { lock (_sync) return _disposed; } }

        /// <summary>True when the file is open here already (read without opening it again).</summary>
        public bool IsOpen(string path) { lock (_sync) return !_disposed && _open.TryGetValue(path, out IWordWindowedDocument? document) && document is not null; }

        private object FileLock(string path)
        {
            lock (_sync)
            {
                if (!_fileLocks.TryGetValue(path, out object? gate)) _fileLocks[path] = gate = new object();
                return gate;
            }
        }

        /// <summary>The block's or note's text as it was indexed; null when the file cannot be read (reported in full) or the search
        /// was closed. Safe on several threads at once.</summary>
        public string? ReadText(string path, int block, int noteIndex, out string label)
        {
            label = "";
            lock (FileLock(path)) return ReadTextLocked(path, block, noteIndex, out label);
        }

        /// <summary>Each block's TOC path: the document's headings over it, from the top level down (empty = none). FAST: the
        /// headings come from the file's kept FastDocView index (read once with it), no text is read. Null when the file cannot be
        /// read now (reported in full).</summary>
        public string[][]? TocPaths(string path, IReadOnlyList<int> blocks)
        {
            lock (FileLock(path))
            {
                lock (_sync) if (_disposed) return null;
                IWordWindowedDocument? document = Get(path);
                if (document is null) return null;
                IReadOnlyList<WordDocumentHeading> headings = document.Headings;
                var paths = new string[blocks.Count][];
                // one walk over the headings for all the blocks, taken in block order
                int[] order = Enumerable.Range(0, blocks.Count).OrderBy(i => blocks[i]).ToArray();
                var chain = new List<WordDocumentHeading>();
                int next = 0;
                foreach (int i in order)
                {
                    for (; next < headings.Count && headings[next].BlockIndex <= blocks[i]; next++)
                    {
                        WordDocumentHeading heading = headings[next];
                        while (chain.Count > 0 && chain[^1].Level >= heading.Level) chain.RemoveAt(chain.Count - 1);
                        chain.Add(heading);
                    }
                    paths[i] = chain.Select(h => h.Text.Trim()).Where(t => t.Length > 0).ToArray();
                }
                return paths;
            }
        }

        /// <summary>The texts of blocks <paramref name="from"/> .. (at most <paramref name="count"/>), as indexed, and the document's
        /// block count (its kept index is complete). Null when the file cannot be read now (reported in full).</summary>
        public (string[] Texts, int BlockCount)? Blocks(string path, int from, int count)
        {
            lock (FileLock(path))
            {
                lock (_sync) if (_disposed) return null;
                IWordWindowedDocument? document = Get(path);
                if (document is null) return null;
                try { return (UserSpaceFolderIndexFastDocViewText.ReadBlockRange(document, from, count), document.KnownBlockCount); }
                catch (Exception exception) when (exception is not OperationCanceledException)
                {
                    HandledErrorLog.Report($"Folder index: could not read blocks {from}+{count} of {path}", exception);
                    return null;
                }
            }
        }

        private string? ReadTextLocked(string path, int block, int noteIndex, out string label)
        {
            label = "";
            lock (_sync) if (_disposed) return null;
            IWordWindowedDocument? document = Get(path);
            if (document is null) return null;
            try
            {
                if (noteIndex < 0) return UserSpaceFolderIndexFastDocViewText.ReadBlock(document, block);
                if (UserSpaceFolderIndexFastDocViewText.ReadNote(document, noteIndex) is not { } note) return null;
                label = note.Label;
                return note.Text;
            }
            catch (Exception exception) when (exception is not OperationCanceledException)
            {
                HandledErrorLog.Report($"Folder index search: could not read the text of {path} (block {block}, note {noteIndex})", exception);
                return null;
            }
        }

        private IWordWindowedDocument? Get(string path)
        {
            lock (_sync)
            {
                if (_open.TryGetValue(path, out IWordWindowedDocument? known))
                {
                    _order.Remove(path);
                    _order.AddFirst(path);
                    return known;
                }
            }
            IWordWindowedDocument? document = null;
            UserSpaceFolderIndexEntry? owner = entries.Where(e => UserSpaceFolderIndexPaths.IsSameOrUnder(path, e.Folder)).MaxBy(e => e.Folder.Length);
            if (owner is not null && !IsAsIndexed(owner, path)) owner = null;   // changed since its pass (queued): its hits are unreadable
            bool failed = false;
            if (owner is not null)
            {
                try
                {
                    document = UserSpaceFolderIndexFastDocViewText.OpenWithKeptIndex(path,
                        UserSpaceFolderIndexPaths.FastDocViewSidecarDirectory(owner.Directory, path), CancellationToken.None);
                }
                catch (Exception exception) when (exception is not OperationCanceledException)
                {
                    HandledErrorLog.Report($"Folder index search: could not open {path} for its snippets", exception);
                    failed = true;
                }
            }
            lock (_sync)
            {
                if (_disposed)
                {
                    // closed while it opened: not kept (Dispose has passed this file already)
                    document?.Dispose();
                    return null;
                }
                if (failed && !rememberFailedOpens) return null;
                _open[path] = document;   // a failed open is remembered too (unless asked not to): the file's other hits are not tried again
                _order.AddFirst(path);
            }
            return document;
        }

        /// <summary>Closes the least recently used documents past the few kept; one being read now is left for a later trim.</summary>
        public void Trim()
        {
            List<string> oldest;
            lock (_sync) oldest = _order.Skip(OpenDocumentsKept).ToList();
            foreach (string path in oldest)
            {
                object gate = FileLock(path);
                if (!Monitor.TryEnter(gate)) continue;
                try
                {
                    IWordWindowedDocument? closing = null;
                    lock (_sync)
                    {
                        if (_open.Remove(path, out closing)) _order.Remove(path);
                    }
                    closing?.Dispose();
                }
                finally { Monitor.Exit(gate); }
            }
        }

        /// <summary>True when the file on disk is the one its folder index read (same stamp as its last pass): its indexed word
        /// positions still number its words.</summary>
        public bool IsFileAsIndexed(string path)
        {
            UserSpaceFolderIndexEntry? owner = entries.Where(e => UserSpaceFolderIndexPaths.IsSameOrUnder(path, e.Folder)).MaxBy(e => e.Folder.Length);
            return owner is not null && IsAsIndexed(owner, path);
        }

        /// <summary>True when the file is another one than its folder index read, or was deleted. False when that cannot be told: no
        /// index holds it, or its folder cannot be reached (a drive that is not connected).</summary>
        public bool IsFileChanged(string path)
        {
            UserSpaceFolderIndexEntry? owner = entries.Where(e => UserSpaceFolderIndexPaths.IsSameOrUnder(path, e.Folder)).MaxBy(e => e.Folder.Length);
            return owner is not null && !IsAsIndexed(owner, path, orOlderPdfText: true) && (File.Exists(path) || Directory.Exists(owner.Folder));
        }

        /// <summary>True when the file on disk is the one the index read (same stamp as its last pass).</summary>
        /// <param name="orOlderPdfText">Also a PDF that did not change but waits to be read again (<see cref="UserSpaceFolderIndexPass.IsPdfOfOlderText"/>).</param>
        private bool IsAsIndexed(UserSpaceFolderIndexEntry owner, string path, bool orOlderPdfText = false)
        {
            Dictionary<string, string>? stamps;
            lock (_stamps)
            {
                if (!_stamps.TryGetValue(owner.Directory, out stamps))
                {
                    stamps = new Dictionary<string, string>(StringComparer.Ordinal);
                    foreach (UserDocumentInfo document in owner.Engine.Documents()) stamps[document.Path] = document.Stamp;
                    _stamps[owner.Directory] = stamps;
                }
            }
            var file = new FileInfo(path);
            return file.Exists && stamps.TryGetValue(UserSpaceFolderIndexPaths.EngineForm(path), out string? stamp)
                && (stamp == UserSpaceFolderIndexPass.StampOf(file) || orOlderPdfText && UserSpaceFolderIndexPass.IsPdfOfOlderText(file, stamp));
        }

        /// <summary>Closes every document, each once its read in progress ends; later reads get null.</summary>
        public void Dispose()
        {
            List<string> paths;
            lock (_sync)
            {
                if (_disposed) return;
                _disposed = true;
                paths = _open.Keys.ToList();
            }
            foreach (string path in paths)
            {
                lock (FileLock(path))
                {
                    IWordWindowedDocument? closing;
                    lock (_sync) _open.Remove(path, out closing);
                    closing?.Dispose();
                }
            }
            lock (_sync) _order.Clear();
        }
    }
}
