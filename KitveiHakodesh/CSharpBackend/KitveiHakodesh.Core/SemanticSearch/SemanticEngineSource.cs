using System.Globalization;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using KitveiHakodesh.Search.Semantic;
using KitveiHakodesh.Semantic.ChunkKeys;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// The one place that picks the semantic source of a search, each time it opens (used by
/// <see cref="SemanticSearchLibrary.Search"/>, so by the meaning tab and combined search alike): a vector set in the
/// engine's keyed format (Otzaria's current format) when one is there for an Otzaria library - ours beside the app
/// (<see cref="SemanticVectorsInstall.TargetDir"/>) or Otzaria's own folder, read in place (tandem) - searched with the
/// engine's <see cref="SemanticEngine"/>; otherwise (null here) the pack searcher the app uses today. A Pardes or Zayit
/// library is never searched with it: the set names a line by its book and place in Otzaria's library. When Otzaria
/// switches its folder to the keyed format, the next search follows it; nothing for the user to do. A set of another
/// version than the library opens no wrong line: <see cref="PlaceMoved"/>. Thread-safe.
/// </summary>
internal sealed class SemanticEngineSource : IDisposable
{
    private readonly object _lock = new();
    private SemanticEngine? _engine;
    private string _stamp = "";
    private string _dir = "";
    // Sets that did not open, by their folder: the stamp each had then. Not tried again until it changes.
    private readonly Dictionary<string, string> _failed = new(StringComparer.OrdinalIgnoreCase);
    private int _held; // > 0: our set is being removed, and nothing is opened

    /// <summary>The keyed sets for <paramref name="dbPath"/>, the best first: ours, then Otzaria's in place - Otzaria's first
    /// when it alone is of the library's own version; none for a library that is not Otzaria's. The first that opens serves.</summary>
    public string[] Find(string dbPath)
    {
        if (!SemanticSearchLibrary.IsOtzariaLibrary(dbPath)) return [];
        string own = SemanticVectorsInstall.TargetDir, otzaria = OtzariaSemanticPack.VectorsDir(dbPath);
        bool ours = IsKeyed(own), theirs = IsKeyed(otzaria);
        if (!ours || !theirs) return ours ? [own] : theirs ? [otzaria] : [];
        long library = OtzariaSemanticPack.LibraryVersion(dbPath);
        return VersionOf(own) != library && VersionOf(otzaria) == library ? [otzaria, own] : [own, otzaria];
    }

    private static long VersionOf(string dir)
    {
        try { return SemanticEngine.VectorsInfo(dir)?.LibraryVersion ?? 0; }
        catch (SemanticSearchException) { return 0; }
    }

    /// <summary>The keyed set that serves <paramref name="dbPath"/>, as the tab shows a pack; null when none opens.</summary>
    public SemanticPackStatus? Status(string dbPath)
    {
        if (dbPath.Length == 0 || !File.Exists(dbPath)) return null;
        lock (_lock)
        {
            var engine = Open(dbPath);
            if (engine == null) return null;
            SemanticInfo info;
            try { info = engine.Info; }
            catch (SemanticSearchException e)
            {
                HandledErrorLog.Report("semantic vectors: the open set's details", e);
                return null;
            }
            long library = OtzariaSemanticPack.LibraryVersion(dbPath);
            bool own = string.Equals(_dir, SemanticVectorsInstall.TargetDir, StringComparison.OrdinalIgnoreCase);
            return new SemanticPackStatus
            {
                Kind = OtzariaSemanticPack.Kind, Source = own ? "app" : "library", IndexDir = _dir, ModelDir = Path.Combine(_dir, "models"),
                Installed = true, InstalledByApp = own, Fits = true, SameRelease = info.LibraryVersion == library,
                PackLibrary = "v" + info.LibraryVersion.ToString(CultureInfo.InvariantCulture),
                DbLibrary = "v" + library.ToString(CultureInfo.InvariantCulture),
                Pack = (int)info.LibraryVersion, ModelId = info.ModelFamily, Vectors = info.SlotsLive, Bytes = info.BytesOnDisk,
            };
        }
    }

