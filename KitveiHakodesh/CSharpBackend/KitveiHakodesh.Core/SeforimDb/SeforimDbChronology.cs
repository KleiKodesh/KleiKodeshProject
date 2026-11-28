// Ported 1:1 from vue-frontend/src/features/full-text-search/chronology/index.ts.
//
// Chronological ordering for full-text-search results. The seforim DB has no per-book date
// column (pub_date is the print-edition year, not composition), so chronology is resolved in
// rungs, most specific first, first hit wins:
//
//   1. AUTHOR YEAR - SeforimDbChronologyAuthorYears: normalized author name -> approximate
//      Gregorian DEATH year (output clusters near the end of a life, so death beats birth).
//   2. WORK STEM - SeforimDbChronologyWorkStemYears: multi-volume works split one volume per
//      tractate; only the category path names the work.
//   3. CANONICAL WORK - SeforimDbChronologyCanonicalWorkYears: the anonymous classics, dated
//      per work by TRADITIONAL attribution.
//   4. ERA CATEGORY - only the three tree categories that genuinely encode an era
//      (Rishonim / Acharonim / contemporary). Every other category answers "what shelf",
//      not "when", and reading one as a date misplaced books by centuries.
//   5. UNKNOWN - sorts LAST, deliberately: an honest "we don't know" at the end beats a
//      fabricated position in the middle.
//
// This is an author-year sort with an era-bucket fallback - never a claim of exact chronology.

namespace KitveiHakodesh.Core.SeforimDb;

internal static class SeforimDbChronology
{
    /// <summary>
    /// Sentinel year for books with neither an author year nor an era category - sorts last.
    /// A large FINITE value so comparators can subtract keys safely.
    /// </summary>
    public const int YearUnknown = 999999;

    /// <summary>
    /// Representative year for each of the three era categories that actually encode an era:
    /// midpoints of the conventional windows (Rishonim ~1000-1500, Acharonim ~1500-1900,
    /// contemporary ~1900-today), so an undated book interleaves with the dated books around it.
    /// </summary>
    private static readonly Dictionary<string, int> EraYears = new(StringComparer.Ordinal)
    {
        ["ראשונים"] = 1250,
        ["אחרונים"] = 1700,
        ["מחברי זמננו"] = 1960,
    };

    /// <summary>
    /// Combined chronological sort key: one Year axis plus a Precision tier that breaks ties
    /// (0 = exact author / stem / canonical year, 1 = era estimate, 2 = unknown).
    /// </summary>
    public static (int Year, int Precision) Key(string? title, string? authors, string? parentPath, string? period)
    {
        int? exact = AuthorYear(authors);
        if (exact is int a) return (a, 0);

        // Multi-volume works: MUST be checked before the canonical-title table. Their volumes
        // are titled with a bare tractate name, so a commentary volume titled "Berakhot" would
        // otherwise match the Bavli tractate "Berakhot" and be dated to 500 CE.
        if (!string.IsNullOrEmpty(parentPath))
        {
            foreach (var (stem, year) in SeforimDbChronologyWorkStemYears.Dated)
            {
                if (parentPath.Contains(stem, StringComparison.Ordinal)) return (year, 0);
            }
            // Known works we deliberately leave undated - stop here rather than let their
            // tractate-named volumes fall through to the canonical table below.
            foreach (var stem in SeforimDbChronologyWorkStemYears.Undated)
            {
                if (parentPath.Contains(stem, StringComparison.Ordinal)) return (YearUnknown, 2);
            }
        }

        // Canonical anonymous works - checked before the era category because it is per-work.
        if (!string.IsNullOrEmpty(title)
            && SeforimDbChronologyCanonicalWorkYears.Years.TryGetValue(JsTrim(title), out int canonical))
        {
            return (canonical, 0);
        }

        int era = EraYear(period);
        return (era, era == YearUnknown ? 2 : 1);
    }

    /// <summary>
    /// Approximate death year for a book's author(s), or null. `authors` is the comma-joined
    /// name string. With several authors the EARLIEST known year wins (the base author of a
    /// work generally predates its annotators).
    /// </summary>
    public static int? AuthorYear(string? authors)
    {
        if (string.IsNullOrEmpty(authors)) return null;
        int? best = null;
        foreach (var raw in authors.Split(','))
        {
            string key = NormAuthor(raw);
            if (key.Length == 0) continue;
            if (SeforimDbChronologyAuthorYears.Years.TryGetValue(key, out int year) && (best is null || year < best))
                best = year;
        }
        return best;
    }

    /// <summary>Only the three era labels resolve; everything else is era-unknown.</summary>
    private static int EraYear(string? period)
    {
        if (string.IsNullOrEmpty(period)) return YearUnknown;
        return EraYears.TryGetValue(period, out int y) ? y : YearUnknown;
    }

    /// <summary>
    /// Strip Hebrew nikud + te'amim (U+0591..U+05C7), quote glyphs (" ' gershayim geresh)
    /// and directional marks (LRM, RLM); collapse whitespace runs to one space; trim;
    /// lowercase. Must match the normalization the author table keys were generated with.
    /// </summary>
    internal static string NormAuthor(string s)
    {
        var sb = new System.Text.StringBuilder(s.Length);
        bool pendingSpace = false;
        foreach (char c in s)
        {
            if (c >= '֑' && c <= 'ׇ') continue;
            if (c == '"' || c == '\'' || c == '״' || c == '׳' || c == '‎' || c == '‏') continue;
            if (IsJsWhiteSpace(c)) { pendingSpace = true; continue; }
            if (pendingSpace && sb.Length > 0) sb.Append(' ');
            pendingSpace = false;
            sb.Append(char.ToLowerInvariant(c));
        }
        return sb.ToString();
    }

    /// <summary>JS String.prototype.trim().</summary>
    private static string JsTrim(string s)
    {
        int start = 0, end = s.Length;
        while (start < end && IsJsWhiteSpace(s[start])) start++;
        while (end > start && IsJsWhiteSpace(s[end - 1])) end--;
        return start == 0 && end == s.Length ? s : s.Substring(start, end - start);
    }

    /// <summary>The JS regex \s / trim() whitespace set (WhiteSpace + LineTerminator).</summary>
    private static bool IsJsWhiteSpace(char c) =>
        c is '\t' or '\n' or '\v' or '\f' or '\r' or ' ' or '\u00A0' or '\u1680'
            or (>= '\u2000' and <= '\u200A') or '\u2028' or '\u2029' or '\u202F' or '\u205F'
            or '\u3000' or '\uFEFF';
}
