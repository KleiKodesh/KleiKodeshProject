using KitveiHakodeshService.Ipc;
using CoreHebrewBooks = KitveiHakodesh.Core.HebrewBooks;

namespace KitveiHakodeshService.HebrewBooks;

/// <summary>
/// Transport wrapper over Core's HebrewBooks pair — <see cref="CoreHebrewBooks.HebrewBooksCatalogDbQueries"/>
/// for catalog search and <see cref="CoreHebrewBooks.HebrewBooksDownloader"/> for PDF
/// acquisition. Both the catalog SQL and the download/cache policy are Core's; this class
/// finds the catalog once, keeps the cache beside the service exe, and translates Core's
/// typed failures into the wire shapes the dispatcher already speaks.
///
/// DOWNLOAD happens entirely here via <see cref="HttpClient"/> — never through the hosted
/// app's WebView2 download interception, which stays in KitveiHakodeshLib.
/// </summary>
public sealed class HebrewBooksService : IDisposable
{
    /// <summary>The DI container disposes the singleton at shutdown: the typing sessions' timers.</summary>
    public void Dispose()
    {
        _typingSession.Dispose();
        _quickSearchTypingSession.Dispose();
    }

    /// <summary>Portable cache beside the exe (like WordConversionService's convert-cache),
    /// NOT %LOCALAPPDATA%. Passed to Core explicitly: left to itself Core would probe for the
    /// first writable app root, and the service deliberately keeps its data next to its
    /// binary.</summary>
    private static readonly string CacheDir =
        Path.Combine(global::KitveiHakodesh.Core.Common.AppFileLocator.DataRoot, "hb-cache");

    public const int DefaultLimit = CoreHebrewBooks.HebrewBooksCatalogDbQueries.DefaultSearchLimit;

    private readonly ILogger<HebrewBooksService> _logger;
    private readonly CoreHebrewBooks.HebrewBooksCatalogDbQueries? _catalog;
    private readonly CoreHebrewBooks.HebrewBooksDownloader _downloader;
    private readonly global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexes _folderIndexes;

    public HebrewBooksService(ILogger<HebrewBooksService> logger, HttpClient http,
        global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexes folderIndexes)
    {
        _logger = logger;
        _folderIndexes = folderIndexes;
        _downloader = new CoreHebrewBooks.HebrewBooksDownloader(http, CacheDir);

        string? path = CoreHebrewBooks.HebrewBooksCatalogDbQueries.Locate();
        if (path is null)
            logger.LogWarning("HebrewBooks catalog not found — catalog search will return empty.");
        else
            _catalog = new CoreHebrewBooks.HebrewBooksCatalogDbQueries(path);
    }

    /// <summary>The map last located and the seforim.db it belongs to. Re-located only when
    /// the library switches, so a book open costs one indexed lookup, not a shape probe.</summary>
    private sealed record EditionsMap(string? SeforimDbPath, CoreHebrewBooks.OtzariaHebrewBooksCatalogDbQueries? Map);

    // A reference swapped whole, so concurrent RPCs never see one library's path with another's map.
    private volatile EditionsMap _editionsMap = new(null, null);

