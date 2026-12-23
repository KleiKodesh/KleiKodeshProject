using System;
using System.Collections.Generic;
using System.Threading;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch;

/// <summary>
/// The coordinator on OTZARIA'S index (<see cref="OtzariaSharedIndex"/>): when the library is Otzaria's, every
/// public entry of the coordinator that touches the index goes here instead of to this app's own index, which is
/// then never opened, built or wiped. Not used with extra libraries (Otzaria's index holds Otzaria's library only)
/// or an index handed to the app (FTS_INDEX_PATH).
/// </summary>
public sealed partial class SeforimDbFtsIndexCoordinator
{
    private readonly OtzariaSharedIndex? _otzaria;

    /// <summary>Searches run on Otzaria's index (its folder), or null: this app's own index.</summary>
    public string? OtzariaIndexFolder => _otzaria?.Folder;

    private OtzariaSharedIndex? OtzariaFor(string? databasePath)
    {
        if (_libraries.Count > 0) return null;
        string? folder;
        try { folder = OtzariaSharedIndex.FolderFor(databasePath); }
        catch (Exception ex)
        {
            _log(FtsIndexLogLevel.Warning, "FTS: Otzaria's index folder could not be checked; using this app's own index", ex);
            return null;
        }
        if (folder == null) return null;
        _log(FtsIndexLogLevel.Information, "FTS: the library is Otzaria's; searching Otzaria's index at " + folder, null);
        return new OtzariaSharedIndex(databasePath!, folder, _log, NotifyProgress);
    }

    private FtsIndexStatus OtzariaSnapshot()
    {
        var o = _otzaria!;
        long done = o.Done, total = o.Total;
        string stage = o.Stage;
        return new FtsIndexStatus
        {
            BuildReason = _lastBuildReason,
            IsReady = o.IsReady,
            // a per-book update runs under a searchable index: only a build (or the wait for Otzaria's) shows
            IsIndexing = o.IsWorking && !o.IsReady,
            Percentage = total > 0 ? Math.Round(100.0 * done / total, 1) : 0,
            ProcessedChunks = (int)Math.Min(int.MaxValue, done),
            TotalChunks = (int)Math.Min(int.MaxValue, total),
            DbMissing = !HasDb,
            Failed = o.Failed && !o.IsWorking,
            IndexFolder = o.Folder,
            IsMerging = stage == "merging" || stage == "sidecar",
            BookOrder = BookOrder,
        };
    }

    private string OtzariaSetBookOrder(string? order)
    {
#pragma warning disable CS0162 // the maintainer's switch (OtzariaSharedIndex.ResortsOtzariaIndex)
        if (!OtzariaSharedIndex.ResortsOtzariaIndex) return SeforimDbFtsBookOrder.Catalog;
        string normalized = SeforimDbFtsBookOrder.Normalize(order);
        lock (_lock) _bookOrder = normalized;
        _otzaria!.Refresh();
        return normalized;
#pragma warning restore CS0162
    }

    private bool OtzariaDbChanged()
    {
        if (!HasDb) return false;
        _otzaria!.Refresh();
        NotifyProgress();
        return true;
    }

    private void OtzariaReset(string reason, bool onlyIfStale)
    {
        NoteBuildReason(reason);
        // stale: the per-book update decides what changed; a reset the user asked for rebuilds the folder
        if (onlyIfStale) _otzaria!.Refresh(); else _otzaria!.Rebuild();
        NotifyProgress();
    }

    /// <summary>A stream's batches on Otzaria's index (empty while nothing is searchable).</summary>
    private IEnumerable<SeforimDbFtsHitBatch> OtzariaBatches(string query, int maxWordDistance, bool requireOrdered, int contextWords,
        FtsTermTable terms, CancellationToken ct, Action<string>? onStage, FtsLib.FtsScope? scope, FtsLib.FtsPositionSet? skipPositions)
    {
        var books = _otzaria!.BooksIn(scope);
        if (books is { Count: 0 }) return Array.Empty<SeforimDbFtsHitBatch>();
        return _otzaria.Search(query, maxWordDistance, requireOrdered, contextWords, terms, books, HiddenBookIds(), skipPositions,
                   onStage, seed: true, ct) ?? Array.Empty<SeforimDbFtsHitBatch>();
    }

