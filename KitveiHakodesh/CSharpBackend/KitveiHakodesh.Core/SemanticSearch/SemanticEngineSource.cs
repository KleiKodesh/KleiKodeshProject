using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using KitveiHakodesh.Search.Semantic;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// The one place that picks the semantic source of a search, each time it opens (used by
/// <see cref="SemanticSearchLibrary.Search"/>, so by the meaning tab and combined search alike): a vector set in the
/// engine's keyed format (Otzaria's current format) when one is there for the library - ours beside the app
/// (<see cref="SemanticFolderInstall.TargetDir"/>) or Otzaria's own folder, read in place (tandem) - searched with the
/// engine's <see cref="SemanticEngine"/>; otherwise (null here) the pack searcher the app uses today. When Otzaria
/// switches its folder to the keyed format, the next search follows it; nothing for the user to do. Thread-safe.
/// </summary>
internal sealed class SemanticEngineSource : IDisposable
{
    private readonly object _lock = new();
    private SemanticEngine? _engine;
    private string _stamp = "";
    private string _failedStamp = ""; // a set that did not open is not tried again until it changes

    /// <summary>Set while an install writes our folder: it is not opened until the install ends.</summary>
    public volatile bool OwnFolderInstalling;

    /// <summary>The keyed set for <paramref name="dbPath"/>: ours, else Otzaria's in place; null when neither is there.</summary>
    public string? Find(string dbPath)
    {
        string own = SemanticFolderInstall.TargetDir;
        if (!OwnFolderInstalling && IsKeyed(own)) return own;
        if (SemanticSearchLibrary.IsOtzariaLibrary(dbPath))
        {
            string otzaria = OtzariaSemanticPack.VectorsDir(dbPath);
            if (IsKeyed(otzaria)) return otzaria;
        }
        return null;
    }

    /// <summary>A keyed set is in <paramref name="dir"/> (a missing or empty folder is not asked of the engine).</summary>
    private static bool IsKeyed(string dir) =>
        Directory.Exists(dir) && Directory.EnumerateFileSystemEntries(dir).Any() && SemanticFolderInstall.SafeFormat(dir) == "keyed";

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
            // The engine names a line by its book and its index there: the library's line ids, in rank order.
            var anchors = new List<(int BookId, int LineIndex)>(found.Hits.Count);
            foreach (var h in found.Hits)
                if (h.BookId is >= 0 and <= int.MaxValue && h.LineIndex is >= 0 and <= int.MaxValue)
                    anchors.Add(((int)h.BookId, (int)h.LineIndex));
            var placed = anchors.Count == 0 ? new Dictionary<(int, int), long>() : new SeforimDbQueries(dbPath).ReadLineIdsAtAnchors(anchors);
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

    /// <summary>Opens the set and embeds one query, so the first search does not wait for the model.</summary>
    public void Warm(string dbPath)
    {
        lock (_lock)
        {
            try { Open(dbPath)?.Search("warm", k: 1); }
            catch (SemanticSearchException) { } // the search reports it
        }
    }

    /// <summary>Lets the set's files go (an install replaces them); the next search opens it again.</summary>
    public void Close()
    {
        lock (_lock) { _engine?.Dispose(); _engine = null; _stamp = ""; }
    }

    /// <summary>The open engine for the library's keyed set (opened again when the set changes); null when none.</summary>
    private SemanticEngine? Open(string dbPath)
    {
        string? dir = Find(dbPath);
        if (dir == null) { Close(); return null; }
        string stamp;
        try { stamp = dir + "|" + SemanticEngine.CoveredBooksStamp(dir); }
        catch (SemanticSearchException) { return null; }
        if (_engine != null && _stamp == stamp) return _engine;
        if (_failedStamp == stamp) return null;
        Close();
        try
        {
            _engine = SemanticEngine.Open(dir, AppFileLocator.FindFile("onnxruntime.dll"));
            _stamp = stamp;
            return _engine;
        }
        catch (SemanticSearchException)
        {
            _failedStamp = stamp;
            return null;
        }
    }

    public void Dispose() => Close();
}
