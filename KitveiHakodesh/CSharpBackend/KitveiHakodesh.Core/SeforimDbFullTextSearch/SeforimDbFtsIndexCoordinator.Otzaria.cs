using System;
using System.Collections.Generic;
using System.Threading;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch;

/// <summary>
/// The coordinator on OTZARIA'S index (<see cref="OtzariaSharedIndex"/>): when the library is Otzaria's, the index's
/// lifecycle - where it is, building and updating it with Otzaria's feed under the folder's update lock, its status -
/// goes here instead of to this app's own index, which is then never opened, built or wiped. Searching is the same
/// code for both (GetEngine opens Otzaria's folder read-only; the one difference, the positions it stores, is
/// FtsSeforimIndex.HasPositions). With extra libraries, this app's own index of the extra libraries only, in
/// Otzaria's format, is searched with it as its peer (<see cref="OtzariaExtrasIndex"/>). Not used for an index handed
/// to the app (FTS_INDEX_PATH).
/// </summary>
public sealed partial class SeforimDbFtsIndexCoordinator
{
    private readonly OtzariaSharedIndex? _otzaria;

    /// <summary>Searches run on Otzaria's index (its folder), or null: this app's own index.</summary>
    public string? OtzariaIndexFolder => _otzaria?.Folder;

    /// <summary>Searches are served: this app's own index is ready, or Otzaria's holds a finished build.</summary>
    private bool Ready => _otzaria?.IsReady ?? _isReady;

    /// <summary>Otzaria's folder is emptied for a full build: the open engine lets go of it (the next search opens
    /// it again once the build is done).</summary>
    private void ReleaseOtzariaEngine()
    {
        // closed, not only dropped: the build deletes the folder's files (Windows refuses while a handle is open).
        // Not under a running search; OtzariaSharedIndex marked it not ready first, so none starts.
        StopSearches();
        SeforimDbFtsEngine? engine;
        lock (_lock) engine = _engine;
        engine?.Invalidate(close: true);
    }

    private OtzariaSharedIndex? OtzariaFor(string? databasePath)
    {
        string? folder;
        try { folder = OtzariaSharedIndex.FolderFor(databasePath); }
        catch (Exception ex)
        {
            _log(FtsIndexLogLevel.Warning, "FTS: Otzaria's index folder could not be checked; using this app's own index", ex);
            return null;
        }
        if (folder == null) return null;
        _log(FtsIndexLogLevel.Information, "FTS: the library is Otzaria's; searching Otzaria's index at " + folder, null);
        // extra libraries: their own index beside the app, in Otzaria's format, searched with Otzaria's as its peer
        bool wasReady = false;
        return new OtzariaSharedIndex(databasePath!, folder, _log, () =>
            {
                bool ready = Ready;
                if (ready && !Volatile.Read(ref wasReady)) WarmInBackground();
                Volatile.Write(ref wasReady, ready);
                NotifyProgress();
            }, ReleaseOtzariaEngine,
            OtzariaExtrasIndex.FolderFor(_indexPath), () => { lock (_lock) return _libraries; });
    }

    private FtsIndexStatus OtzariaSnapshot()
    {
        var o = _otzaria!;
        long done = o.Done, total = o.Total;
        string stage = o.Stage;
        string shown = o.IsReady || !o.IsWorking || !HasDb ? "" : stage switch
        {
            "waiting" => o.WaitsForLibrary ? FtsIndexStage.WaitingForLibrary : FtsIndexStage.WaitingForOtherProgram,
            "indexing" => FtsIndexStage.Indexing,
            "extras" => FtsIndexStage.Extras,
            "updating" => FtsIndexStage.Updating,
            "merging" => FtsIndexStage.Merging,
            "sidecar" or "done" => FtsIndexStage.Finishing,
            _ => o.Failed ? FtsIndexStage.Retrying : FtsIndexStage.Preparing,
        };
        return new FtsIndexStatus
        {
            Stage = shown,
            EtaSeconds = shown == FtsIndexStage.Indexing ? o.EtaSeconds : null,
            BuildReason = _lastBuildReason,
            IsReady = o.IsReady,
            // a per-book update runs under a searchable index: only a build (or the wait for Otzaria's) shows
            IsIndexing = o.IsWorking && !o.IsReady,
            IsUpdating = o.IsUpdating,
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
        // an extra library added, removed or changed: the engine reads the new set; the step rebuilds their index
        var libraries = _currentLibraries();
        bool changed = false;
        SeforimDbFtsEngine? dropped = null;
        lock (_lock)
        {
            if (!SeforimDbFtsLibrarySet.SameLibraries(libraries, _libraries))
            {
                _libraries = libraries;
                dropped = _engine;
                _engine = null;
                changed = true;
            }
        }
        if (changed) _otzaria!.ExtrasChanged();   // not ready first: no search starts on the old index
        // closed before the step below replaces the extras' folder, once no search reads it any more
        if (dropped != null)
        {
            StopSearches();
            dropped.Dispose();
        }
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
}
