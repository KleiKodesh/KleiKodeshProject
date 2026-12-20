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
    /// null: the fixed words only. <paramref name="commentariesOf"/>: a base book's commentaries
    /// (a commentator named before a base is looked for only among them). <paramref name="isBaseBook"/>:
    /// the books a folio may address.</summary>
    public static Clue Read(string window, SeforimDbCatalogIndex? catalog, Func<long, IReadOnlyCollection<long>>? commentariesOf, Func<long, bool>? isBaseBook, CancellationToken ct)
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
            // a reference: the book's words right before a folio or chapter ("תוס' בכתובות ו.",
            // "בשבת קכב·", "(בכורות ה, א)"), the one nearest the quote first; the catalog reads
            // book + folio itself, as in the app's search box. Words with no folio name no book:
            // a bare word matches some title too often to mean anything.
            var raw = window.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            for (int at = raw.Length - 1; at > 0 && books.Count == 0; at--)
            {
                string? folio = FolioOf(raw[at], at + 1 < raw.Length ? raw[at + 1] : null);
                if (folio == null) continue;
                var before = new List<string>();
                for (int i = at - 1; i >= 0 && before.Count < MaxBookWords; i--)
                {
                    string w = raw[i].Trim('(', '[', ',');
                    if (w.Length == 0 || raw[i].EndsWith(')') || raw[i].EndsWith(':') || raw[i].EndsWith('.')
                        || Fillers.Contains(w, StringComparer.Ordinal) || IsFixed(w)) break;
                    before.Insert(0, w);
                    if (raw[i].StartsWith('(')) break;
                }
                if (before.Count == 0) continue;
                ct.ThrowIfCancellationRequested();
                try
                {
                    // the base: the word right before the folio ("כתובות ו.")
                    var baseWord = before.GetRange(before.Count - 1, 1);
                    CatalogTocHit? baseHit = null;
                    string baseName = "";
                    foreach (string name in Variants(baseWord))
                    {
                        // a folio addresses a base book (a tractate, the Rambam): never a later
                        // book whose title or TOC happens to hold the word
                        var hits = catalog.Search(name + " " + folio, ct).Where(h => isBaseBook == null || isBaseBook(h.BookId)).ToList();
                        // the book whose own title is the word ("שבת צד") before one whose TOC holds it
                        baseHit = hits.FirstOrDefault(h => TitleStartsWith(h, name)) ?? hits.FirstOrDefault();
                        if (baseHit != null) { baseName = name; break; }
                    }
                    if (baseHit == null) continue;
                    // a commentator named before it ("תוס' בכתובות", "ריטב"א בשבת"): one of that
                    // base's own commentaries, never a book elsewhere that matches the words
                    if (before.Count > 1 && commentariesOf != null)
                    {
                        var onBase = commentariesOf(baseHit.BookId);
                        var commentator = before.GetRange(0, before.Count - 1);
                        // with the base's name ("תוס' כתובות"), else the commentator alone
                        foreach (string name in Variants(commentator))
                        {
                            CatalogTocHit? hit = null;
                            foreach (string query in new[] { name + " " + baseName, name })
                            {
                                hit = catalog.Search(query, ct).FirstOrDefault(h => h.BookId != baseHit.BookId && onBase.Contains(h.BookId));
                                if (hit != null) break;
                            }
                            if (hit == null) continue;
                            books.Add(hit.BookId);
                            break;
                        }
                    }
                    books.Add(baseHit.BookId);
                }
                catch (ObjectDisposedException) { return new Clue(books, groups, window); }   // catalog swapped: no book now
            }
        }
        return new Clue(books, groups, window);
    }

    /// <summary>Words naming a book, read before a folio.</summary>
    private const int MaxBookWords = 3;

    /// <summary>Words that end a book name read backward ("וע' תוס'", "וכ"כ הר"ן").</summary>
    private static readonly string[] Fillers = { "ע'", "וע'", "ועי'", "עי'", "עיין", "ועיין", "כ'", "וכ'", "וכ\"כ", "וכן", "שם", "הנ\"ל", "ד\"ה", "סד\"ה", "בד\"ה", "ד'", "בד'", "דף", "בדף", "עמ'", "אות", "סי'", "סימן", "פ'", "פרק" };

    /// <summary>The hit's book title starts with <paramref name="name"/> (quote marks aside).</summary>
    private static bool TitleStartsWith(CatalogTocHit hit, string name)
    {
        static string Plain(string s) => new string(s.Where(c => c != '"' && c != '\'' && c != '״' && c != '׳').ToArray());
        return Plain(hit.FullTocPath).StartsWith(Plain(name), StringComparison.Ordinal);
    }

    /// <summary>The folio or chapter a word gives, as the catalog reads it ("ו." -> "ו", "קכב·" ->
    /// "קכב", "ה," before "א)" -> "ה א"), or null.</summary>
    private static string? FolioOf(string word, string? next)
    {
        string w = word.TrimStart('(');
        if (w.Length < 2) return null;
        char mark = w[^1];
        string letters = w[..^1];
        if (letters.Length == 0 || letters.Length > 4 || !letters.All(c => c >= 'א' && c <= 'ת')) return null;
        if (mark is '.' or ':' or '·') return letters;
        if (mark == ',' && next != null)
        {
            string n = next.TrimEnd(')', ',', '.', ':');
            if (n.Length is >= 1 and <= 3 && n.All(c => c >= 'א' && c <= 'ת')) return letters + " " + n;
        }
        return null;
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

    /// <summary>A fixed clue word ("תנן", "דכתיב"): it names a group, not a book.</summary>
    private static bool IsFixed(string w) => Fixed.Any(f => f.Words.Contains(w, StringComparer.Ordinal));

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
