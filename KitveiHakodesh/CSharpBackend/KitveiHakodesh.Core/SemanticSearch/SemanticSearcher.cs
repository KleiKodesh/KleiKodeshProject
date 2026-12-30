using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using MessagePack;
using KitveiHakodesh.Semantic.Pardes;
using KitveiHakodesh.Semantic.Query;
using KitveiHakodesh.Semantic.ChunkKeys;
using KitveiHakodesh.Semantic.Otzaria;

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
    /// <summary>What the search went through (vectors, records, unmapped), for the console.</summary>
    public string? Diagnostics { get; set; }
    /// <summary>Not ready because the chunk keys are built here: how far (0-100) and the time left; null = not known.</summary>
    public double? BuildPercentage { get; set; }
    public int? BuildEtaSeconds { get; set; }
}

/// <summary>A file of the pack is damaged or missing.</summary>
public sealed class SemanticPackDamagedException(Exception inner) : Exception(inner.Message, inner);

/// <summary>An open pack failed with an error that does not tell whether its files are damaged
/// (<see cref="SemanticPackLocation.IsInDoubt"/>): the library reads them in the background.</summary>
internal sealed class SemanticPackInDoubtException(SemanticPackStatus pack, Exception inner) : Exception(inner.Message, inner)
{
    public SemanticPackStatus Pack { get; } = pack;
}

/// <summary>
/// Semantic search over one library: Pardes's model embeds the query, KitveiHakodesh.Semantic walks Pardes's Lucene
/// vector index exactly as Lucene does (same hits as Pardes), the texts come from seforim.db.
/// Opened once per (db, pack) and kept; thread-safe.
/// </summary>
public sealed class SemanticSearcher : IDisposable
{
    private readonly VectorKnnIndex? _index;
    private readonly QueryModel _model;
    private readonly string _attribution;
    private readonly string _dbPath;
    // Otzaria's library: its vector set (open for the searcher's life), the chunk keys that map its vectors to lines
    // (own store beside the app, built in the background), and the set gone stale (another set put in place)
    private readonly VectorSet? _otzariaSet;
    private readonly OtzariaChunkKeys? _chunkKeys;
    private readonly Func<bool>? _otzariaStale;
    private readonly object _linesLock = new();
    private readonly ManualResetEventSlim _closed = new();
    private OtzariaLines? _otzariaLines;

    /// <summary>The line search over the set, once the library's chunk keys are there.</summary>
    private sealed class OtzariaLines(ChunkKeyStore store, SeforimDbChunkKeyLibrary library, OtzariaLineSearcher searcher) : IDisposable
    {
        public OtzariaLineSearcher Searcher { get; } = searcher;
        public void Dispose() { library.Dispose(); store.Dispose(); }
    }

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

    private SemanticSearcher(SemanticPackStatus pack, string dbPath, QueryModel model, string attribution, VectorKnnIndex? index,
        VectorSet? otzariaSet = null, OtzariaChunkKeys? chunkKeys = null, Func<bool>? otzariaStale = null)
    {
        Pack = pack;
        _dbPath = dbPath;
        _model = model;
        _attribution = attribution;
        _index = index;
        _otzariaSet = otzariaSet;
        _chunkKeys = chunkKeys;
        _otzariaStale = otzariaStale;
    }

    public string ModelAttribution => _attribution;


    /// <summary>Opens Otzaria's model and vector set for an Otzaria library; its vectors are resolved to lines through
    /// <paramref name="chunkKeys"/> (not owned). <paramref name="stale"/>: true once the set on disk is no longer the
    /// one opened (the search then answers "not ready" until a new searcher is opened).</summary>
    public static SemanticSearcher OpenOtzaria(string dbPath, SemanticPackStatus pack, OtzariaChunkKeys chunkKeys, Func<bool> stale)
    {
        if (!pack.Installed || !pack.Fits)
            throw new InvalidOperationException(pack.Problem ?? "Otzaria's vectors for this library are not installed");
        var model = OtzariaSemanticModel.All.First(m => m.FamilyId == pack.ModelId);
        VectorSet? set = null;
        try
        {
            set = VectorSet.Open(OtzariaSemanticPack.VectorsDir(dbPath));
            return new SemanticSearcher(pack, dbPath, SemanticQueryModel.Open(pack.ModelDir, model.GraphFileName), OtzariaSemanticPack.Attribution,
                null, set, chunkKeys, stale);
        }
        catch (Exception e)
        {
            set?.Dispose();
            throw Damaged(pack, e, opening: true);
        }
    }

