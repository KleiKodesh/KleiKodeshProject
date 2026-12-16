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
    /// <summary>Set: a plain search over these 0-based pages only (the previous query's hit pages, for a query typed on).</summary>
    public int[]? Pages { get; set; }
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
/// The PDF reader's in-document search, in the service: the page texts are read with PDFium step by step (nothing saved
/// or kept), never from the reader's pdf.js, so a search never competes with
/// drawing the pages. Plain text: every place its words stand in order, next to each other (one word: a substring), matched as
/// the book view matches (<see cref="SeforimDbLineTextScan.PhraseWords"/>); asked for (<see cref="PdfDocumentSearchArgs.Language"/>:
/// operators, or a folder search's query opened with its hit): the library search's query language, the same compiled query
/// as the folder search and FastDocView (<see cref="UserSpaceFolderSearchQuery"/>).
/// </summary>
public static class PdfDocumentSearch
{
    /// <summary>Most pages one step scans.</summary>
    public const int MaxPagesPerStep = 500;
    /// <summary>Pages read by PDFium at a time.</summary>
    private const int PagesPerRead = 4;
    /// <summary>A step ends after this long (with at least one read done).</summary>
    private const int StepBudgetMs = 120;

    public static PdfDocumentSearchResult Search(string path, string query, bool matchCase, int fromPage, int maxPages,
                                                 bool language, int maxWordDistance, bool requireOrdered, CancellationToken cancel = default)
    {
        int pageCount = PdfiumOpenFiles.Use(path, PdfiumNative.GetPageCount);
        int first = Math.Clamp(fromPage, 0, pageCount);
        int end = Math.Min(pageCount, first + Math.Clamp(maxPages, 1, MaxPagesPerStep));

        var hits = new List<int>();
        var counts = new List<int>();
        UserSpaceFolderSearchQuery? compiled = language
            ? UserSpaceFolderSearchQuery.TryCompile(query ?? "", maxWordDistance, requireOrdered, collectWords: true)
            : null;
        SeforimDbLineTextScan.Matcher? matcher = compiled is null ? PlainMatcher(query, matchCase) : null;

        // Pages in small reads, the step ending after StepBudgetMs: the first answer (the page in view) comes back at once.
        var clock = System.Diagnostics.Stopwatch.StartNew();
        int next = first;
        while (next < end && (compiled is not null || matcher is not null))
        {
            string[] texts = ReadPages(path, next, Math.Min(PagesPerRead, end - next), cancel);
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

    /// <summary>The matcher of plain text (its words in order, next to each other); null when there is nothing to match.</summary>
    private static SeforimDbLineTextScan.Matcher? PlainMatcher(string? query, bool matchCase)
    {
        string[] words = SeforimDbLineTextScan.PhraseWords(query ?? "");
        if (!matchCase) for (int i = 0; i < words.Length; i++) words[i] = words[i].ToLowerInvariant();
        return words.Length > 0 ? new SeforimDbLineTextScan.Matcher(words) : null;
    }

    /// <summary>
    /// A plain search over the listed 0-based pages only (ascending; others skipped): a query typed on from a finished
    /// search can match only on the previous query's hit pages, so only those are read again. One call, all listed pages.
    /// </summary>
    public static PdfDocumentSearchResult SearchPages(string path, string query, bool matchCase, int[] pages, CancellationToken cancel = default)
    {
        int pageCount = PdfiumOpenFiles.Use(path, PdfiumNative.GetPageCount);
        var hits = new List<int>();
        var counts = new List<int>();
        if (PlainMatcher(query, matchCase) is { } matcher)
        {
            var listed = new List<int>(pages.Length);
            foreach (int page in pages)
                if (page >= 0 && page < pageCount && (listed.Count == 0 || page > listed[^1])) listed.Add(page);
            for (int at = 0; at < listed.Count; at += PagesPerRead)
            {
                cancel.ThrowIfCancellationRequested();
                int take = Math.Min(PagesPerRead, listed.Count - at);
                var numbers = new List<int>(take);
                for (int i = 0; i < take; i++) numbers.Add(listed[at + i] + 1);
                string?[] read = PdfiumTextExtractor.ExtractPages(path, numbers, cancel);
                for (int i = 0; i < read.Length; i++)
                {
                    string text = SeforimDbLineTextScan.PlainSearchText(read[i] ?? "");
                    int n = SeforimDbLineTextScan.CountInPlain(matchCase ? text : text.ToLowerInvariant(), matcher);
                    if (n == 0) continue;
                    hits.Add(listed[at + i]);
                    counts.Add(n);
                }
            }
        }
        return new PdfDocumentSearchResult { PageCount = pageCount, HitPages = hits.ToArray(), HitCounts = counts.ToArray(), NextPage = -1, ReachedEnd = true };
    }

    /// <summary>The raw text of the 0-based pages <paramref name="first"/>..+<paramref name="count"/>-1, read now with PDFium
    /// ("" for a page it could not read). Nothing is kept: no file, no cache.</summary>
    private static string[] ReadPages(string path, int first, int count, CancellationToken cancel)
    {
        var numbers = new List<int>(count);
        for (int i = 0; i < count; i++) numbers.Add(first + i + 1);
        string?[] read = PdfiumTextExtractor.ExtractPages(path, numbers, cancel);
        var texts = new string[read.Length];
        for (int i = 0; i < read.Length; i++) texts[i] = read[i] ?? "";
        return texts;
    }
}
