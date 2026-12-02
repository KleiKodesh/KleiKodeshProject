using KitveiHakodesh.Core.Common;
using global::FastDocView;
using SeforimSearch.Engine;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// One search over several folder indexes as ONE engine search (a <see cref="SeforimUserIndexSet"/>: the union of their segments,
/// so every count, cap and BM25 statistic is global), filtered to the requested folders by path prefix. Hits stream in the
/// engine's order as they are decided; each page of hits gets its snippets located and goes out packed as the no-index folder
/// search packs its hits (<see cref="UserSpaceFolderTextSearchChunk"/>), so the page reuses its results list.
/// <para>Texts for the snippets: a PDF's pages are stored in the index (<see cref="SeforimUserIndexSet.LineTexts"/>); a FastDocView
/// file's blocks and notes are not, so they are read back by locator through FastDocView's random-access index (the sidecar kept in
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
    /// <summary>The first frame carries the snippets of its first hits (about a screen) when the search is that young; every other
    /// hit goes out pending (path and relevance) and its snippet is read when its row is shown (<see cref="Snippets"/>).</summary>
    private const int SeedHits = 0;
    private const int SeedBudgetMs = 120;
    private const int OpenDocumentsKept = 64;

    /// <summary>The search the page shows: kept after its stream ends, so the rows the page scrolls to get their snippets from it.
    /// Every call on its session is under <see cref="Lock"/> (a session is not thread-safe).</summary>
    internal sealed class Live : IDisposable
    {
        private static long _nextId;
        public long Id { get; } = Interlocked.Increment(ref _nextId);
        public object Lock { get; } = new();
        public required SeforimUserIndexSet Set { get; init; }
        public required SearchSession Session { get; init; }
        public required OpenDocuments Documents { get; init; }
        /// <summary>Each document's path by its book id, over every index of the set (read once).</summary>
        public required Dictionary<long, string> PathOfBook { get; init; }
        /// <summary>Read under <see cref="Lock"/>.</summary>
        public bool Disposed { get; private set; }

        public static Live Open(IReadOnlyList<UserSpaceFolderIndexEntry> entries, IReadOnlyList<string> pathPrefixes,
            UserSpaceFolderIndexSearchOptions request, CancellationToken token)
        {
            var set = new SeforimUserIndexSet(entries.Select(e => e.Engine).ToList());
            var options = new SearchOptions(request.Query ?? "")
            {
                PathPrefixes = pathPrefixes,
                MaxWordDistance = request.MaxWordDistance,
                RequireOrdered = request.RequireOrdered,
                ContextWords = request.ContextWords ?? 8,
                WithScores = true,   // each hit's global BM25: the page's "best match" order
            };
            var pathOfBook = new Dictionary<long, string>();
            foreach (UserDocumentInfo document in set.Documents()) pathOfBook[document.BookId] = UserSpaceFolderIndexPaths.WindowsForm(document.Path);
            var documents = new OpenDocuments(entries);
            SearchSession session;
            try { session = set.Index.SearchStreaming(options, token); }
            catch { documents.Dispose(); throw; }
            return new Live { Set = set, Session = session, Documents = documents, PathOfBook = pathOfBook };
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

    /// <summary>Streams the live search's hits: path and relevance per hit as soon as the engine decides it; the first frame also
    /// carries the first hits' snippets.</summary>
    internal static async Task RunAsync(Live live, List<string> notIndexedFolders, Func<UserSpaceFolderIndexSearchFrame, Task> emit, CancellationToken token)
    {
        var clock = System.Diagnostics.Stopwatch.StartNew();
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
                if (live.Disposed) return;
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
            var located = new List<(string, UserSpaceFolderTextSearchPreview)>(hits.Length);
            int seeded = 0;
            if (firstHitIndex < SeedHits && clock.ElapsedMilliseconds < SeedBudgetMs)
            {
                seeded = (int)Math.Min(hits.Length, SeedHits - firstHitIndex);
                long[] indexes = Enumerable.Range(0, seeded).Select(i => firstHitIndex + i).ToArray();
                lock (live.Lock)
                {
                    if (live.Disposed) return;
                    (List<(string, UserSpaceFolderTextSearchPreview)> seededHits, int dropped) = Locate(live, hits[..seeded], indexes);
                    located.AddRange(seededHits);
                    unreadable += dropped;
                }
            }
            for (int i = seeded; i < hits.Length; i++) located.Add(PendingHit(live, hits[i]));
            var frame = new UserSpaceFolderIndexSearchFrame
            {
                Chunks = UserSpaceFolderTextSearchChunk.PackAll(located, withIndexColumns: true),
                HitsDelivered = offset,
                HitCount = offset,
                UnreadableHits = unreadable,
            };
            if (firstFrame) { frame.NotIndexedFolders = notIndexedFolders; frame.Notices = notices; frame.SearchId = live.Id; firstFrame = false; }
            await emit(frame).ConfigureAwait(false);
        }
        var last = new UserSpaceFolderIndexSearchFrame { HitsDelivered = offset, HitCount = offset, UnreadableHits = unreadable, Done = true };
        if (firstFrame) { last.NotIndexedFolders = notIndexedFolders; last.Notices = notices; last.SearchId = live.Id; }
        await emit(last).ConfigureAwait(false);
    }

    private static (string, UserSpaceFolderTextSearchPreview) PendingHit(Live live, PlacedHit hit)
    {
        live.PathOfBook.TryGetValue(hit.BookId, out string? path);
        return (path ?? "", new UserSpaceFolderTextSearchPreview { Relevance = hit.Score, LineId = hit.LineId, IsPending = true, BlockIndex = -1 });
    }

    /// <summary>The snippets of hits the page shows, by their place in the live search's order, packed in the order asked.
    /// Call under <see cref="Live.Lock"/>.</summary>
    internal static UserSpaceFolderTextSearchChunk Snippets(Live live, long[] hitIndexes, long[] lineIds)
    {
        var hits = new PlacedHit[hitIndexes.Length];
        for (int i = 0; i < hits.Length; i++) hits[i] = new PlacedHit(0, lineIds[i], 0);
        // a search opened again for a restored tab has pulled nothing yet: its hits up to the ones asked come first
        if (hitIndexes.Length > 0) live.Session.Pull(hitIndexes.Max() + 1);
        (List<(string, UserSpaceFolderTextSearchPreview)> located, _) = Locate(live, hits, hitIndexes);
        return located.Count == 0 ? new UserSpaceFolderTextSearchChunk() : UserSpaceFolderTextSearchChunk.PackAll(located, withIndexColumns: true)[0];
    }

    /// <summary>The snippets of hits, one entry per hit in order. A hit whose text cannot be read now (file gone, changed since its last
    /// pass, unreadable) keeps an empty text and is counted. Call under <see cref="Live.Lock"/>.</summary>
    private static (List<(string, UserSpaceFolderTextSearchPreview)> Located, int Unreadable) Locate(Live live, PlacedHit[] hits, long[] hitIndexes)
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
        for (int i = 0; i < hits.Length; i++)
        {
            UserLineSource? source = sources[i];
            var hit = new UserSpaceFolderTextSearchPreview { Relevance = hits[i].Score, LineId = hits[i].LineId };
            string path = source is null ? "" : UserSpaceFolderIndexPaths.WindowsForm(source.Path);
            result.Add((path, hit));
            if (source is null) continue;
            if (source.Stored)
            {
                texts[i] = storedTexts[i];
                hit.IsPdfPage = true;
                hit.BlockIndex = (int)source.Locator;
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
        for (int i = 0; i < hits.Length; i++)
        {
            if (result[i].Hit.IsNote) result[i].Hit.NoteLabel = labels[i] ?? "";
            if (string.IsNullOrEmpty(texts[i])) continue;
            lines.Add(new HitLines(hitIndexes[i], new[] { (hits[i].LineId, texts[i]!) }));
            slots.Add(i);
        }
        Snippet?[] snippets = lines.Count > 0 ? live.Session.LocateLines(lines) : Array.Empty<Snippet?>();
        int unreadable = hits.Length;
        for (int k = 0; k < slots.Count; k++)
        {
            // no snippet: the text read back no longer holds the hit (the file changed since its last pass) or does not pass the snippet rules
            if (snippets[k] is not { } snippet) continue;
            unreadable--;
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
        }
        return (result, unreadable);
    }

    /// <summary>The FastDocView documents a search reads its snippet texts from, opened with the sidecar kept in their folder
    /// index's directory; the last few stay open (rows near each other often share a file), all closed with the search.
    /// <see cref="ReadText"/> may run on several threads at once for DIFFERENT files; <see cref="Trim"/> runs between batches.</summary>
    internal sealed class OpenDocuments(IReadOnlyList<UserSpaceFolderIndexEntry> entries) : IDisposable
    {
        private readonly Dictionary<string, IWordWindowedDocument?> _open = new(StringComparer.OrdinalIgnoreCase);
        private readonly LinkedList<string> _order = new();
        /// <summary>Per folder index (by directory): the stamp each file was indexed at, read once per search when first needed.</summary>
        private readonly Dictionary<string, Dictionary<string, string>> _stamps = new(StringComparer.OrdinalIgnoreCase);
        private readonly object _sync = new();

        /// <summary>The block's or note's text as it was indexed; null when the file cannot be read (reported in full).</summary>
        public string? ReadText(string path, int block, int noteIndex, out string label)
        {
            label = "";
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
                }
            }
            lock (_sync)
            {
                _open[path] = document;   // a failed open is remembered too: the file's other hits are not tried again
                _order.AddFirst(path);
            }
            return document;
        }

        /// <summary>Closes the least recently used documents past the few kept. Not while <see cref="ReadText"/> runs.</summary>
        public void Trim()
        {
            lock (_sync)
            {
                while (_order.Count > OpenDocumentsKept)
                {
                    string oldest = _order.Last!.Value;
                    _order.RemoveLast();
                    if (_open.Remove(oldest, out IWordWindowedDocument? closing)) closing?.Dispose();
                }
            }
        }

        /// <summary>True when the file on disk is the one the index read (same stamp as its last pass).</summary>
        private bool IsAsIndexed(UserSpaceFolderIndexEntry owner, string path)
        {
            Dictionary<string, string>? stamps;
            lock (_stamps)
            {
                if (!_stamps.TryGetValue(owner.Directory, out stamps))
                {
                    stamps = new Dictionary<string, string>(StringComparer.Ordinal);
                    foreach (UserDocumentInfo document in owner.Engine.Index.Documents()) stamps[document.Path] = document.Stamp;
                    _stamps[owner.Directory] = stamps;
                }
            }
            var file = new FileInfo(path);
            return file.Exists && stamps.TryGetValue(UserSpaceFolderIndexPaths.EngineForm(path), out string? stamp)
                && stamp == UserSpaceFolderIndexPass.StampOf(file);
        }

        public void Dispose()
        {
            foreach (IWordWindowedDocument? document in _open.Values) document?.Dispose();
            _open.Clear();
            _order.Clear();
        }
    }
}