    /// <summary>
    /// The HebrewBooks scans Otzaria's map links to this seforim.db book, best first. Empty
    /// when there is no map beside the library in use, or that library is Zayit's — its book
    /// ids are not the ones the map describes.
    /// </summary>
    public List<HebrewBooksEdition> EditionsOf(int bookId, string? localFolder)
    {
        try
        {
            var editions = CurrentMap()?.EditionsOf(bookId) ?? new List<HebrewBooksEdition>();
            foreach (var edition in editions)
                edition.IsOnDisk = _downloader.IsOnDisk(edition.Id.ToString(System.Globalization.CultureInfo.InvariantCulture), localFolder);
            return editions;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "getHebrewBooksEditions failed");
            return new List<HebrewBooksEdition>();
        }
    }

    /// <summary>The editions map of the library in use, or null when it has none.</summary>
    private CoreHebrewBooks.OtzariaHebrewBooksCatalogDbQueries? CurrentMap()
    {
        string? seforimDbPath = global::KitveiHakodesh.Core.Settings.SeforimDbPathResolver.Resolve().Path;
        var cached = _editionsMap;
        if (!string.Equals(cached.SeforimDbPath, seforimDbPath, StringComparison.OrdinalIgnoreCase))
        {
            cached = new EditionsMap(seforimDbPath, CoreHebrewBooks.OtzariaHebrewBooksCatalogDbQueries.LocateBeside(seforimDbPath));
            _editionsMap = cached;
        }
        return cached.Map;
    }

    /// <summary>The ids of the library's text books the map links this HebrewBooks scan to; empty when none or no map.</summary>
    public List<int> TextBooksOf(string? hbId)
    {
        if (!int.TryParse(hbId, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out int id)) return [];
        try
        {
            return CurrentMap()?.TextBooksOf(id) ?? [];
        }
        catch (Exception ex)   // an unreadable map must not hide the reader's own attachments or the name match
        {
            _logger.LogError(ex, "Reading the text books of HebrewBooks {Id} failed", id);
            return [];
        }
    }

    /// <summary>The HebrewBooks id of a {id}.pdf directly in the user's HebrewBooks folder or the app's cache; else null.</summary>
    public static string? BookIdOfFile(string path, string? localFolder)
    {
        int? id = string.IsNullOrWhiteSpace(localFolder) ? null : CoreHebrewBooks.HebrewBooksFileTitles.BookIdOf(path, localFolder);
        id ??= CoreHebrewBooks.HebrewBooksFileTitles.BookIdOf(path, CacheDir);
        return id?.ToString(System.Globalization.CultureInfo.InvariantCulture);
    }

    /// <summary>Outcome of an acquire: the resolved on-disk PDF path, or a reason it failed.
    /// Exactly one of Path / NotFound / Error is meaningful.</summary>
    /// <param name="Detail">Full failure detail (exception ToString, response facts) for the console only.</param>
    public readonly record struct HbAcquireResult(string? Path, bool NotFound, string? Error, string? Detail = null);

    /// <summary>Bytes received / total for an in-flight download of <paramref name="bookId"/>,
    /// or null when no download is active for it.</summary>
    public (long received, long total)? GetProgress(string bookId)
    {
        var progress = _downloader.Progress(bookId);
        return progress is null ? null : (progress.Received, progress.Total);
    }

    /// <summary>Abort an in-flight download of <paramref name="bookId"/> if one is running.
    /// Returns true when a download was actually cancelled. Safe to call when nothing is running.</summary>
    public bool Cancel(string bookId)
    {
        bool cancelled = _downloader.Cancel(bookId);
        if (cancelled)
            _logger.LogInformation("HebrewBooks {Id}: user cancel — aborting in-flight download", bookId);
        return cancelled;
    }

    /// <summary>The running search-as-you-type search (<c>hbSearch</c>); a newer one cancels it.</summary>
    private CancellationTokenSource? _latestSearch;

    /// <summary>The search-as-you-type memory of those searches: typing more narrows the last hits.</summary>
    private readonly CoreHebrewBooks.HebrewBooksCatalogSearchSession _typingSession = new();

    /// <summary>The same memory for the home / address bar quick search (it types too, apart from the page).</summary>
    private readonly CoreHebrewBooks.HebrewBooksCatalogSearchSession _quickSearchTypingSession = new();

    /// <summary>
    /// Catalog search. With <paramref name="supersedePrevious"/> (the HebrewBooks page and the
    /// add-from-HebrewBooks dialog, which search on every keystroke) this search cancels the one
    /// still running, which then answers <see cref="HbSearchResult.Superseded"/>, and narrows the
    /// previous hits when the new text only adds to them. The home quick search cancels its own
    /// searches (GlobalQuickSearchSessions) and passes <paramref name="quickSearch"/>: it narrows
    /// with its own typing memory.
    /// </summary>
    public HbSearchResult Search(string query, string? localFolder, int limit,
        bool supersedePrevious = false, CancellationToken ct = default, bool quickSearch = false)
    {
        if (_catalog is null) return new HbSearchResult();

        CancellationTokenSource? mine = null;
        if (supersedePrevious)
        {
            mine = CancellationTokenSource.CreateLinkedTokenSource(ct);
            // Cancel the previous search; its own finally disposes its source. A source it
            // already disposed throws here, and then there is nothing left to cancel.
            try { Interlocked.Exchange(ref _latestSearch, mine)?.Cancel(); }
            catch (ObjectDisposedException) { }
            ct = mine.Token;
        }

        try
        {
            return new HbSearchResult
            {
                Books = _catalog.Search(query, localFolder, limit, ct,
                    quickSearch ? _quickSearchTypingSession : supersedePrevious ? _typingSession : null),
            };
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            return new HbSearchResult { Superseded = true };
        }
        catch (Exception ex)
        {
            // Core throws on a real database failure (rule 4). The orchestrator is the layer
            // that decides the user sees an empty result list rather than a broken pane.
            _logger.LogError(ex, "hbSearch failed");
            return new HbSearchResult();
        }
        finally
        {
            if (mine != null)
            {
                // Still the latest: nothing else will cancel it. Either way its linked
                // registration on the request token is released here.
                Interlocked.CompareExchange(ref _latestSearch, null, mine);
                mine.Dispose();
            }
        }
    }

    public async Task<HbAcquireResult> AcquireAsync(string bookId, string? localFolder, bool allowDownload, CancellationToken ct)
    {
        var result = await _downloader.AcquireAsync(bookId, localFolder, allowDownload, ct).ConfigureAwait(false);
        if (result.Succeeded)
        {
            // A book just downloaded into the user's HebrewBooks folder: that folder's full-text index (if any) takes it in now.
            if (allowDownload && result.Path is not null) _folderIndexes.QueueUpdate(result.Path);
            return new HbAcquireResult(result.Path, false, null);
        }

        // Core answers with a typed failure; the dispatcher's wire shape predates it and still
        // distinguishes the same cases by string. Mapped here rather than at every call site.
        var mapped = result.Failure switch
        {
            // Upstream has no such book. NotFound, so the caller says so rather than showing
            // an error the user can do nothing about.
            CoreHebrewBooks.HebrewBookAcquireFailure.NotFoundUpstream => new HbAcquireResult(null, true, null),

            // Restore-only: not on disk and downloading was not allowed. Neither a miss nor an
            // error — the caller re-runs the download path.
            CoreHebrewBooks.HebrewBookAcquireFailure.NotCachedAndDownloadDisallowed => new HbAcquireResult(null, false, null),

            CoreHebrewBooks.HebrewBookAcquireFailure.Cancelled => new HbAcquireResult(null, false, "cancelled"),
            CoreHebrewBooks.HebrewBookAcquireFailure.Network => new HbAcquireResult(null, false, "network error"),
            CoreHebrewBooks.HebrewBookAcquireFailure.Stalled => new HbAcquireResult(null, false, "stalled"),

            // A malformed or absent id never reached the network, so it is OUR error, not
            // "the book does not exist" — the dispatcher checks NotFound first and would
            // otherwise tell the user a book they never named is missing.
            CoreHebrewBooks.HebrewBookAcquireFailure.InvalidBookId => new HbAcquireResult(null, false, "invalid book id"),

            // Core carries the bare status number; the sentence around it is the host's wording.
            // The frontend prefixes its own "the download failed:" so this is the reason only.
            CoreHebrewBooks.HebrewBookAcquireFailure.HttpStatus =>
                new HbAcquireResult(null, false, $"HTTP {result.HttpStatusCode}"),

            // Banner gets the exception's first line ("Type: message"); the console gets all of it.
            _ => new HbAcquireResult(null, false, result.Detail?.Split('\n')[0].Trim() ?? "download failed"),
        };
        return mapped with { Detail = $"{result.Failure}: {result.Detail}" };
    }

    /// <summary>Whether a HebrewBooks PDF is in the user's folder or the app cache.</summary>
    public bool IsOnDisk(string bookId, string? localFolder) => _downloader.IsOnDisk(bookId, localFolder);

    public List<string> CheckLocalFiles(IEnumerable<string> bookIds, string? localFolder) =>
        _downloader.WhichAreDownloaded(bookIds, localFolder);

}
