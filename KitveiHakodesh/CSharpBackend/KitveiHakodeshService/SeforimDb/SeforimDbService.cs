using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodeshService.SeforimDb;

/// <summary>
/// Transport wrapper over <see cref="SeforimDbQueries"/> — read-only access to the user's
/// seforim.db (the large Torah-library content database).
///
/// Holds the one Core query object (<see cref="Queries"/>): the dispatcher calls Core's commands
/// on it directly. Core returns data or throws, and so does the RPC: an error reaches the page as
/// an error, never as an empty answer. What stays here is host work only: the read probe
/// (CheckRead), the warm-up and clearing Core's caches on a library change.
///
/// The row types are Core's and are serialized straight onto the wire; there are no mirrors.
/// </summary>
public sealed class SeforimDbService(ILogger<SeforimDbService> logger)
{
    private readonly SeforimDbQueries _queries = new();

    /// <summary>The Core query object: the dispatcher calls Core's seforim.db commands on it.</summary>
    public SeforimDbQueries Queries => _queries;

    /// <summary>Whether there is a database to read — false when the user has chosen none, or
    /// the one they chose has moved.</summary>
    public bool HasDb => _queries.IsAvailable;

    public enum ReadState { Readable, Busy, Unreadable }

    private string? _lastReadFailure; // polled every few seconds: log a failure once, not per poll

    /// <summary>Whether the database exists AND answers a query. <see cref="ReadState.Busy"/>
    /// = a TRANSIENT failure (SQLITE_BUSY / SQLITE_LOCKED, a file I/O error — another process
    /// is writing or updating it) that clears by itself; <see cref="ReadState.Unreadable"/> =
    /// not a seforim database, corrupt, or missing. One cheap read; the page polls it for its
    /// "library cannot be read" banner, which it shows only for Unreadable.</summary>
    public ReadState CheckRead()
    {
        if (!HasDb) return ReadState.Unreadable;
        try
        {
            _queries.GetBookById(1);
            _lastReadFailure = null;
            return ReadState.Readable;
        }
        catch (Exception ex)
        {
            bool transient = IsTransientReadError(ex);
            string key = (transient ? "busy: " : "unreadable: ") + ex.GetType().Name + ": " + ex.Message;
            if (key != _lastReadFailure)
            {
                _lastReadFailure = key;
                if (transient) logger.LogInformation(ex, "seforim DB read check: busy (transient)");
                else logger.LogWarning(ex, "seforim DB read check: unreadable");
            }
            return transient ? ReadState.Busy : ReadState.Unreadable;
        }
    }

    private static bool IsTransientReadError(Exception ex)
    {
        for (Exception? e = ex; e != null; e = e.InnerException)
        {
            // SQLITE_BUSY = 5, SQLITE_LOCKED = 6 (primary code; extended codes keep it in the low byte).
            if (e is Microsoft.Data.Sqlite.SqliteException sql
                && ((sql.SqliteErrorCode & 0xFF) == 5 || (sql.SqliteErrorCode & 0xFF) == 6))
                return true;
            if (e is IOException) return true;
        }
        return false;
    }

    /// <summary>Idle memory trim: drop the cached book/category catalog (see Core).</summary>
    public void ClearCatalogCache() => _queries.ClearCatalogCache();

    /// <summary>
    /// Client-triggered warm-up — called by an app when IT loads (never at service boot; boot
    /// stays idle by design). Pays the one-time cold costs in the background so the user's first
    /// real query does not: loading the SQLite native library, opening the first pooled
    /// connection, running the hot read paths once (the catalog's top level) and JITting them.
    ///
    /// Fire-and-forget is the HOST's choice: Core's Warmup runs synchronously and throws what it
    /// hits, precisely so the caller decides where it runs and what a failure means. Here it
    /// means nothing — the first real query will warm instead.
    /// </summary>
    public void Warmup()
    {
        if (!HasDb) return;
        _ = Task.Run(() =>
        {
            try
            {
                _queries.Warmup();
                logger.LogInformation("seforim DB warm-up complete (client-triggered)");
            }
            catch { /* best-effort — the first real query will warm instead */ }
        });
    }

    // ── Queries ───────────────────────────────────────────────────────────────────
    //
    // Every one of these is a straight delegation. Core holds the SQL and the row reading;
    // Run supplies the "no database / failed" answer this transport wants.

    /// <summary>The in-book / commentary substring search, whole (Core decides index vs scan).</summary>
    public List<global::KitveiHakodesh.Core.SeforimDb.SeforimDbLineTextScan.RangeHit> SubstringSearch(
        global::KitveiHakodesh.Core.SeforimDbFullTextSearch.SeforimDbFtsIndexCoordinator index,
        string query, IReadOnlyList<global::KitveiHakodesh.Core.SeforimDbFullTextSearch.FtsLineRange> ranges, int versionId,
        System.Threading.CancellationToken ct) =>
        global::KitveiHakodesh.Core.SeforimDb.SeforimDbLineSubstringSearch.Search(index, _queries, query, ranges, versionId, ct);

    /// <summary>The in-book search in the library search's query language; null when the query needs none (Core).</summary>
    public global::KitveiHakodesh.Core.SeforimDb.SeforimDbLineLanguageSearch.Result? LanguageSearch(
        string query, IReadOnlyList<(int BookId, int FirstLineIndex, int LastLineIndex)> ranges, int versionId, int maxWordDistance, bool requireOrdered) =>
        global::KitveiHakodesh.Core.SeforimDb.SeforimDbLineLanguageSearch.Search(_queries, query, ranges, versionId, maxWordDistance, requireOrdered);
}
