using KitveiHakodesh.Core.HebrewBooks;
using KitveiHakodesh.Core.LocalFiles;
using KitveiHakodesh.Core.SeforimDbCatalog;

namespace KitveiHakodesh.Core.QuickSearch;

/// <summary>Which source a quick-search row comes from. The values are the bit positions of the
/// segment mask (<see cref="GlobalQuickSearchSessions.ReadRows"/>) and the indexes of the counts.</summary>
public static class GlobalQuickSearchSegment
{
    public const int Catalog = 0;
    public const int HebrewBooks = 1;
    public const int Files = 2;
    /// <summary>Otzaria add-in entry points: files too, a segment of their own so the page can pick them apart.</summary>
    public const int Addins = 3;
    /// <summary>Catalog rows found only through an added form of a typed word (RankKeys.AddedForm):
    /// always the list's last segment, so they move no row of any source down. It follows the
    /// catalog's mask bit, and its rows are catalog rows (their Kind is <see cref="Catalog"/>).</summary>
    public const int CatalogAdded = 4;
}

/// <summary>One row of the quick search's list (globalSearchRows wire shape). Kind is a
/// <see cref="GlobalQuickSearchSegment"/>; only the fields of that kind are filled.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class GlobalQuickSearchRow
{
    public int Kind { get; set; }
    // Catalog: a book (Level 0, TocPath "") or a TOC line.
    public int BookId { get; set; }
    public int LineIndex { get; set; } = -1;
    public string TocPath { get; set; } = "";
    public int Level { get; set; }
    public long TreeOrder { get; set; }
    /// <summary>Catalog: the query is exactly this entry's address (CatalogTocHit.IsExact; issue #440).</summary>
    public bool Exact { get; set; }
    public HebrewBook? HebrewBook { get; set; }
    public FileHit? File { get; set; }
}

/// <summary>Rows [from, to) of the list the segment mask selects (globalSearchRows wire shape).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class GlobalQuickSearchRows
{
    /// <summary>False when the search is gone (replaced by newer ones): the page searches again.</summary>
    public bool Found { get; set; } = true;
    public List<GlobalQuickSearchRow> Rows { get; set; } = new();
}

/// <summary>Result of the quick search behind the home bar and the address bar (globalSearch wire
/// shape): ONE answer for every source. It carries the counts and the first window of rows; the rest
/// of the list stays in the service and is read by range when the page scrolls to it.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class GlobalQuickSearchResult
{
    /// <summary>The catalog index's own status fields (TotalMatches = its full match count); its rows are not here.</summary>
    public CatalogTocSearchResult Catalog { get; set; } = new();
    /// <summary>Names the search for <c>globalSearchRows</c>; empty when nothing is open.</summary>
    public string SearchId { get; set; } = "";
    /// <summary>Row counts per segment, indexed by <see cref="GlobalQuickSearchSegment"/>.</summary>
    public int[] Counts { get; set; } = [0, 0, 0, 0, 0];
    /// <summary>The first rows of the list over every segment, in the search's segment order.</summary>
    public List<GlobalQuickSearchRow> FirstRows { get; set; } = new();
    /// <summary>The file index is still being built: no file rows because of it, not because nothing matched.</summary>
    public bool FilesNotReady { get; set; }
    /// <summary>Estimated build progress 0-100 with <see cref="FilesNotReady"/>; -1 when unknown.</summary>
    public int FilesProgressPercent { get; set; } = -1;
    /// <summary>The file search failed (diagnostic text).</summary>
    public string? FilesError { get; set; }
    /// <summary>Milliseconds each source took inside the service (catalog, HebrewBooks, files; -1 = not finished).</summary>
    public int[] SourceMs { get; set; } = [-1, -1, -1];
}

/// <summary>One open quick search: bare data only. The catalog's ordered thin matches (reader held),
/// the HebrewBooks books and the files as found; the rows the page shows are read from here by range
/// and dropped again.</summary>
internal sealed class GlobalQuickSearchSession : IDisposable
{
    public required SeforimDbCatalogIndex.CatalogOrderedMatches? Catalog { get; init; }
    public required List<HebrewBook> HebrewBooks { get; init; }
    public required List<FileHit> Files { get; init; }
    public required List<FileHit> Addins { get; init; }
    /// <summary>The segments in the order the list shows them (the source priority first).</summary>
    public required int[] SegmentOrder { get; init; }
    /// <summary>The added catalog rows are a segment of their own; else the catalog segment ends with them.</summary>
    public bool SplitCatalogAdded { get; init; }