    /// <summary>A keyed set is in <paramref name="dir"/> (a missing or empty folder is not asked of the engine).</summary>
    private static bool IsKeyed(string dir)
    {
        try { return Directory.Exists(dir) && Directory.EnumerateFileSystemEntries(dir).Any() && SemanticVectorsInstall.SafeFormat(dir) == "keyed"; }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return false; } // no access, or going away right now
    }

    /// <summary>Our folder holds a set that does not open or does not read: it is to be repaired, also while Otzaria's
    /// serves in its place.</summary>
    public bool OursIsBroken()
    {
        string own = SemanticVectorsInstall.TargetDir;
        string? format = SemanticVectorsInstall.SafeFormat(own);
        if (format != "keyed") return format != null;
        lock (_lock) return _failed.TryGetValue(own, out string? failed) && failed == StampOf(own);
    }

    /// <summary>True when a keyed set serves <paramref name="dbPath"/> (it opens).</summary>
    public bool Serves(string dbPath)
    {
        if (dbPath.Length == 0 || !File.Exists(dbPath)) return false;
        lock (_lock) return Open(dbPath) != null;
    }

    /// <summary>The search on the keyed set, in the app's result shape; null when no keyed set serves the library (the
    /// caller searches its pack).</summary>
    public SemanticSearchResult? Search(string dbPath, SemanticSearchRequest request)
    {
        if (dbPath.Length == 0 || !File.Exists(dbPath)) return null;
        lock (_lock)
        {
            var engine = Open(dbPath);
            if (engine == null) return null;
            var result = new SemanticSearchResult { Ready = true };
            string query = request.Query.Trim();
            if (query.Length == 0) return result;
            SemanticResult found;
            try { found = engine.Search(query, k: request.Count > 0 ? request.Count : 150, books: request.BookIds); }
            catch (SemanticSearchException e) { return new SemanticSearchResult { Ready = false, Error = e.Message }; }
            result.SearchMs = found.LatencyMs;
            // The engine names a line by its book and its index there, in the library version the set was built for: the
            // library's line ids, in rank order.
            var anchors = new List<(int BookId, int LineIndex)>(found.Hits.Count);
            foreach (var h in found.Hits)
                if (h.BookId is >= 0 and <= int.MaxValue && h.LineIndex is >= 0 and <= int.MaxValue)
                    anchors.Add(((int)h.BookId, (int)h.LineIndex));
            Dictionary<(int BookId, int LineIndex), long> placed;
            try
            {
                placed = anchors.Count == 0 ? new()
                    : engine.LibraryVersion == OtzariaSemanticPack.LibraryVersion(dbPath) ? new SeforimDbQueries(dbPath).ReadLineIdsAtAnchors(anchors)
                    : PlaceMoved(engine, dbPath, anchors);
            }
            catch (SemanticSearchException e) { return new SemanticSearchResult { Ready = false, Error = e.Message }; }
            var ids = new List<long>(found.Hits.Count);
            var seen = new HashSet<long>();
            foreach (var h in found.Hits)
            {
                if (!placed.TryGetValue(((int)h.BookId, (int)h.LineIndex), out long lineId) || !seen.Add(lineId)) continue;
                ids.Add(lineId);
                result.Results.Add(new FtsHit { LineId = lineId, BookId = h.BookId, Score = (int)Math.Round(h.Score * 1_000_000) });
                result.Scores.Add((float)h.Score);
            }
            if (ids.Count == 0) return result;
            using (var corpus = new SeforimDbFtsCorpus(dbPath, includeNotes: false))
                result.SnippetTexts = corpus.FetchSnippetTexts(ids, Array.Empty<long>());
            var lengths = new Dictionary<long, int>(result.SnippetTexts.Count);
            foreach (var t in result.SnippetTexts) lengths[t.LineId] = t.Text.Length;
            foreach (var h in result.Results) h.SnippetEnd = lengths.TryGetValue(h.LineId, out int n) ? n : 0;
            return result;
        }
    }

    /// <summary>
    /// The library's lines for places of a set of another library version: the line that holds the very text the set's line
    /// was built from (<see cref="SemanticEngine.Relocate"/>), and no entry for a line whose text is gone or changed.
    /// First each line's own place alone (one row read); only the books of the lines not found there are read whole, as a
    /// line may have moved anywhere in its book. The work follows the hits, never the library.
    /// </summary>
    internal static Dictionary<(int BookId, int LineIndex), long> PlaceMoved(SemanticEngine engine, string dbPath,
        IReadOnlyList<(int BookId, int LineIndex)> anchors)
    {
        var placed = new Dictionary<(int BookId, int LineIndex), long>();
        using var corpus = new SeforimDbFtsCorpus(dbPath, scanTuning: false);
        foreach (var book in anchors.Distinct().GroupBy(a => a.BookId, a => a.LineIndex))
        {
            var moved = new List<long>();
            foreach (int line in book)
            {
                var own = corpus.ChunkKeyRowsOfBook(book.Key, line, 1);
                if (own.Count == 1 && Relocate(engine, book.Key, new long[] { line }, own, _ => 0)[0] is 0) placed[(book.Key, line)] = own[0].LineId;
                else moved.Add(line);
            }
            if (moved.Count == 0) continue;
            var rows = corpus.ChunkKeyRowsOfBook(book.Key, 0, -1);
            if (rows.Count == 0) continue;
            var at = Relocate(engine, book.Key, moved, rows, n => n.LineIndex);
            for (int i = 0; i < moved.Count; i++)
                if (at[i] is { } row && row < rows.Count) placed[(book.Key, (int)moved[i])] = rows[(int)row].LineId;
        }
        return placed;
    }

    private static List<long?> Relocate(SemanticEngine engine, long bookId, IReadOnlyList<long> lines, List<ChunkKeyRow> rows,
        Func<ChunkKeyNote, long> lineOf) =>
        engine.Relocate(bookId, lines, rows.Select(r => System.Text.Encoding.UTF8.GetString(r.Content)).ToList(),
            rows.SelectMany(r => r.Notes).Select(n => new Dictionary<string, object?>
            {
                ["line_index"] = lineOf(n), ["char_pos"] = n.CharPos, ["has_marker"] = n.HasMarker, ["body"] = n.Body,
            }).ToList());

    /// <summary>Opens the set and embeds one query, so the first search does not wait for the model.</summary>
    public void Warm(string dbPath)
    {
        lock (_lock)
        {
            try { Open(dbPath)?.Search("warm", k: 1); }
            catch (SemanticSearchException) { } // the search reports it
        }
    }

    /// <summary>Lets the set's files go (it was updated, repaired or is being removed); the next search opens what is there,
    /// also a set that did not open before.</summary>
    public void Close()
    {
        lock (_lock) { CloseEngine(); _failed.Clear(); }
    }

    /// <summary>Lets the set's files go and opens none until it is disposed (our set is being deleted).</summary>
    public IDisposable Hold()
    {
        lock (_lock) { CloseEngine(); _failed.Clear(); _held++; }
        return new Held(this);
    }

    private sealed class Held(SemanticEngineSource source) : IDisposable
    {
        public void Dispose() { lock (source._lock) source._held--; }
    }

    private void CloseEngine() { _engine?.Dispose(); _engine = null; _stamp = ""; _dir = ""; }

    /// <summary>What <paramref name="dir"/>'s set is now ("" while it cannot be told).</summary>
    private static string StampOf(string dir)
    {
        try { return dir + "|" + SemanticEngine.CoveredBooksStamp(dir); }
        catch (SemanticSearchException) { return ""; }
    }

    /// <summary>The open engine for the library's keyed set (opened again when the set changes): the first of
    /// <see cref="Find"/> that opens; null when none does.</summary>
    private SemanticEngine? Open(string dbPath)
    {
        if (_held > 0) return null;
        foreach (string dir in Find(dbPath))
        {
            string stamp = StampOf(dir);
            if (_engine != null && stamp.Length > 0 && _stamp == stamp) return _engine;
            if (_failed.TryGetValue(dir, out string? failed) && failed == stamp) continue;
            if (stamp.Length == 0) { _failed[dir] = stamp; continue; }
            CloseEngine();
            try
            {
                _engine = SemanticEngine.Open(dir, AppFileLocator.FindFile("onnxruntime.dll"));
                _stamp = stamp;
                _dir = dir;
                return _engine;
            }
            catch (SemanticSearchException e)
            {
                _failed[dir] = stamp;
                HandledErrorLog.Report("semantic vectors: the set in " + dir + " does not open", e);
            }
        }
        CloseEngine();
        return null;
    }

    public void Dispose() => Close();
}
