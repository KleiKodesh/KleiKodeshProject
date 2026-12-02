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
    private const int HitsPerPage = 256;
    private const int PullWaitMs = 250;
    private const int OpenDocumentsKept = 16;

    internal static async Task RunAsync(IReadOnlyList<UserSpaceFolderIndexEntry> entries, IReadOnlyList<string> pathPrefixes,
        UserSpaceFolderIndexSearchOptions request, List<string> notIndexedFolders,
        Func<UserSpaceFolderIndexSearchFrame, Task> emit, CancellationToken token)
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
        using var documents = new OpenDocuments(entries, token);
        using SearchSession session = set.Index.SearchStreaming(options, token);
        List<string> notices = session.GetInfo().Notices.ToList();
        bool firstFrame = true;
        long offset = 0, delivered = 0;
        while (true)
        {
            token.ThrowIfCancellationRequested();
            bool complete = session.Pull(offset + HitsPerPage, PullWaitMs);
            PlacedHit[] hits = session.GetHits(offset, HitsPerPage);
            if (hits.Length == 0)
            {
                if (complete) break;
                continue;
            }
            long firstHitIndex = offset;
            offset += hits.Length;
            (List<(string Path, UserSpaceFolderTextSearchPreview Hit)> located, int unreadable) = Locate(set, session, documents, hits, firstHitIndex);
            delivered += located.Count;
            var frame = new UserSpaceFolderIndexSearchFrame
            {
                Chunks = UserSpaceFolderTextSearchChunk.PackAll(located, withIndexColumns: true),
                HitsDelivered = delivered,
                HitCount = session.HitCount,
                UnreadableHits = unreadable,
            };
            if (firstFrame) { frame.NotIndexedFolders = notIndexedFolders; frame.Notices = notices; firstFrame = false; }
            await emit(frame).ConfigureAwait(false);
        }
        var last = new UserSpaceFolderIndexSearchFrame { HitsDelivered = delivered, HitCount = session.HitCount, Done = true };
        if (firstFrame) { last.NotIndexedFolders = notIndexedFolders; last.Notices = notices; }
        await emit(last).ConfigureAwait(false);
    }

    /// <summary>The snippets of one page of hits; a hit whose text cannot be read now (file gone, changed since its last pass,
    /// unreadable) is dropped and counted.</summary>
    private static (List<(string, UserSpaceFolderTextSearchPreview)> Located, int Unreadable) Locate(SeforimUserIndexSet set, SearchSession session,
        OpenDocuments documents, PlacedHit[] hits, long firstHitIndex)
    {
        var ids = hits.Select(h => h.LineId).ToList();
        IReadOnlyList<UserLineSource?> sources = set.LineSources(ids);
        IReadOnlyList<string?> storedTexts = sources.Any(s => s is { Stored: true }) ? set.LineTexts(ids) : new string?[ids.Count];
        var lines = new List<HitLines>(hits.Length);
        var places = new List<(string Path, UserSpaceFolderTextSearchPreview Hit, string Text)>(hits.Length);
        int unreadable = 0;
        for (int i = 0; i < hits.Length; i++)
        {
            UserLineSource? source = sources[i];
            if (source is null) { unreadable++; continue; }
            string path = UserSpaceFolderIndexPaths.WindowsForm(source.Path);
            var hit = new UserSpaceFolderTextSearchPreview { Relevance = hits[i].Score };
            string? text;
            if (source.Stored)
            {
                text = storedTexts[i];
                hit.IsPdfPage = true;
                hit.BlockIndex = (int)source.Locator;
            }
            else
            {
                (int block, int noteIndex, bool isEndnote) = UserSpaceFolderIndexLocator.Decode(source.Locator);
                hit.BlockIndex = block;
                hit.NoteIndex = noteIndex;
                text = documents.ReadText(path, block, noteIndex, out string label);
                if (noteIndex >= 0) { hit.IsNote = true; hit.IsEndnote = isEndnote; hit.NoteLabel = label; }
            }
            if (string.IsNullOrEmpty(text)) { unreadable++; continue; }
            lines.Add(new HitLines(firstHitIndex + i, new[] { (hits[i].LineId, text) }));
            places.Add((path, hit, text));
        }
        Snippet?[] snippets = session.LocateLines(lines);
        var located = new List<(string, UserSpaceFolderTextSearchPreview)>(places.Count);
        for (int i = 0; i < places.Count; i++)
        {
            // no snippet: the text read back no longer holds the hit (the file changed since its last pass) or does not pass the snippet rules
            if (snippets[i] is not { } snippet) { unreadable++; continue; }
            (string path, UserSpaceFolderTextSearchPreview hit, string text) = places[i];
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
            located.Add((path, hit));
        }
        return (located, unreadable);
    }

    /// <summary>The FastDocView documents a search reads its snippet texts from, opened with the sidecar kept in their folder
    /// index's directory; the last few stay open (hits of one file usually come together), all closed with the search.</summary>
    private sealed class OpenDocuments(IReadOnlyList<UserSpaceFolderIndexEntry> entries, CancellationToken token) : IDisposable
    {
        private readonly Dictionary<string, IWordWindowedDocument?> _open = new(StringComparer.OrdinalIgnoreCase);
        private readonly LinkedList<string> _order = new();
        /// <summary>Per folder index (by directory): the stamp each file was indexed at, read once per search when first needed.</summary>
        private readonly Dictionary<string, Dictionary<string, string>> _stamps = new(StringComparer.OrdinalIgnoreCase);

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
            if (_open.TryGetValue(path, out IWordWindowedDocument? known))
            {
                _order.Remove(path);
                _order.AddFirst(path);
                return known;
            }
            IWordWindowedDocument? document = null;
            UserSpaceFolderIndexEntry? owner = entries.Where(e => UserSpaceFolderIndexPaths.IsSameOrUnder(path, e.Folder)).MaxBy(e => e.Folder.Length);
            if (owner is not null && !IsAsIndexed(owner, path)) owner = null;   // changed since its pass (queued): its hits are unreadable
            if (owner is not null)
            {
                try
                {
                    document = UserSpaceFolderIndexFastDocViewText.OpenWithKeptIndex(path,
                        UserSpaceFolderIndexPaths.FastDocViewSidecarDirectory(owner.Directory, path), token);
                }
                catch (Exception exception) when (exception is not OperationCanceledException)
                {
                    HandledErrorLog.Report($"Folder index search: could not open {path} for its snippets", exception);
                }
            }
            _open[path] = document;   // a failed open is remembered too: the file's other hits are not tried again
            _order.AddFirst(path);
            while (_order.Count > OpenDocumentsKept)
            {
                string oldest = _order.Last!.Value;
                _order.RemoveLast();
                if (_open.Remove(oldest, out IWordWindowedDocument? closing)) closing?.Dispose();
            }
            return document;
        }

        /// <summary>True when the file on disk is the one the index read (same stamp as its last pass).</summary>
        private bool IsAsIndexed(UserSpaceFolderIndexEntry owner, string path)
        {
            if (!_stamps.TryGetValue(owner.Directory, out Dictionary<string, string>? stamps))
            {
                stamps = new Dictionary<string, string>(StringComparer.Ordinal);
                foreach (UserDocumentInfo document in owner.Engine.Index.Documents()) stamps[document.Path] = document.Stamp;
                _stamps[owner.Directory] = stamps;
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