    public int CountOf(int segment) => segment switch
    {
        GlobalQuickSearchSegment.Catalog => (SplitCatalogAdded ? Catalog?.PlainCount : Catalog?.Count) ?? 0,
        GlobalQuickSearchSegment.CatalogAdded => SplitCatalogAdded && Catalog is not null ? Catalog.Count - Catalog.PlainCount : 0,
        GlobalQuickSearchSegment.HebrewBooks => HebrewBooks.Count,
        GlobalQuickSearchSegment.Files => Files.Count,
        _ => Addins.Count,
    };

    private readonly object _readGate = new();

    public List<GlobalQuickSearchRow> Read(int mask, int from, int to, CancellationToken ct)
    {
        lock (_readGate) return ReadLocked(mask, from, to, ct);
    }

    private List<GlobalQuickSearchRow> ReadLocked(int mask, int from, int to, CancellationToken ct)
    {
        var rows = new List<GlobalQuickSearchRow>(Math.Max(0, to - from));
        int offset = 0;
        foreach (int segment in SegmentOrder)
        {
            if ((mask & (1 << segment)) == 0) continue;
            int count = CountOf(segment);
            int start = Math.Max(from, offset), end = Math.Min(to, offset + count);
            if (start < end) ReadSegment(segment, start - offset, end - offset, rows, ct);
            offset += count;
            if (offset >= to) break;
        }
        return rows;
    }

    private void ReadSegment(int segment, int from, int to, List<GlobalQuickSearchRow> rows, CancellationToken ct)
    {
        switch (segment)
        {
            case GlobalQuickSearchSegment.Catalog:
            case GlobalQuickSearchSegment.CatalogAdded:
                int skip = segment == GlobalQuickSearchSegment.CatalogAdded ? Catalog!.PlainCount : 0;
                foreach (var hit in Catalog!.Read(skip + from, skip + to, ct))
                    rows.Add(new GlobalQuickSearchRow
                    {
                        Kind = GlobalQuickSearchSegment.Catalog, BookId = hit.BookId, LineIndex = hit.LineIndex,
                        TocPath = hit.TocPath, Level = hit.Level, TreeOrder = hit.TreeOrder, Exact = hit.IsExact,
                    });
                break;
            case GlobalQuickSearchSegment.HebrewBooks:
                for (int i = from; i < to; i++) rows.Add(new GlobalQuickSearchRow { Kind = segment, HebrewBook = HebrewBooks[i] });
                break;
            case GlobalQuickSearchSegment.Files:
                for (int i = from; i < to; i++) rows.Add(new GlobalQuickSearchRow { Kind = segment, File = Files[i] });
                break;
            default:
                for (int i = from; i < to; i++) rows.Add(new GlobalQuickSearchRow { Kind = segment, File = Addins[i] });
                break;
        }
    }

    /// <summary>Waits for a read in progress, so the reader is never released under it.</summary>
    public void Dispose() { lock (_readGate) Catalog?.Dispose(); }
}

/// <summary>The few open quick searches (one per window that searches, newest kept), each released
/// when it is replaced. A page asking for rows of a released search is told, and searches again.</summary>
public sealed class GlobalQuickSearchSessions
{
    // Each search is up to three sessions (one per source call), for each window that searches.
    private const int MaxOpen = 12;
    private readonly object _gate = new();
    private readonly List<(string Id, GlobalQuickSearchSession Session)> _open = new();
    private int _nextId;
    // The running search per source set: a new search cancels only the older one of the SAME
    // sources, so the page's three per-source calls of one query never cancel each other.
    private readonly CancellationTokenSource?[] _latestSearch = new CancellationTokenSource?[16];

    /// <summary>Starts a search: cancels the one still running over the same sources (search-as-you-type,
    /// every keystroke asks again), so a stale search never holds the sources the new one needs.</summary>
    internal CancellationTokenSource BeginSearch(int sources, CancellationToken ct)
    {
        var mine = CancellationTokenSource.CreateLinkedTokenSource(ct);
        try { Interlocked.Exchange(ref _latestSearch[sources & 15], mine)?.Cancel(); }
        catch (ObjectDisposedException) { }
        return mine;
    }

    internal void EndSearch(int sources, CancellationTokenSource mine)
    {
        Interlocked.CompareExchange(ref _latestSearch[sources & 15], null, mine);
        mine.Dispose();
    }

