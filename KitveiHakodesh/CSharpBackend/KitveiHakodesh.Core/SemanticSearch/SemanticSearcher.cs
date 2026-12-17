using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using MessagePack;
using SeforimSearch.Engine;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>Arguments of one semantic search.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticSearchRequest
{
    public string Query { get; set; } = "";
    /// <summary>The search filter's selection rules (as the full-text search's); null / empty = the whole library.</summary>
    public List<KitveiHakodesh.Core.SeforimDb.BookSelectionRule>? Selection { get; set; }
    /// <summary>The search bar's '@' books on top of the rules; null = no '@' filter.</summary>
    public List<int>? AtBookIds { get; set; }
    /// <summary>Resolved by the library from the two above (not sent by the page).</summary>
    [IgnoreMember] public long[]? BookIds { get; set; }
    /// <summary>Pardes's k (150).</summary>
    public int Count { get; set; } = 150;
}

/// <summary>A semantic search's answer: hits best first, in the full-text search's hit shape (the whole line is
/// the snippet, no marks), with every hit's text.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticSearchResult
{
    public bool Ready { get; set; }
    public string? Error { get; set; }
    public List<FtsHit> Results { get; set; } = new();
    public List<FtsSnippetText> SnippetTexts { get; set; } = new();
    /// <summary>Cosine-derived score per hit (Lucene's (1+cos)/2), same order as Results.</summary>
    public List<float> Scores { get; set; } = new();
    public double EmbedMs { get; set; }
    public double SearchMs { get; set; }
    /// <summary>Where the search spent its time (engine rounds, rows read, vectors), for the console.</summary>
    public string? Diagnostics { get; set; }
}

/// <summary>
/// Semantic search over one library: Pardes's model embeds the query, the engine walks Pardes's Lucene
/// vector index exactly as Lucene does (same hits as Pardes), the texts come from seforim.db.
/// Opened once per (db, pack) and kept; thread-safe.
/// </summary>
public sealed class SemanticSearcher : IDisposable
{
    private readonly VectorKnnIndex? _index;
    private readonly SemanticQueryEmbedder? _embedder;
    private readonly MeivinQueryEmbedder? _meivin;
    private readonly OtzariaSearch? _otzaria;
    private readonly string _dbPath;

    /// <summary>Otzaria's search through the full-text index (its chunk keys map the vectors to lines):
    /// the best k lines for the query vector within the books (null = all); null while the index is not ready.</summary>
    public delegate IReadOnlyList<OtzariaSemanticHit>? OtzariaSearch(float[] vector, int k, ICollection<long>? books);

    public SemanticPackStatus Pack { get; }

    private readonly object _leaseLock = new();
    private int _leases;
    private bool _retired;

    /// <summary>Takes a lease for one search; false once the searcher is retired.</summary>
    internal bool TryAcquire()
    {
        lock (_leaseLock)
        {
            if (_retired) return false;
            _leases++;
            return true;
        }
    }

    internal void Release()
    {
        bool dispose;
        lock (_leaseLock) dispose = --_leases == 0 && _retired;
        if (dispose) Dispose();
    }

    /// <summary>No new leases; disposed when the last running search ends (now when none runs).</summary>
    internal void Retire()
    {
        bool dispose;
        lock (_leaseLock)
        {
            if (_retired) return;
            _retired = true;
            dispose = _leases == 0;
        }
        if (dispose) Dispose();
    }

    private SemanticSearcher(SemanticPackStatus pack, string dbPath, VectorKnnIndex index, SemanticQueryEmbedder embedder)
    {
        Pack = pack;
        _dbPath = dbPath;
        _index = index;
        _embedder = embedder;
    }

    public string ModelAttribution => _embedder?.Attribution ?? OtzariaSemanticPack.Attribution;

    private SemanticSearcher(SemanticPackStatus pack, string dbPath, MeivinQueryEmbedder meivin, OtzariaSearch otzaria)
    {
        Pack = pack;
        _dbPath = dbPath;
        _meivin = meivin;
        _otzaria = otzaria;
    }

    /// <summary>Opens Otzaria's model for an Otzaria library; the vectors are searched through <paramref name="search"/>.</summary>
    public static SemanticSearcher OpenOtzaria(string dbPath, SemanticPackStatus pack, OtzariaSearch search)
    {
        if (!pack.Installed || !pack.Fits)
            throw new InvalidOperationException(pack.Problem ?? "Otzaria's vectors for this library are not installed");
        var model = OtzariaSemanticModel.All.First(m => m.FamilyId == pack.ModelId);
        return new SemanticSearcher(pack, dbPath, MeivinQueryEmbedder.Open(pack.ModelDir, model.GraphFileName), search);
    }