    private FtsSearchResult OtzariaSearch(string query, int cap, int maxWordDistance, bool requireOrdered, int contextWords)
    {
        var result = new FtsSearchResult();
        if (!HasDb || !_otzaria!.IsReady) return result;
        result.Ready = true;
        if (string.IsNullOrWhiteSpace(query)) return result;
        lock (_lock) _activeOneShotSearches++;
        try
        {
            var terms = new FtsTermTable();
            foreach (var batch in OtzariaBatches(query, maxWordDistance, requireOrdered, contextWords, terms, default, null, null, null))
            {
                result.Results.AddRange(batch.Hits);
                result.SnippetTexts.AddRange(batch.SnippetTexts);
                if (cap > 0 && result.Results.Count >= cap) break;
            }
            if (cap > 0 && result.Results.Count > cap) result.Results.RemoveRange(cap, result.Results.Count - cap);
            result.Terms = terms.All();
        }
        catch (Exception ex)
        {
            _log(FtsIndexLogLevel.Error, "FTS search (Otzaria's index) failed", ex);
            result.Error = ex.Message;
        }
        finally
        {
            lock (_lock) _activeOneShotSearches--;
        }
        return result;
    }

    /// <summary>The rows' texts as Otzaria's index holds them (the windows' offsets are into them); a short
    /// row's neighbour context as this app reads it.</summary>
    private List<FtsSnippetText> OtzariaSnippetTexts(IReadOnlyList<long> lineIds, IReadOnlyList<long> shortLineIds)
    {
        var all = new List<long>(lineIds.Count + shortLineIds.Count);
        all.AddRange(lineIds);
        all.AddRange(shortLineIds);
        var texts = _otzaria!.DisplayTexts(all);
        var result = new List<FtsSnippetText>(all.Count);
        var seen = new HashSet<long>();
        if (shortLineIds.Count > 0)
        {
            using var corpus = SeforimDbFtsLibrarySet.OpenCorpus(_dbPath!, SeforimDbFtsBookOrder.Catalog, _libraries);
            foreach (var row in corpus.FetchSnippetTexts(Array.Empty<long>(), shortLineIds))
            {
                if (!seen.Add(row.LineId)) continue;
                row.Text = texts.TryGetValue(row.LineId, out var t) ? t : row.Text;
                result.Add(row);
            }
        }
        foreach (long id in lineIds)
            if (seen.Add(id) && texts.TryGetValue(id, out var t))
                result.Add(new FtsSnippetText { LineId = id, Text = t });
        return result;
    }

    private FtsEvaluateResult OtzariaEvaluateLines(string query, IReadOnlyList<long> lineIds, int maxWordDistance, bool requireOrdered,
        int contextWords, IReadOnlyList<long>? positions)
    {
        if (!HasDb || !_otzaria!.IsReady || lineIds.Count == 0 || string.IsNullOrWhiteSpace(query)) return new FtsEvaluateResult();
        if (SeforimDbFtsRelatedFormExpander.HasRelatedMarker(query)) query = RewriteRelated(query);
        lock (_lock) _activeOneShotSearches++;
        try
        {
            var terms = new FtsTermTable();
            var hits = _otzaria.Windows(query, lineIds, positions, maxWordDistance, requireOrdered, contextWords, terms);
            return new FtsEvaluateResult { Hits = hits, Terms = terms.TakeNewTerms() };
        }
        catch (Exception ex)
        {
            _log(FtsIndexLogLevel.Error, "FTS windows (Otzaria's index) failed", ex);
            throw;
        }
        finally
        {
            lock (_lock) _activeOneShotSearches--;
        }
    }
}
