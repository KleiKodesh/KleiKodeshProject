using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using KitveiHakodesh.Core.SeforimDbCatalog;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch;

/// <summary>
/// What the text before a quote says about its source: a book named there (looked up in the
/// catalog index, literal matches only: "תוס' בכתובות", "במשנה ברכות") and the fixed words that
/// name a group of books ("דכתיב" the Tanach, "תנן" the Mishna, "תניא" a Baraita, "איתא" the
/// Talmud). Autocomplete looks in those first.
/// </summary>
public static class SeforimDbCompletionClues
{
    /// <summary>The clue read from a text: books named, and base-rank groups named (indexes into
    /// SeforimDbQueries' base ranks: 0 Tanach, 1 Mishna, 2 Tosefta, 3 Bavli, 4 Yerushalmi,
    /// 5 Midrash, 6 Halacha).</summary>
    public sealed record Clue(IReadOnlyList<long> Books, IReadOnlyList<int> Groups, string Window)
    {
        public static readonly Clue None = new(Array.Empty<long>(), Array.Empty<int>(), "");

        /// <summary>A key that changes when the places it names change.</summary>
        public string Key => string.Join(",", Books) + "|" + string.Join(",", Groups);
    }

    /// <summary>Words before a quote that are read as its source (enough for "תוספות בכתובות ו.
    /// ד"ה אמטלטלי").</summary>
    private const int WindowWords = 8;

    /// <summary>Words typed with no opening quote mark: the last ones are taken as the quote.</summary>
    private const int QuoteWords = 6;

    /// <summary>Longest span of window words searched in the catalog.</summary>
    private const int MaxSpan = 4;

    private static readonly (string[] Words, int[] Groups)[] Fixed =
    {
        (new[] { "דכתיב", "כדכתיב", "כתיב", "שנאמר", "ככתוב", "שנא'", "דכתי'", "קרא" }, new[] { 0 }),
        (new[] { "תנן", "שנינו", "במשנה", "מתני'", "במתני'", "דתנן", "כדתנן" }, new[] { 1 }),
        (new[] { "תניא", "דתניא", "כדתניא", "ת\"ר", "ת״ר", "בברייתא" }, new[] { 3, 2 }),
        (new[] { "איתא", "בגמרא", "בגמ'", "גמרא", "אמרינן" }, new[] { 3 }),
        (new[] { "בירושלמי", "ירושלמי" }, new[] { 4 }),
        (new[] { "במדרש", "מדרש", "ובמדרש" }, new[] { 5 }),
    };

    /// <summary>The part of <paramref name="text"/> that may name the source of what is being
    /// typed: the words before an open quote mark, or else before the last few words.</summary>
    public static string WindowOf(string text)
    {
        int open = OpenQuote(text);
        string before;
        if (open >= 0) before = text[..open];
        else
        {
            var words = text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            if (words.Length <= QuoteWords) return "";
            before = string.Join(" ", words.Take(words.Length - QuoteWords));
        }
        var tail = before.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
        return string.Join(" ", tail.Skip(Math.Max(0, tail.Length - WindowWords)));
    }

    /// <summary>Reads the clue of a window (<see cref="WindowOf"/>); <paramref name="catalog"/>
    /// null: the fixed words only.</summary>
    public static Clue Read(string window, SeforimDbCatalogIndex? catalog, CancellationToken ct)
    {
        if (window.Length == 0) return Clue.None;
        var words = window.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries)
            .Select(w => w.Trim('(', ')', '[', ']', ',', ';', ':', '-', '–')).Where(w => w.Length > 0).ToList();
        var groups = new List<int>();
        foreach (string w in words)
            foreach (var (names, g) in Fixed)
                if (names.Contains(w, StringComparer.Ordinal))
                    foreach (int x in g) if (!groups.Contains(x)) groups.Add(x);

        var books = new List<long>();
        if (catalog != null)
        {
            // the span nearest the quote first, longest first: "תוס' בכתובות" before "בכתובות"
            for (int end = words.Count; end > 0 && books.Count == 0; end--)
                for (int len = Math.Min(MaxSpan, end); len >= 1 && books.Count == 0; len--)
                {
                    ct.ThrowIfCancellationRequested();
                    var span = words.Skip(end - len).Take(len).ToList();
                    if (span.All(IsFixedOrShort)) continue;
                    foreach (string query in Variants(span))
                    {
                        CatalogTocHit? hit;
                        try { hit = catalog.Search(query, ct).FirstOrDefault(h => h.IsLiteral); }
                        catch (ObjectDisposedException) { return new Clue(books, groups, window); }   // catalog swapped: no book now
                        if (hit == null) continue;
                        books.Add(hit.BookId);
                        break;
                    }
                }
        }
        return new Clue(books, groups, window);
    }

    /// <summary>The span as typed, and with the first word's joined prefix letter (ב ו ד כ ל ש)
    /// left out ("בכתובות" -> "כתובות").</summary>
    private static IEnumerable<string> Variants(List<string> span)
    {
        yield return string.Join(" ", span);
        string first = span[0];
        if (first.Length > 2 && "בודכלש".IndexOf(first[0]) >= 0)
            yield return string.Join(" ", new[] { first[1..] }.Concat(span.Skip(1)));
    }

    /// <summary>A word that names no book by itself: a fixed clue word, or one or two letters
    /// (a folio or chapter mark such as "ו." or "ד"ה").</summary>
    private static bool IsFixedOrShort(string w) =>
        w.Count(char.IsLetter) <= 2 || Fixed.Any(f => f.Words.Contains(w, StringComparer.Ordinal));

    /// <summary>The index of an opening quote mark not closed yet (after a space, a bracket or a
    /// colon, or at the start), or -1.</summary>
    private static int OpenQuote(string text)
    {
        int open = -1;
        for (int i = 0; i < text.Length; i++)
        {
            if (text[i] != '"' && text[i] != '״' && text[i] != '“' && text[i] != '„') continue;
            bool opening = i == 0 || char.IsWhiteSpace(text[i - 1]) || "([:".IndexOf(text[i - 1]) >= 0;
            if (open < 0 && opening) open = i;
            // the last letter typed may be an abbreviation's mark ("רש" before "י"): not a close yet
            else if (open >= 0 && i + 1 < text.Length && !char.IsLetter(text[i + 1])) open = -1;
        }
        return open;
    }
}