    /// <summary>Opens the pack's index and model for <paramref name="dbPath"/>. Throws when the pack does not fit.</summary>
    public static SemanticSearcher Open(string dbPath, SemanticPackStatus pack)
    {
        if (!pack.Installed || !pack.Fits)
            throw new InvalidOperationException(pack.Problem ?? "No semantic pack fits this library");
        var index = VectorKnnIndex.Open(pack.IndexDir, SemanticPackLocation.VectorFields,
            SemanticPackLocation.IdField, SemanticPackLocation.GroupField);
        try
        {
            return new SemanticSearcher(pack, dbPath, index, SemanticQueryEmbedder.Open(pack.ModelDir));
        }
        catch
        {
            index.Dispose();
            throw;
        }
    }

    /// <summary>Reads the index files once so the first search is instant (minutes on a cold disk; call in the background).</summary>
    public void Warm()
    {
        if (_meivin != null) { _meivin.Embed("warm"); return; }
        _index!.Prefetch();
        _embedder!.Embed("warm");
    }

    public SemanticSearchResult Search(SemanticSearchRequest request)
    {
        var result = new SemanticSearchResult { Ready = true };
        string query = request.Query.Trim();
        if (query.Length == 0) return result;
        var sw = System.Diagnostics.Stopwatch.StartNew();
        float[] vector;
        try { vector = _meivin != null ? _meivin.Embed(query) : _embedder!.Embed(query); }
        catch (ArgumentException) { return result; } // nothing is left of the query once cleaned (a lone maqaf)
        result.EmbedMs = sw.Elapsed.TotalMilliseconds;
        sw.Restart();
        int k = request.Count > 0 ? request.Count : 150;
        var ids = new List<long>();
        if (_otzaria != null)
        {
            var hits = _otzaria(vector, k, request.BookIds);
            if (hits == null) return new SemanticSearchResult { Ready = false, Error = "indexBuilding" };
            result.SearchMs = sw.Elapsed.TotalMilliseconds;
            result.Diagnostics = FtsLib.Index.FtsSeforimIndex.LastOtzariaSearchStats?.ToString();
            foreach (var hit in hits)
            {
                ids.Add(hit.LineId);
                result.Results.Add(new FtsHit { LineId = hit.LineId, BookId = hit.BookId, Score = (int)(hit.Score * 1_000_000) });
                result.Scores.Add((float)hit.Score);
            }
            return WithTexts(result, ids);
        }
        var options = new KnnOptions { K = k };
        if (request.BookIds is { Length: > 0 } books) options.Groups = books;
        KnnResult found = _index!.Search(vector, options);
        result.SearchMs = sw.Elapsed.TotalMilliseconds;

        foreach (var hit in found.Hits)
        {
            ids.Add(hit.Id);
            result.Results.Add(new FtsHit { LineId = hit.Id, BookId = hit.Group, Score = (int)(hit.Score * 1_000_000) });
            result.Scores.Add(hit.Score);
        }
        WithTexts(result, ids);
        return Pack.SameRelease ? result : WithoutMissingLines(result);
    }

    /// <summary>Vectors of another library release: lines this library no longer has are left out.</summary>
    private static SemanticSearchResult WithoutMissingLines(SemanticSearchResult result)
    {
        var there = new HashSet<long>(result.SnippetTexts.Select(t => t.LineId));
        for (int i = result.Results.Count - 1; i >= 0; i--)
            if (!there.Contains(result.Results[i].LineId)) { result.Results.RemoveAt(i); result.Scores.RemoveAt(i); }
        return result;
    }

    private SemanticSearchResult WithTexts(SemanticSearchResult result, List<long> ids)
    {
        using (var corpus = new SeforimDbFtsCorpus(_dbPath, includeNotes: false))
            result.SnippetTexts = corpus.FetchSnippetTexts(ids, Array.Empty<long>());
        var lengths = new Dictionary<long, int>(result.SnippetTexts.Count);
        foreach (var t in result.SnippetTexts) lengths[t.LineId] = t.Text.Length;
        foreach (var h in result.Results) h.SnippetEnd = lengths.TryGetValue(h.LineId, out int n) ? n : 0;
        return result;
    }

    public void Dispose()
    {
        _index?.Dispose();
        _embedder?.Dispose();
        _meivin?.Dispose();
    }
}
