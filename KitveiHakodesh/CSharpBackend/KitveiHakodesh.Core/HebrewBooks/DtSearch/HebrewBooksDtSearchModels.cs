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
    /// <summary>This hbsearch needs a port Windows has not allowed the user yet (<see cref="HebrewBooksDtSearchHost.AllowPortAsync"/>).</summary>
    public bool NeedsPortPermission { get; set; }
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
    /// <summary>The search: the query in hbsearch's own query language (not ours), distance, order, OCR look-alikes.</summary>
    public UserSpaceFolderIndexSearchOptions Options { get; set; } = new();
    public HebrewBooksDtSearchSwitches Switches { get; set; } = new();
}

/// <summary>hbsearch's switches: each for the whole query (what it has per word are signs in the query itself).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class HebrewBooksDtSearchSwitches
{
    /// <summary>Spelling variants.</summary>
    public bool Spelling { get; set; }
    /// <summary>A number's gematria and a gematria's number.</summary>
    public bool Gematria { get; set; }
    /// <summary>A number word's masculine and feminine forms.</summary>
    public bool NumberGender { get; set; }
    /// <summary>The Aramaic of a Hebrew word and the other way round.</summary>
    public bool Aramaic { get; set; }
    /// <summary>What an abbreviation stands for.</summary>
    public bool Abbreviations { get; set; }
    /// <summary>Leave out the user's own files (the library's Personal folder).</summary>
    public bool SkipPersonal { get; set; }
    /// <summary>The books' order: hitcount, bookname, author, place, year or id.</summary>
    public string Sort { get; set; } = "hitcount";
}

/// <summary>Where in one found book its first hit is: hbsearch's /search rows do not say (their firstHitPage is always null).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class HebrewBooksDtSearchHitPageArgs
{
    public HebrewBooksDtSearchArgs Search { get; set; } = new();
    /// <summary>The book's PDF, as its hit named it.</summary>
    public string Path { get; set; } = "";
    /// <summary>The search in our own query language: finds the hit's words on the page.</summary>
    public string BookQuery { get; set; } = "";
    /// <summary>Its word distance (a distance typed in the query stands in place of the panel's).</summary>
    public int BookDistance { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class HebrewBooksDtSearchHitPage
{
    /// <summary>1-based; 0 = hbsearch could not say.</summary>
    public int Page { get; set; }
    /// <summary>The hit's word positions on the page (<see cref="FtsLib.Tokenization.WordPositions"/>); empty = not found there.</summary>
    public int[] Positions { get; set; } = [];
}

/// <summary>Windows does not let this user serve on the port an hbsearch without --listen needs.</summary>
public sealed class HebrewBooksDtSearchPortException() : Exception("Windows has not allowed the DT search its port yet: allow it on the search page.");

/// <summary>The library is not there now, e.g. its drive is not connected.</summary>
public sealed class HebrewBooksDtSearchNoLibraryException() : Exception("The HebrewBooks library folder (the one holding App\\Katalog.db) was not found: is its drive connected?");

/// <summary>A started hbsearch.exe and what it prints.</summary>
public sealed record HebrewBooksDtSearchProcess(System.Diagnostics.Process Process, TextReader Output, TextReader Errors);

/// <summary>One book hbsearch found: a row of its /search stream.</summary>
public sealed record HebrewBooksDtSearchRow(string FileId, string SourceType, string RelativePath, int HitCount);
