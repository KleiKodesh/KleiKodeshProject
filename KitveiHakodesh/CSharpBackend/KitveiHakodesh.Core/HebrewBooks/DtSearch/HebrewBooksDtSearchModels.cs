using KitveiHakodesh.Core.UserSpace;
using MessagePack;

namespace KitveiHakodesh.Core.HebrewBooks.DtSearch;

/// <summary>
/// Where the user's hbsearch.exe (the DT search of the HebrewBooks plugin for Otzaria, Y-PLONI/hbsearch) is and which HebrewBooks
/// library it serves. Both empty = found by themselves: the installed service's exe, and the library hbsearch finds on its own
/// (its saved drive, or a scan of every drive for HebrewBooks\App\Katalog.db).
/// </summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class HebrewBooksDtSearchConfig
{
    /// <summary>The hbsearch.exe the user chose; "" = the installed service's.</summary>
    public string ExePath { get; set; } = "";
    /// <summary>The HebrewBooks library folder (the one holding App\Katalog.db); "" = hbsearch finds it.</summary>
    public string DataRoot { get; set; } = "";
}

/// <summary>The DT search's state, for the HebrewBooks search page's index tab.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class HebrewBooksDtSearchStatus
{
    /// <summary>The exe of the installed hbsearch service ("" = not installed).</summary>
    public string InstalledExePath { get; set; } = "";
    /// <summary>The exe in use ("" = none found: the user has to choose one).</summary>
    public string ExePath { get; set; } = "";
    /// <summary>The installed service answers and is used (no copy of our own runs).</summary>
    public bool UsesInstalledService { get; set; }
    /// <summary>hbsearch answers.</summary>
    public bool Running { get; set; }
    /// <summary>At least one of its indexes is open: a search finds hits.</summary>
    public bool Searchable { get; set; }
    /// <summary>Still reading its indexes into memory (the first search is slower meanwhile).</summary>
    public bool WarmingUp { get; set; }
    /// <summary>hbsearch's own words when it cannot search (e.g. the library's drive is not connected).</summary>
    public string Reason { get; set; } = "";
    /// <summary>The library the hits' PDFs are opened from ("" = not found).</summary>
    public string DataRoot { get; set; } = "";
    /// <summary>Starting or asking hbsearch failed ("" = no error).</summary>
    public string Error { get; set; } = "";
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class HebrewBooksDtSearchStatusArgs
{
    public HebrewBooksDtSearchConfig Config { get; set; } = new();
    /// <summary>Start hbsearch when nothing answers (the page shows the DT search); false = only report.</summary>
    public bool Start { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class HebrewBooksDtSearchArgs
{
    public HebrewBooksDtSearchConfig Config { get; set; } = new();
    /// <summary>The search: the query as typed (hbsearch's own query language, not ours), distance, order, OCR look-alikes.</summary>
    public UserSpaceFolderIndexSearchOptions Options { get; set; } = new();
}

/// <summary>One book hbsearch found: a row of its /search stream.</summary>
public sealed record HebrewBooksDtSearchRow(string FileId, string SourceType, string RelativePath, int HitCount, int FirstHitPage);
