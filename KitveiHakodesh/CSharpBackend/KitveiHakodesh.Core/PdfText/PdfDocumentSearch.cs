using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.UserSpace;
using MessagePack;

namespace KitveiHakodesh.Core.PdfText;

/// <summary>A <see cref="PdfDocumentSearch.Search"/> request: the PDF file, the typed query, and the scanned range.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfDocumentSearchArgs
{
    public string Path { get; set; } = "";
    public string Query { get; set; } = "";
    public bool MatchCase { get; set; }
    public int FromPage { get; set; }
    public int MaxPages { get; set; }
    /// <summary>Read the query in the library search's query language (several words or operator signs).</summary>
    public bool Language { get; set; }
    public int? MaxWordDistance { get; set; }
    public bool RequireOrdered { get; set; }
}

/// <summary>One bounded step of the in-document PDF search (as FastDocView's): the pages of the scanned range that hold the
/// query, ascending (0-based), with each page's match count. <see cref="NextPage"/>: where the next step starts;
/// <see cref="ReachedEnd"/>: the last page was scanned. <see cref="Words"/>: what a query-language search matched (the
/// reader marks these, never the typed text); <see cref="Language"/> false for a plain substring search.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfDocumentSearchResult
{
    public int PageCount { get; set; }
    public int[] HitPages { get; set; } = [];
    public int[] HitCounts { get; set; } = [];
    public int NextPage { get; set; }
    public bool ReachedEnd { get; set; }
    public string[] Words { get; set; } = [];
    public bool Language { get; set; }
}

/// <summary>
/// The PDF reader's in-document search, in the service: the page texts come from <see cref="PdfSearchTextStore"/> (PDFium,
/// read once per file version and saved beside the app), never from the reader's pdf.js, so a search never competes with
/// drawing the pages. One plain word: every occurrence as a substring, with the book view's normalization
/// (<see cref="SeforimDbLineTextScan"/>); several words or operator signs: the library search's query language, the same
/// compiled query as the folder search and FastDocView (<see cref="UserSpaceFolderSearchQuery"/>).
/// </summary>
public static class PdfDocumentSearch
{
    /// <summary>Most pages one step scans.</summary>
    public const int MaxPagesPerStep = 500;
    /// <summary>Pages read from the index (or by PDFium) at a time.</summary>
    private const int PagesPerRead = 4;
    /// <summary>A step ends after this long (with at least one read done).</summary>
    private const int StepBudgetMs = 120;

    public static PdfDocumentSearchResult Search(string path, string query, bool matchCase, int fromPage, int maxPages,
                                                 bool language, int maxWordDistance, bool requireOrdered, CancellationToken cancel = default)
    {
        int pageCount = PdfSearchTextStore.PageCount(path);
        int first = Math.Clamp(fromPage, 0, pageCount);
        int end = Math.Min(pageCount, first + Math.Clamp(maxPages, 1, MaxPagesPerStep));

        var hits = new List<int>();
        var counts = new List<int>();
        UserSpaceFolderSearchQuery? compiled = language
            ? UserSpaceFolderSearchQuery.TryCompile(query ?? "", maxWordDistance, requireOrdered, collectWords: true)
            : null;
        string needle = compiled is null ? SeforimDbLineTextScan.NormalizeQuery(query ?? "") : "";
        if (!matchCase) needle = needle.ToLowerInvariant();
        SeforimDbLineTextScan.Matcher? matcher = needle.Length > 0 ? new SeforimDbLineTextScan.Matcher(needle) : null;

        // Pages in small reads, the step ending after StepBudgetMs: the first answer (the page in view) comes back at
        // once even when PDFium still has to read the pages; pages already in the index cost almost nothing.
        var clock = System.Diagnostics.Stopwatch.StartNew();
        int next = first;
        while (next < end && (compiled is not null || matcher is not null))
        {
            string[] texts = PdfSearchTextStore.Pages(path, next, Math.Min(PagesPerRead, end - next), cancel);
            for (int i = 0; i < texts.Length; i++)
            {
                int n;
                if (compiled is not null)
                    n = compiled.CountMatches(texts[i]) > 0 ? Math.Max(1, compiled.MatchRanges(texts[i]).Length / 2) : 0;
                else
                {
                    string text = SeforimDbLineTextScan.PlainSearchText(texts[i]);
                    n = SeforimDbLineTextScan.CountInPlain(matchCase ? text : text.ToLowerInvariant(), matcher!);
                }
                if (n == 0) continue;
                hits.Add(next + i);
                counts.Add(n);
            }
            next += texts.Length;
            if (texts.Length == 0 || clock.ElapsedMilliseconds >= StepBudgetMs) break;
        }
        if (compiled is null && matcher is null) next = end;
        return new PdfDocumentSearchResult
        {
            PageCount = pageCount,
            HitPages = hits.ToArray(),
            HitCounts = counts.ToArray(),
            NextPage = next,
            ReachedEnd = next >= pageCount,
            Words = compiled?.TakeWords() ?? [],
            Language = compiled is not null,
        };
    }
}