    internal string Add(GlobalQuickSearchSession session)
    {
        string id = Interlocked.Increment(ref _nextId).ToString(System.Globalization.CultureInfo.InvariantCulture);
        List<GlobalQuickSearchSession> released = new();
        lock (_gate)
        {
            _open.Add((id, session));
            while (_open.Count > MaxOpen) { released.Add(_open[0].Session); _open.RemoveAt(0); }
        }
        foreach (var old in released) old.Dispose();
        return id;
    }

    /// <summary>Rows [from, to) of the list the segment <paramref name="mask"/> selects.</summary>
    public GlobalQuickSearchRows ReadRows(string searchId, int mask, int from, int to, CancellationToken ct)
    {
        GlobalQuickSearchSession? session;
        lock (_gate) session = _open.FirstOrDefault(s => s.Id == searchId).Session;
        if (session is null) return new GlobalQuickSearchRows { Found = false };
        return new GlobalQuickSearchRows { Rows = session.Read(mask, from, to, ct) };
    }
}

/// <summary>
/// The quick search: the book catalog, HebrewBooks and the computer's files answered by ONE call, the
/// three searches running at once. Nothing is capped: matching and ordering see every match. The call
/// answers with the counts and the first window; the rest is read by range from the open search.
/// The file index can take minutes on its first build, so while it builds the answer goes out without
/// files and says so.
/// </summary>
public static class GlobalQuickSearch
{
    public const int FirstWindowRows = 40;

    public static async Task<GlobalQuickSearchResult> SearchAsync(
        string query, string fileQuery, string? hebrewBooksLocalFolder, int[] segmentOrder, int segmentMask, int sources,
        SeforimDbCatalogIndexCoordinator catalog, LocalFileIndexCoordinator files,
        Func<string, string?, int, CancellationToken, List<HebrewBook>> hebrewBooksSearch, GlobalQuickSearchSessions sessions,
        CancellationToken ct)
    {
        // Files and add-ins come from one file search: asking for either runs it.
        if ((sources & (1 << GlobalQuickSearchSegment.Addins)) != 0) sources |= 1 << GlobalQuickSearchSegment.Files;
        if ((sources & (1 << GlobalQuickSearchSegment.Files)) != 0) sources |= 1 << GlobalQuickSearchSegment.Addins;
        var mine = sessions.BeginSearch(sources, ct);
        try
        {
            return await SearchCoreAsync(query, fileQuery, hebrewBooksLocalFolder, segmentOrder, segmentMask, sources,
                catalog, files, hebrewBooksSearch, sessions, mine.Token);
        }
        catch (OperationCanceledException) when (mine.IsCancellationRequested && !ct.IsCancellationRequested)
        {
            // A newer search took over: same answer as a superseded catalog search (the page drops it).
            return new GlobalQuickSearchResult { Catalog = new CatalogTocSearchResult { Superseded = true } };
        }
        finally { sessions.EndSearch(sources, mine); }
    }