    /// <summary>The error to throw for <paramref name="e"/>: one that names a damaged file is a
    /// <see cref="SemanticPackDamagedException"/>, with the pack marked so (<see cref="SemanticPackLocation.MarkDamaged"/>); one
    /// that may mean damage a <see cref="SemanticPackInDoubtException"/>; else <paramref name="e"/> itself. <paramref name="opening"/>: also a model of a kind this version does not read (while
    /// searching, <see cref="NotSupportedException"/> is about the query's text).</summary>
    private static Exception Damaged(SemanticPackStatus pack, Exception e, bool opening = false)
    {
        if (SemanticPackLocation.IsInDoubt(pack, e)) return new SemanticPackInDoubtException(pack, e);
        if (!SemanticPackLocation.IsFormatError(e) && !(opening && e is NotSupportedException)) return e;
        SemanticPackLocation.MarkDamaged(pack, e);
        return new SemanticPackDamagedException(e);
    }

    /// <summary>Called before a query is embedded (a test fails it there).</summary>
    internal static Action? EmbedStep;

    /// <summary>The line search, once the library's chunk keys are built; else null and why (null: being built).</summary>
    private OtzariaLines? Lines(out string? notReady)
    {
        notReady = null;
        lock (_linesLock)
        {
            if (_otzariaLines != null) return _otzariaLines;
            var (store, error) = _chunkKeys!.OpenOrStartBuild(_dbPath);
            if (store == null) { notReady = error; return null; }
            SeforimDbChunkKeyLibrary? library = null;
            try
            {
                library = new SeforimDbChunkKeyLibrary(_dbPath);
                return _otzariaLines = new OtzariaLines(store, library, new OtzariaLineSearcher(_otzariaSet!, store, library));
            }
            catch
            {
                library?.Dispose();
                store.Dispose();
                throw;
            }
        }
    }

    /// <summary>Opens the pack's index and model for <paramref name="dbPath"/>. Throws when the pack does not fit.</summary>
    public static SemanticSearcher Open(string dbPath, SemanticPackStatus pack)
    {
        if (!pack.Installed || !pack.Fits)
            throw new InvalidOperationException(pack.Problem ?? "No semantic pack fits this library");
        VectorKnnIndex? index = null;
        try
        {
            index = VectorKnnIndex.Open(pack.IndexDir, SemanticPackLocation.VectorFields, SemanticPackLocation.IdField, SemanticPackLocation.GroupField);
            return new SemanticSearcher(pack, dbPath, SemanticQueryModel.Open(pack.ModelDir, null), SemanticQueryModel.ReadAttribution(pack.ModelDir), index, null);
        }
        catch (Exception e)
        {
            index?.Dispose();
            throw Damaged(pack, e, opening: true);
        }
    }

    /// <summary>Reads the index files once so the first search is instant (minutes on a cold disk; call in the background).</summary>
    public void Warm()
    {
        try { _index?.Prefetch(); }
        catch (Exception e) { throw Damaged(Pack, e); }
        // Otzaria: the library's chunk keys are built now (in the background) if they are not there yet
        if (_otzariaSet != null && !_otzariaStale!())
            try { Lines(out _); }
            catch (Exception e) when (IsOtzariaFailure(e)) { } // the search reports it
        try { _model.Embed("warm"); }
        catch (Exception e) { throw Damaged(Pack, e); }
    }

