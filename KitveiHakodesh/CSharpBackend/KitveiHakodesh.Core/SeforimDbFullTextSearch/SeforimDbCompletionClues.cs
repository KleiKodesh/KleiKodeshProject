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
    public static string WindowOf(string text) => ContextOf(text).Window;

    /// <summary><see cref="WindowOf"/>, and the text before the window.</summary>
    public static (string Earlier, string Window) ContextOf(string text)
    {
        int open = OpenQuote(text);
        string before;
        if (open >= 0) before = text[..open];
        else
        {
            var words = text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            if (words.Length <= QuoteWords) return ("", "");
            before = string.Join(" ", words.Take(words.Length - QuoteWords));
        }
        var tail = before.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
        int start = Math.Max(0, tail.Length - WindowWords);
        return (string.Join(" ", tail.Take(start)), string.Join(" ", tail.Skip(start)));
    }

    /// <summary>Reads the clue of a window (<see cref="WindowOf"/>); <paramref name="catalog"/>
    /// null: the fixed words only. <paramref name="earlier"/>: the text before the window (a
    /// reference giving only a folio takes its base from the one before it there). <paramref name="commentariesOf"/>: a base book's commentaries
    /// (a commentator named before a base is looked for only among them). <paramref name="isBaseBook"/>:
    /// the books a folio may address.</summary>
    public static Clue Read(string window, string earlier, SeforimDbCatalogIndex? catalog, Func<long, IReadOnlyCollection<long>>? commentariesOf, Func<long, bool>? isBaseBook, CancellationToken ct)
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
            var windowWords = window.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            var raw = (earlier + " " + window).Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            int referenceAt = -1;
            int windowStart = raw.Length - windowWords.Length;
            try
            {
                for (int at = raw.Length - 1; at > windowStart && books.Count == 0; at--)
                {
                    var r = Reference(raw, at, catalog, isBaseBook, ct);
                    if (r == null) continue;
                    referenceAt = at;
                    var (before, baseHit, baseName) = r.Value;
                    var commentator = baseHit != null ? before.GetRange(0, before.Count - 1) : before;
                    if (baseHit == null)
                    {
                        // a folio with no base ("בתוס' קב:"): the base of the reference before it
                        for (int back = at - 1; back > 0 && baseHit == null; back--)
                        {
                            var e = Reference(raw, back, catalog, isBaseBook, ct);
                            if (e?.Base != null) (baseHit, baseName) = (e.Value.Base, e.Value.BaseName);
                        }
                        if (baseHit == null) continue;
                    }
                    // a commentator named before it ("תוס' בכתובות", "ריטב"א בשבת"): one of that
                    // base's own commentaries, never a book elsewhere that matches the words
                    if (commentator.Count > 0 && commentariesOf != null)
                    {
                        var onBase = commentariesOf(baseHit.BookId);
                        // with the base's name ("תוס' כתובות"), else the commentator alone
                        // the words nearest the base first ("אמנם בתוס'": "תוס'", then both)
                        var names = Enumerable.Range(1, commentator.Count)
                            .SelectMany(n => Variants(commentator.GetRange(commentator.Count - n, n)));
                        foreach (string name in names)
                        {
                            CatalogTocHit? hit = null;
                            foreach (string query in new[] { name + " " + baseName, name })
                            {
                                var onIt = catalog.Search(query, ct).Where(h => h.BookId != baseHit.BookId && onBase.Contains(h.BookId)).ToList();
                                // the commentary whose own title names him ("תוספות על כתובות")
                                // before a collection that quotes him ("קובץ שיטות קמאי")
                                hit = onIt.FirstOrDefault(h => TitleHolds(h, name)) ?? onIt.FirstOrDefault();
                                if (hit != null) break;
                            }
                            if (hit == null) continue;
                            books.Add(hit.BookId);
                            break;
                        }
                    }
                    books.Add(baseHit.BookId);
                }
            }
            catch (ObjectDisposedException) { return new Clue(books, groups, window); }   // catalog swapped: no book now
            // a base alone, and a commentator named after its reference ("בגמ' שבת (יד.) ... ופרש"י שם"): that
            // commentary first
            if (books.Count == 1 && referenceAt >= 0 && commentariesOf != null)
            {
                try
                {
                    string after = string.Join(" ", raw.Skip(referenceAt + 1)) + " ";
                    if (CommentatorNamed(after, commentariesOf(books[0]), catalog, ct) is long named) books.Insert(0, named);
                }
                catch (ObjectDisposedException) { }
            }
            // no reference before the quote, but a commentator named there ("וברש"י "...") on the tractate named last
            // earlier in the paragraph ("גמ' חולין ... וברש"י"): that commentary, then the tractate
            if (books.Count == 0 && commentariesOf != null)
            {
                try
                {
                    for (int at = windowStart; at > 0 && books.Count == 0; at--)
                    {
                        if (Reference(raw, at, catalog, isBaseBook, ct)?.Base is not { } baseHit) continue;
                        var on = commentariesOf(baseHit.BookId);
                        if (CommentatorNamed(window + " ", on, catalog, ct) is long named)
                        {
                            books.Add(named);
                            books.Add(baseHit.BookId);
                        }
                        break;
                    }
                }
                catch (ObjectDisposedException) { }
            }
        }
        return new Clue(books, groups, window);
    }

    /// <summary>The reference whose folio is word <paramref name="at"/>: the name words before
    /// it, and the base book the last of them names with that folio (null: no base there, e.g.
    /// "בתוס' קב:"). Null when the word is no folio or no name precedes it.</summary>
    private static (List<string> Before, CatalogTocHit? Base, string BaseName)? Reference(
        string[] raw, int at, SeforimDbCatalogIndex catalog, Func<long, bool>? isBaseBook, CancellationToken ct)
    {
        string? folio = FolioOf(raw[at], at + 1 < raw.Length ? raw[at + 1] : null);
        if (folio == null)
        {
            // a tractate named after "גמ'" / "מסכת" with no folio ("גמ' חולין"): its own title only
            if (at == 0 || !Markers.Contains(raw[at - 1].Trim('(', '[', ','), StringComparer.Ordinal)) return null;
            string word = raw[at].Trim('(', ')', '[', ']', ',', ';', ':', '.', '"', '״');
            if (word.Count(char.IsLetter) < 2) return null;
            ct.ThrowIfCancellationRequested();
            foreach (string name in Variants(new List<string> { word }))
            {
                var titled = catalog.Search(name, ct).FirstOrDefault(h => (isBaseBook == null || isBaseBook(h.BookId)) && TitleStartsWith(h, name));
                if (titled != null) return (new List<string> { word }, titled, name);
            }
            return null;
        }
        var before = new List<string>();
        for (int i = at - 1; i >= 0 && before.Count < MaxBookWords; i--)
        {
            string w = raw[i].Trim('(', '[', ',');
            if (Fillers.Contains(w, StringComparer.Ordinal)) continue;   // "בד' קב:": the name is before it
            if (Markers.Contains(w, StringComparer.Ordinal)) break;     // "בגמ' שבת (יד.)": not a commentator
            if (w.Count(char.IsLetter) < 2) break;   // "(אות ג, דף קו.": a mark, not a name
            if (w.Length == 0 || raw[i].EndsWith(')') || raw[i].EndsWith(':') || raw[i].EndsWith('.') || IsFixed(w)) break;
            before.Insert(0, w);
            if (raw[i].StartsWith('(')) break;
        }
        if (before.Count == 0) return null;
        ct.ThrowIfCancellationRequested();
        // a folio addresses a base book (a tractate, the Rambam): never a later book whose title
        // or TOC happens to hold the word. A book whose own title is the word wins, in any form
        // ("בשבת" -> "שבת"), over one whose TOC holds it.
        (CatalogTocHit Hit, string Name)? fallback = null;
        foreach (string name in Variants(before.GetRange(before.Count - 1, 1)))
        {
            var hits = catalog.Search(name + " " + folio, ct).Where(h => isBaseBook == null || isBaseBook(h.BookId)).ToList();
            var titled = hits.FirstOrDefault(h => TitleStartsWith(h, name));
            if (titled != null) return (before, titled, name);
            if (fallback == null && hits.Count > 0) fallback = (hits[0], name);
        }
        return fallback is { } f ? (before, f.Hit, f.Name) : (before, null, "");
    }

    /// <summary>Finished words read back from the caret for a commentator's name.</summary>
    private const int NameWords = 12;

    /// <summary>
    /// A commentator named in the text before the caret ("כתב רש"י אמר רבי יצחק"), among
    /// <paramref name="commentaries"/> (the notebook book's): the nearest finished word whose catalog
    /// hit is one of them and whose title holds the name. Null when none.
    /// </summary>
    public static long? CommentatorNamed(string text, IReadOnlyCollection<long> commentaries, SeforimDbCatalogIndex catalog, CancellationToken ct)
    {
        if (commentaries.Count == 0) return null;
        var words = text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).ToList();
        if (words.Count > 0 && text.Length > 0 && !char.IsWhiteSpace(text[^1])) words.RemoveAt(words.Count - 1);   // half typed
        try
        {
            foreach (string raw in Enumerable.Reverse(words).Take(NameWords))
            {
                string w = raw.Trim('(', ')', '[', ']', ',', ';', ':', '.', '"', '״');
                if (w.Count(char.IsLetter) < 2 || Fillers.Contains(w, StringComparer.Ordinal) || IsFixed(w)) continue;
                foreach (string name in Variants(new List<string> { w }))
                {
                    ct.ThrowIfCancellationRequested();
                    var hit = catalog.Search(name, ct).FirstOrDefault(h => commentaries.Contains(h.BookId) && TitleHolds(h, name));
                    if (hit != null) return hit.BookId;
                }
            }
        }
        catch (ObjectDisposedException) { }   // catalog swapped: none now
        return null;
    }

    /// <summary>
    /// The book a document is on, by its own name and its folders' ("22בבא קמא/מרובה/חבורה 3.docx"):
    /// the nearest name holding a base book's whole title. <paramref name="ranks"/> are the base
    /// groups in the order they win ties (the Bavli first; a name with "משנ" / "ירושלמי" picks those).
    /// Null when no name holds one.
    /// </summary>
    public static long? BookOfDocumentPath(string path, SeforimDbCatalogIndex catalog, IReadOnlyList<IReadOnlyCollection<long>> ranks, CancellationToken ct)
    {
        var names = path.Replace('\\', '/').Split('/', StringSplitOptions.RemoveEmptyEntries).Reverse().Take(4).ToList();
        if (names.Count == 0) return null;
        names[0] = Path.GetFileNameWithoutExtension(names[0]);
        // full and short spelling alike ("קדושין" / "קידושין", "ידיים" / "ידים")
        static string Plain(string s) => new string(s.Where(c => c is not ('"' or '\'' or '״' or '׳' or 'י' or 'ו' or ' ')).ToArray());
        try
        {
            // a folder named by its tractate alone ("22בבא קמא") first, then names nearest first
            var ordered = names.Where(n => IsTitleOnly(n)).Concat(names).ToList();
            bool IsTitleOnly(string n) => n.TrimStart('0', '1', '2', '3', '4', '5', '6', '7', '8', '9').Split(' ', StringSplitOptions.RemoveEmptyEntries).Length is 1 or 2
                && char.IsDigit(n[0]);
            foreach (string rawName in ordered)
            {
                string name = rawName.Replace("''", "\"");
                var words = name.Split(new[] { ' ', '_', '-', ',', '.', '(', ')' }, StringSplitOptions.RemoveEmptyEntries)
                    .Select(w => w.TrimStart('0', '1', '2', '3', '4', '5', '6', '7', '8', '9')).Where(w => w.Count(char.IsLetter) >= 2).ToList();
                var order = ranks.ToList();
                if (name.Contains("ירושלמי")) order = order.OrderBy(r => r == ranks.ElementAtOrDefault(4) ? 0 : 1).ToList();
                else if (name.Contains("משנ")) order = order.OrderBy(r => r == ranks.ElementAtOrDefault(1) ? 0 : 1).ToList();
                else order = order.OrderBy(r => r == ranks.ElementAtOrDefault(3) ? 0 : 1).ToList();
                foreach (int length in new[] { 3, 2, 1 })
                    for (int i = 0; i + length <= words.Count; i++)
                        foreach (string variant in Variants(words.GetRange(i, length)))
                        {
                            ct.ThrowIfCancellationRequested();
                            var hits = catalog.Search(variant, ct).Where(h => Plain(h.FullTocPath.Split(" / ")[0]) == Plain(variant)).ToList();
                            foreach (var rank in order)
                                if (hits.FirstOrDefault(h => rank.Contains(h.BookId)) is { } hit) return hit.BookId;
                        }
            }
        }
        catch (ObjectDisposedException) { }
        return null;
    }

    /// <summary>Words before a tractate named with no folio ("גמ' חולין", "במסכת ברכות").</summary>
    private static readonly string[] Markers = { "גמ'", "בגמ'", "גמרא", "בגמרא", "מסכת", "במסכת", "מס'", "במס'", "בגמ", "גמ" };

    /// <summary>Words naming a book, read before a folio.</summary>
    private const int MaxBookWords = 3;

    /// <summary>Words that end a book name read backward ("וע' תוס'", "וכ"כ הר"ן").</summary>
    private static readonly string[] Fillers = { "ע'", "וע'", "ועי'", "עי'", "עיין", "ועיין", "כ'", "וכ'", "וכ\"כ", "וכן", "שם", "הנ\"ל", "ד\"ה", "סד\"ה", "בד\"ה", "ד'", "בד'", "דף", "בדף", "עמ'", "אות", "סי'", "סימן", "פ'", "פרק" };

    /// <summary>The hit's book title holds a word starting with each of <paramref name="name"/>'s
    /// words (quote marks aside): "תוס'" in "תוספות על כתובות", "ריטב"א" in "חידושי הריטב"א".</summary>
    private static bool TitleHolds(CatalogTocHit hit, string name)
    {
        static string Plain(string s) => new string(s.Where(c => c != '"' && c != '\'' && c != '״' && c != '׳').ToArray());
        string path = hit.FullTocPath;
        int cut = path.IndexOf(" / ", StringComparison.Ordinal);
        var title = Plain(cut < 0 ? path : path[..cut]).Split(' ', StringSplitOptions.RemoveEmptyEntries);
        return Plain(name).Split(' ', StringSplitOptions.RemoveEmptyEntries)
            .All(w => title.Any(t => t.StartsWith(w, StringComparison.Ordinal) || (t.Length > 1 && t[0] == 'ה' && t[1..].StartsWith(w, StringComparison.Ordinal))));
    }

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
        string w = word.TrimStart('(', '[').TrimEnd(')', ']', ',');
        if (w.Length < 2) return null;
        char mark = w[^1];
        // a number may carry its quote mark before its last letter or after one letter ("כ"ז:", "ט׳."),
        // and must read as a number: "רש"י:" and "ע"ש." are no folio
        string raw = w[..^1];
        string letters = raw.Replace("\"", "").Replace("״", "").Replace("'", "").Replace("׳", "");
        if (raw.Length != letters.Length)
        {
            int q = raw.IndexOfAny(new[] { '"', '״', '\'', '׳' });
            bool placed = raw.Length - letters.Length == 1 && (q == raw.Length - 2 || (q == raw.Length - 1 && letters.Length == 1));
            if (!placed || !IsHebrewNumber(letters)) return null;
        }
        if (letters.Length == 0 || letters.Length > 4 || !letters.All(c => c >= 'א' && c <= 'ת')) return null;
        if (mark is '.' or ':' or '·') return letters;
        if (mark == ',' && next != null)
        {
            string n = next.TrimEnd(')', ',', '.', ':');
            if (n.Length is >= 1 and <= 3 && n.All(c => c >= 'א' && c <= 'ת') && !Fillers.Contains(next, StringComparer.Ordinal))
                return letters + " " + n;
        }
        return null;
    }

    /// <summary>Letters that read as a Hebrew number: values not rising ("קכב", "טו", "טז").</summary>
    private static bool IsHebrewNumber(string letters)
    {
        static int Value(char c) => "אבגדהוזחטיכלמנסעפצקרשת".IndexOf(c) is int i and >= 0 ? (i < 9 ? i + 1 : i < 18 ? (i - 8) * 10 : (i - 17) * 100) : -1;
        int last = int.MaxValue;
        foreach (char c in letters.Replace('ך', 'כ').Replace('ם', 'מ').Replace('ן', 'נ').Replace('ף', 'פ').Replace('ץ', 'צ'))
        {
            int v = Value(c);
            if (v < 0 || v > last && !(last == 9 && v is 6 or 7)) return false;
            last = v;
        }
        return letters.Length > 0;
    }

    /// <summary>The span as typed, and with the first word's joined prefix letters left out
    /// ("בכתובות" -> "כתובות", "ובתוס'" -> "תוס'", "ופרש"י" -> "רש"י").</summary>
    private static IEnumerable<string> Variants(List<string> span)
    {
        yield return string.Join(" ", span);
        string first = span[0];
        string Rest(string head) => string.Join(" ", new[] { head }.Concat(span.Skip(1)));
        // up to two joined letters ("ובתוס'", "וכרש"י"), and "פרש"י" = "פירש רש"י"
        string w = first;
        for (int i = 0; i < 2 && w.Length > 2 && "בודכלשהמ".IndexOf(w[0]) >= 0; i++)
        {
            w = w[1..];
            yield return Rest(w);
        }
        int rashi = first.IndexOf("פרש", StringComparison.Ordinal);
        if (rashi is 0 or 1 && first.Length > rashi + 3) yield return Rest(first[(rashi + 1)..]);
        // a tractate's short form ("ב"ק", "בב"מ", "דע"ז")
        for (int i = 0; i <= 2 && i < first.Length; i++)
        {
            if (i > 0 && "בודכלשהמ".IndexOf(first[i - 1]) < 0) break;
            if (Tractates.TryGetValue(first[i..].Replace('״', '"'), out string? full)) { yield return Rest(full); break; }
        }
    }

    /// <summary>Short forms of tractates and commentators, as they are written in references.</summary>
    private static readonly Dictionary<string, string> Tractates = new(StringComparer.Ordinal)
    {
        ["ב\"ק"] = "בבא קמא", ["ב\"מ"] = "בבא מציעא", ["ב\"ב"] = "בבא בתרא", ["ע\"ז"] = "עבודה זרה",
        ["ר\"ה"] = "ראש השנה", ["יו\"ט"] = "ביצה", ["מו\"ק"] = "מועד קטן", ["סנה'"] = "סנהדרין",
        ["פסח'"] = "פסחים", ["כתו'"] = "כתובות", ["קידו'"] = "קידושין", ["שבו'"] = "שבועות", ["ברכ'"] = "ברכות",
        // commentators' short forms
        ["תוס'"] = "תוספות", ["תוספ'"] = "תוספות", ["תו'"] = "תוספות",
    };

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
