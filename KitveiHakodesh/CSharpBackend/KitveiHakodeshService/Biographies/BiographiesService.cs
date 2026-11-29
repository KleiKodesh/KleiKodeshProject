using CoreBiographies = KitveiHakodesh.Core.Biographies;

namespace KitveiHakodeshService.Biographies;

/// <summary>
/// Transport wrapper over <see cref="CoreBiographies.BiographiesDbQueries"/>: finds the
/// database once and keeps a Core failure from taking the RPC down. Core's models go on the
/// wire as they are.
/// </summary>
public sealed class BiographiesService
{
    private readonly ILogger<BiographiesService> _logger;
    /// <summary>Swapped whole when an update lands (<see cref="UpdateAsync"/>); each call reads it once.</summary>
    private volatile CoreBiographies.BiographiesDbQueries? _db;
    private readonly CoreBiographies.BiographiesDbUpdater _updater;
    private readonly KitveiHakodeshService.SeforimDb.SeforimDbService _seforim;

    public BiographiesService(ILogger<BiographiesService> logger, KitveiHakodeshService.SeforimDb.SeforimDbService seforim, HttpClient http)
    {
        _logger = logger;
        _seforim = seforim;
        _updater = new CoreBiographies.BiographiesDbUpdater(http);
        // Not installed is a state, not a failure: Info says so and the widget shows "no data".
        string? path = CoreBiographies.BiographiesDbQueries.Locate();
        if (path is null)
            logger.LogWarning("Biographies database not found - the biographies widget will be empty.");
        else
            _db = new CoreBiographies.BiographiesDbQueries(path);
    }

    public CoreBiographies.BiographiesInfo Info() =>
        Query(db => db.Info(), "biographiesInfo") ?? new CoreBiographies.BiographiesInfo();

    public List<int> Search(string? query, int? eraId) =>
        Query(db => db.Search(query, eraId), "biographiesSearch") ?? [];

    public List<CoreBiographies.BiographyCard> Cards(List<int>? ids) =>
        Query(db => db.Cards(ids ?? []), "biographiesCards") ?? [];

    public CoreBiographies.BiographyDetails? Details(int id) =>
        Query(db => db.Details(id), "biographiesDetails");

    /// <summary>The library's books by the person (Core BiographyBookLinks); empty without the library.</summary>
    public List<int> BooksOf(int id) =>
        _seforim.HasDb ? Query(db => new CoreBiographies.BiographyBookLinks(db, _seforim.Queries).BooksOf(id), "biographyBooks") ?? [] : [];

    /// <summary>The person who wrote the book, when found for sure; null otherwise.</summary>
    public int? AuthorOf(int bookId)
    {
        var db = _db;
        if (db is null || !_seforim.HasDb) return null;
        try { return new CoreBiographies.BiographyBookLinks(db, _seforim.Queries).AuthorOf(bookId); }
        catch (Exception ex) { _logger.LogError(ex, "bookBiography failed"); return null; }
    }

    /// <summary>
    /// Downloads a newer Biographies.db when one is published (Core BiographiesDbUpdater) and
    /// switches to it at once - no restart. Called by the weekly update pass; throws on failure
    /// so the pass retries.
    /// </summary>
    public async Task UpdateAsync(CancellationToken ct)
    {
        var db = _db;
        string? installed = db is null ? null : CoreBiographies.BiographiesDbQueries.ReadRelease(db.DatabasePath);
        string? downloaded = await _updater.UpdateAsync(installed, ct);
        if (downloaded is null) return;
        string? path = CoreBiographies.BiographiesDbQueries.Locate();
        if (path is not null) _db = new CoreBiographies.BiographiesDbQueries(path);
        _logger.LogInformation("Biographies updated: {Path}", path);
    }

    /// <summary>
    /// Runs one Core lookup. Core throws on a real failure; this is the layer that decides the
    /// user sees an empty result instead of a broken widget. Null when absent or failed.
    /// </summary>
    private T? Query<T>(Func<CoreBiographies.BiographiesDbQueries, T> lookup, string op) where T : class?
    {
        var db = _db;
        if (db is null) return null;
        try { return lookup(db); }
        catch (Exception ex) { _logger.LogError(ex, "{Op} failed", op); return null; }
    }
}