    public SemanticSearchResult Search(SemanticSearchRequest request)
    {
        var result = new SemanticSearchResult { Ready = true };
        string query = request.Query.Trim();
        if (query.Length == 0) return result;
        var sw = System.Diagnostics.Stopwatch.StartNew();
        float[] vector;
        try { EmbedStep?.Invoke(); vector = _model.Embed(query); }
        catch (EmptyQueryException) { return result; } // nothing is left of the query once cleaned (a lone maqaf)
        catch (Exception e) { throw Damaged(Pack, e); }
        result.EmbedMs = sw.Elapsed.TotalMilliseconds;
        sw.Restart();
        int k = request.Count > 0 ? request.Count : 150;
        var ids = new List<long>();
        if (_otzariaSet != null)
        {
            if (_otzariaStale!()) return new SemanticSearchResult { Ready = false, Error = IndexBuilding };
            OtzariaLineResult lineResult;
            try
            {
                var lines = Lines(out string? notReady);
                if (lines == null)
                {
                    var (percentage, eta) = notReady == null ? _chunkKeys!.BuildProgress : default;
                    return new SemanticSearchResult
                    {
                        Ready = false, Error = notReady ?? IndexBuilding, BuildPercentage = percentage, BuildEtaSeconds = eta,
                    };
                }
                lineResult = lines.Searcher.Search(vector, new OtzariaLineSearch { K = k, Books = request.BookIds });
            }
            catch (Exception e) when (e is VectorSetException or OxvFormatException) { throw Damaged(Pack, e); }
            catch (Exception e) when (IsOtzariaFailure(e)) { return new SemanticSearchResult { Ready = false, Error = e.Message }; }
            result.SearchMs = sw.Elapsed.TotalMilliseconds;
            result.Diagnostics = $"vectors {lineResult.Vectors}, records {lineResult.Records}, unmapped {lineResult.Unmapped}, scanned {lineResult.Scanned}, threads {lineResult.Threads}";
            foreach (var hit in lineResult.Hits)
            {
                ids.Add(hit.LineId);
                result.Results.Add(new FtsHit { LineId = hit.LineId, BookId = hit.BookId, Score = (int)(hit.Score * 1_000_000) });
                result.Scores.Add(hit.Score);
            }
            return WithTexts(result, ids);
        }
        var options = new KnnOptions { K = k };
        if (request.BookIds is { Length: > 0 } books) options.Groups = books;
        KnnResult found;
        try { found = _index!.Search(vector, options); }
        catch (Exception e) { throw Damaged(Pack, e); }
        result.SearchMs = sw.Elapsed.TotalMilliseconds;

        foreach (var hit in found.Hits)
        {
            result.Results.Add(new FtsHit { LineId = hit.Id, BookId = hit.Group, Score = (int)(hit.Score * 1_000_000) });
            result.Scores.Add(hit.Score);
        }
        KeepLinesInTheirBook(_dbPath, result);
        return WithTexts(result, result.Results.ConvertAll(h => h.LineId));
    }

    /// <summary>A pack names a line by its id alone, and its library may be another release than this one: a hit is kept
    /// only when the library has that line, in the very book the pack has it in.</summary>
    internal static void KeepLinesInTheirBook(string dbPath, SemanticSearchResult result)
    {
        if (result.Results.Count == 0) return;
        var bookOf = new Dictionary<long, long>(result.Results.Count);
        foreach (var (line, book, _) in new KitveiHakodesh.Core.SeforimDb.SeforimDbQueries(dbPath).ReadLineAnchors(result.Results.ConvertAll(h => h.LineId)))
            bookOf[line] = book;
        for (int i = result.Results.Count - 1; i >= 0; i--)
            if (!bookOf.TryGetValue(result.Results[i].LineId, out long book) || book != result.Results[i].BookId)
            {
                result.Results.RemoveAt(i);
                result.Scores.RemoveAt(i);
            }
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

    /// <summary>What the Otzaria path reports as "not ready" instead of failing the search: the library or its set gone
    /// or unreadable, a recipe this build does not implement.</summary>
    private static bool IsOtzariaFailure(Exception e) =>
        e is IOException or UnauthorizedAccessException or InvalidDataException or InvalidOperationException or NotSupportedException
            or Microsoft.Data.Sqlite.SqliteException;

    /// <summary>The error of a search that waits for its index (the page says the index is being built).</summary>
    public const string IndexBuilding = "indexBuilding";

    public void Dispose()
    {
        _index?.Dispose();
        _model.Dispose();
        lock (_linesLock) { _otzariaLines?.Dispose(); _otzariaLines = null; }
        _otzariaSet?.Dispose();
        _closed.Set();
    }

    /// <summary>Waits until the searcher is disposed (after <see cref="Retire"/>: when its last search ends).</summary>
    internal bool WaitClosed(TimeSpan timeout) => _closed.Wait(timeout);
}
