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
    private readonly CoreBiographies.BiographiesDbQueries? _db;

    public BiographiesService(ILogger<BiographiesService> logger)
    {
        _logger = logger;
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

    /// <summary>
    /// Runs one Core lookup. Core throws on a real failure; this is the layer that decides the
    /// user sees an empty result instead of a broken widget. Null when absent or failed.
    /// </summary>
    private T? Query<T>(Func<CoreBiographies.BiographiesDbQueries, T> lookup, string op) where T : class
    {
        if (_db is null) return null;
        try { return lookup(_db); }
        catch (Exception ex) { _logger.LogError(ex, "{Op} failed", op); return null; }
    }
}
