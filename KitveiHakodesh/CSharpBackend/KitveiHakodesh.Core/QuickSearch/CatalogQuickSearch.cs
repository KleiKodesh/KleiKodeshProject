using KitveiHakodesh.Core.SeforimDbCatalog;

namespace KitveiHakodesh.Core.QuickSearch;

/// <summary>
/// The book catalog page's search: the catalog only, optionally narrowed to some shelves. Its own
/// call (the home and address bars' <see cref="GlobalQuickSearch"/> answers three sources). It keeps
/// its ordered thin matches open in the same sessions, so the page reads rows by range the same way.
/// </summary>
public static class CatalogQuickSearch
{
    private const int MaxFirstWindowRows = 1000;

    public static async Task<GlobalQuickSearchResult> SearchAsync(
        string query, int[]? categoryIds, int firstRows, SeforimDbCatalogIndexCoordinator catalog,
        GlobalQuickSearchSessions sessions, CancellationToken ct, bool booksOnly = false)
    {
        // The page's whole first window comes with the answer (a tiles view shows hundreds of rows):
        // a second call for the rest of it made every new list draw late.
        int firstWindow = Math.Clamp(firstRows, GlobalQuickSearch.FirstWindowRows, MaxFirstWindowRows);
        var result = new GlobalQuickSearchResult();
        var (matches, status) = await Task.Run(() =>
        {
            var found = catalog.SearchOrdered(query, categoryIds, out var state, booksOnly);
            return (found, state);
        }, ct);
        result.Catalog = status;
        if (status.Superseded) { matches?.Dispose(); return result; }   // a newer search owns the screen

        var session = new GlobalQuickSearchSession
        {
            Catalog = matches, HebrewBooks = new(), Files = new(), Addins = new(),
            SegmentOrder = [GlobalQuickSearchSegment.Catalog, GlobalQuickSearchSegment.HebrewBooks, GlobalQuickSearchSegment.Files, 3],
        };
        result.Counts = [session.CountOf(0), 0, 0, 0];
        try { result.FirstRows = session.Read(1 << GlobalQuickSearchSegment.Catalog, 0, firstWindow, ct); }
        catch { session.Dispose(); throw; }
        result.SearchId = sessions.Add(session);
        return result;
    }
}