    private static async Task<GlobalQuickSearchResult> SearchCoreAsync(
        string query, string fileQuery, string? hebrewBooksLocalFolder, int[] segmentOrder, int segmentMask, int sources,
        SeforimDbCatalogIndexCoordinator catalog, LocalFileIndexCoordinator files,
        Func<string, string?, int, CancellationToken, List<HebrewBook>> hebrewBooksSearch, GlobalQuickSearchSessions sessions,
        CancellationToken ct)
    {
        var result = new GlobalQuickSearchResult();
        bool wantCatalog = (sources & (1 << GlobalQuickSearchSegment.Catalog)) != 0;
        bool wantHebrewBooks = (sources & (1 << GlobalQuickSearchSegment.HebrewBooks)) != 0;
        bool wantFiles = (sources & (1 << GlobalQuickSearchSegment.Files)) != 0;

        using var fileCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var clock = System.Diagnostics.Stopwatch.StartNew();
        // The file index stores some words differently than people type them (the add-in shorthand),
        // so the files get their own spelling of the query; the other sources get the typed one.
        var fileTask = wantFiles
            ? files.LocateAsync(fileQuery, int.MaxValue, fileCts.Token)
            : Task.FromResult(new LocateDocumentsResult());
        _ = fileTask.ContinueWith(_ => result.SourceMs[2] = (int)clock.ElapsedMilliseconds, TaskScheduler.Default);
        var catalogTask = !wantCatalog
            ? Task.FromResult<(SeforimDbCatalogIndex.CatalogOrderedMatches?, CatalogTocSearchResult)>((null, new CatalogTocSearchResult { Ready = true }))
            : Task.Run(() =>
        {
            var matches = catalog.SearchOrdered(query, null, out var status);
            result.SourceMs[0] = (int)clock.ElapsedMilliseconds;
            return ((SeforimDbCatalogIndex.CatalogOrderedMatches?)matches, status);
        }, ct);
        var hebrewBooksTask = !wantHebrewBooks ? Task.FromResult(new List<HebrewBook>()) : Task.Run(() =>
        {
            var books = hebrewBooksSearch(query, hebrewBooksLocalFolder, int.MaxValue, ct);
            ct.ThrowIfCancellationRequested();   // a cancelled HebrewBooks search answers empty, not with an error
            result.SourceMs[1] = (int)clock.ElapsedMilliseconds;
            return books;
        }, ct);

        var (catalogMatches, catalogStatus) = await catalogTask;
        result.Catalog = catalogStatus;
        if (catalogStatus.Superseded) { catalogMatches?.Dispose(); fileCts.Cancel(); return result; }   // a newer search owns the screen
        List<HebrewBook> hebrewBooks;
        try { hebrewBooks = await hebrewBooksTask; }
        catch { catalogMatches?.Dispose(); throw; }

        var fileHits = new List<FileHit>();
        // The file index is the only source that can take minutes. Done: use it. Still running
        // while the index builds from empty: do not hold the others back for it.
        // A reopening index (idle release, rescan) reads "building" until it is open, which takes
        // milliseconds: wait for the open first, so only a truly empty index drops the files.
        if (!fileTask.IsCompleted)
        {
            try { await files.WaitUntilOpenedAsync(ct); }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { catalogMatches?.Dispose(); throw; }
        }
        if (!fileTask.IsCompleted && files.GetIndexStatus() is { IsBuilding: true } building)
        {
            fileCts.Cancel();
            result.FilesNotReady = true;
            result.FilesProgressPercent = building.ProgressPercent;
            await ObserveCancelledAsync(fileTask);
        }
        else
        {
            try
            {
                fileHits = (await fileTask).Results;
                // An empty answer from an index still being built from nothing means "not crawled yet".
                if (wantFiles && fileHits.Count == 0 && files.GetIndexStatus() is { IsBuilding: true } now)
                {
                    result.FilesNotReady = true;
                    result.FilesProgressPercent = now.ProgressPercent;
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                catalogMatches?.Dispose();
                throw;
            }
            catch (Exception ex)
            {
                // A file-index failure (its first build failed) costs only the files: the rest still comes back.
                result.FilesError = ex.Message;
            }
        }

        // A catalog-only poll while its index still builds has nothing to read later: open no session,
        // so the page's polling never pushes the other sources' open searches out (MaxOpen).
        if (sources == (1 << GlobalQuickSearchSegment.Catalog) && !catalogStatus.Ready && (catalogMatches?.Count ?? 0) == 0)
        {
            catalogMatches?.Dispose();
            return result;
        }

        var session = new GlobalQuickSearchSession
        {
            Catalog = catalogMatches, HebrewBooks = hebrewBooks,
            Files = fileHits.Where(f => string.IsNullOrEmpty(f.AddinName)).ToList(),
            Addins = fileHits.Where(f => !string.IsNullOrEmpty(f.AddinName)).ToList(),
            SegmentOrder = [.. segmentOrder, GlobalQuickSearchSegment.CatalogAdded], SplitCatalogAdded = true,
        };
        result.Counts = [session.CountOf(0), session.CountOf(1), session.CountOf(2), session.CountOf(3), session.CountOf(4)];
        if ((segmentMask & (1 << GlobalQuickSearchSegment.Catalog)) != 0) segmentMask |= 1 << GlobalQuickSearchSegment.CatalogAdded;
        try { result.FirstRows = session.Read(segmentMask, 0, FirstWindowRows, ct); }
        catch { session.Dispose(); throw; }
        result.SearchId = sessions.Add(session);
        return result;
    }

    private static async Task ObserveCancelledAsync(Task task)
    {
        try { await task; }
        catch (OperationCanceledException) { }
        catch (Exception) { /* the files are reported not ready; the cancelled search's failure has nowhere to go */ }
    }
}
