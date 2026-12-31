namespace KitveiHakodesh.Core.SeforimDbCatalog;

/// <summary>
/// Other ways the library writes what the user typed. Read by the catalog search only
/// (SeforimDbCatalogIndex.ReadAddedForms), whose rows go after every row the plain search
/// found: nothing here can move or replace an existing result.
///
///   - short words with a geresh (hilchot, siman, masechet, perek / parasha, rabbi...);
///   - an amud written a"a / a"b after a page: "kaf-alef a"b" is "kaf-alef:";
///   - digits: "daf 5" is "daf he";
///   - number words after a unit: "perek rishon" and "perek alef", both ways;
///   - one-letter prefixes on a quoted name: "Rashi" also "beRashi", "vehaRashba", and a name
///     the index otherwise expands ("Shach") also as "lehaShach", which it does not expand.
///
/// The lamed on ordinary words is not here: it needs the index's words (VariantLookup).
/// </summary>
internal static class SeforimDbCatalogAddedForms
{
    /// <summary>The query read with the added forms. <see cref="Forms"/>: per word, other single
    /// words that count as it (probed like spelling variants).</summary>
    internal readonly record struct Reading(
        List<SeforimDbCatalogTextNormalizer.QueryToken> Tokens, Dictionary<string, string[]> Forms, bool Changed);

    private static readonly Dictionary<string, string[]> ShortWords = new(StringComparer.Ordinal)
    {
        ["הל"] = ["הלכות"],
        ["הלכ"] = ["הלכות"],
        ["סי"] = ["סימן"],
        ["סע"] = ["סעיף"],
        ["מס"] = ["מסכת"],
        ["עמ"] = ["עמוד"],
        ["ר"] = ["רבי"],
        ["ס"] = ["ספר"],
        ["פ"] = ["פרשת", "פרק"],
    };

    private const string Daf = "דף";

    /// <summary>Units whose number the library writes as a letter or as a word.</summary>
    private static readonly HashSet<string> OrdinalUnits = new(StringComparer.Ordinal) { "פרק", "חלק", "שער", "מאמר", "דרוש" };

    private static readonly (string Letter, string[] Words)[] Ordinals =
    [
        ("א", ["ראשון"]), ("ב", ["שני"]), ("ג", ["שלישי"]), ("ד", ["רביעי"]), ("ה", ["חמישי"]),
        ("ו", ["ששי", "שישי"]), ("ז", ["שביעי"]), ("ח", ["שמיני"]), ("ט", ["תשיעי"]), ("י", ["עשירי"]),
    ];

    private static readonly string[] NamePrefixes = ["לה", "בה", "וה", "מה", "כה", "שה", "דה", "ל", "ב", "ו", "מ", "כ", "ש", "ד"];

    internal static Reading Read(string query)
    {
        var raws = new List<string>(SeforimDbCatalogTextNormalizer.SplitWords(query));
        var otherReadings = new Dictionary<int, string[]>();
        bool changed = RewriteWords(raws, otherReadings);
        // Digits are read after the tokenizer: written as letters before it, "Berachot 16" would be
        // the abbreviation "Taz". Alone, a number names no place: it would match tens of thousands of rows.
        bool readDigits = raws.Count > 1;

        var words = raws.ToArray();
        var rawOf = new List<int>();
        var tokens = SeforimDbCatalogTextNormalizer.TokenizeQueryWords(words, rawOf, catalog: true);
        var forms = new Dictionary<string, string[]>(StringComparer.Ordinal);
        for (int t = 0; t < tokens.Count; t++)
        {
            int raw = rawOf[t];
            bool alone = (t == 0 || rawOf[t - 1] != raw) && (t + 1 == tokens.Count ? raw == words.Length - 1 : rawOf[t + 1] == raw + 1);
            bool digits = readDigits && tokens[t].IsPlain && tokens[t].Word[0] is >= '0' and <= '9' && NumberOf(tokens[t].Word) > 0;
            if (digits) tokens[t] = new(Numeral(NumberOf(tokens[t].Word)));

            if (otherReadings.TryGetValue(raw, out var readings))
                tokens[t] = new(readings.Select(r => new[] { r }).ToArray());
            else if (t > 0 && ReadOrdinal(tokens[t - 1], tokens[t], forms) is { } ordinal)
                tokens[t] = ordinal;
            else if (!digits && (!alone || !AddNameForms(words, raw, tokens, t, forms)))
                continue;
            changed = true;
        }
        return new Reading(tokens, forms, changed);
    }

    /// <summary>Short words, digits and a"a / a"b, rewritten in place, left to right (each word
    /// sees the one before it already rewritten).</summary>
    private static bool RewriteWords(List<string> raws, Dictionary<int, string[]> otherReadings)
    {
        bool changed = false;
        for (int i = 0; i < raws.Count; i++)
        {
            string raw = raws[i];
            string core = Core(raw);
            bool afterCounter = i > 0 && SeforimDbCatalogTextNormalizer.IsCounterWord(Core(raws[i - 1]));

            // After a counter it is a number: "siman resh'" is siman 200, not "siman rabbi".
            if (raw.Length == core.Length + 1 && raw[^1] is '\'' or '׳' or '’' && !afterCounter && ShortWords.TryGetValue(core, out var readings))
            {
                // "p' X" is the chapter only before a number (as a counter word, so the number stays
                // one); then both readings, else the parasha alone.
                bool both = readings.Length > 1 && i + 1 < raws.Count && NumberOf(Core(raws[i + 1])) > 0;
                raws[i] = both ? readings[1] : readings[0];
                if (both) otherReadings[i] = readings;
                changed = true;
            }
            else if (raws.Count > 1 && raw[^1] is '.' or ':' && core.Length > 0 && core[0] <= '9' && NumberOf(core) is > 0 and var page)
            {
                // With its amud mark ("21:") it is a page, never an abbreviation: letters now, for the tokenizer's amud rule.
                raws[i] = Numeral(page) + raw[^1];
                changed = true;
            }
            else if (core is "עא" or "עב" && IsAmudAfterPage(raws, i, quoted: raw.Contains(core) == false))
            {
                raws[i - 1] = Numeral(NumberOf(Core(raws[i - 1]))) + (core == "עא" ? "." : ":");
                raws.RemoveAt(i--);
                changed = true;
            }
        }
        return changed;
    }

    /// <summary>"a"a" is an amud only right after a page number; elsewhere it is 71. Without its
    /// quote it must also follow "daf X".</summary>
    private static bool IsAmudAfterPage(List<string> raws, int i, bool quoted)
    {
        if (i == 0 || raws[i - 1][^1] is '.' or ':' || NumberOf(Core(raws[i - 1])) == 0) return false;
        string before = i > 1 ? Core(raws[i - 2]) : "";
        return before == Daf || quoted && !SeforimDbCatalogTextNormalizer.IsCounterWord(before);
    }

    /// <summary>The number of a unit, as its letter, with its number words as the letter's other
    /// forms. The letter is the word the ranking measures: chapter 2 verse 5 is not chapter 5 verse 2.</summary>
    private static SeforimDbCatalogTextNormalizer.QueryToken? ReadOrdinal(
        SeforimDbCatalogTextNormalizer.QueryToken unit, SeforimDbCatalogTextNormalizer.QueryToken number, Dictionary<string, string[]> forms)
    {
        if (!number.IsPlain || !unit.Alternatives.Any(a => a.Length == 1 && OrdinalUnits.Contains(a[0]))) return null;
        string word = number.Word;
        string bare = SeforimDbCatalogTextNormalizer.StripHePrefix(word) ?? word;
        foreach (var (letter, words) in Ordinals)
        {
            if (word != letter && !words.Contains(bare)) continue;
            forms[letter] = words;
            return new(letter);
        }
        return null;
    }

    /// <summary>The prefixed forms of a quoted name, or of the name inside a prefixed one.</summary>
    private static bool AddNameForms(string[] raws, int raw, List<SeforimDbCatalogTextNormalizer.QueryToken> tokens, int t, Dictionary<string, string[]> forms)
    {
        string typed = Core(raws[raw]);
        if (typed.Length < 2 || SeforimDbCatalogTextNormalizer.TrimEdgeNonWord(raws[raw]).Length == typed.Length) return false;   // no quote inside
        if (raw > 0 && SeforimDbCatalogTextNormalizer.IsCounterWord(Core(raws[raw - 1]))) return false;   // a number

        if (NameOf(typed) is { } name)
        {
            var prefixed = PrefixedForms(name);
            if (prefixed.Length == 0) return false;
            var token = tokens[t];
            if (token.IsPlain) { forms[token.Word] = prefixed; return true; }
            // A name the index expands: its prefixed forms are one more way to write it. One form
            // stands for all; the bare letters stay out ("Taz" unexpanded is the number 16).
            forms[prefixed[0]] = prefixed;
            tokens[t] = new([[prefixed[0]], .. token.Alternatives]);
            return true;
        }

        if (!tokens[t].IsPlain || IsNumeral(typed) || typed.StartsWith("מהר", StringComparison.Ordinal)) return false;
        foreach (string prefix in NamePrefixes)
        {
            if (!typed.StartsWith(prefix, StringComparison.Ordinal) || !Fits(prefix, typed.Length - prefix.Length)) continue;
            string stem = typed[prefix.Length..];
            if (SeforimDbCatalogTextNormalizer.AbbreviationOf(stem) is not { } expansions) continue;
            forms[typed] = PrefixedForms(stem);
            tokens[t] = new([[typed], .. expansions]);
            return true;
        }
        return false;
    }

    /// <summary>The name a quoted word is: an abbreviation key (its he taken off), or any other
    /// quoted word of three letters or more that is not a number.</summary>
    private static string? NameOf(string typed)
    {
        if (SeforimDbCatalogTextNormalizer.AbbreviationOf(typed) is not null) return typed;
        if (SeforimDbCatalogTextNormalizer.StripHePrefix(typed) is { } bare && SeforimDbCatalogTextNormalizer.AbbreviationOf(bare) is not null) return bare;
        foreach (string prefix in NamePrefixes)
            if (typed.StartsWith(prefix, StringComparison.Ordinal) && SeforimDbCatalogTextNormalizer.AbbreviationOf(typed[prefix.Length..]) is not null) return null;
        return typed.Length >= 3 && !IsNumeral(typed) ? typed : null;
    }

    private static string[] PrefixedForms(string name)
        => NamePrefixes.Where(p => Fits(p, name.Length)).Select(p => p + name).Where(f => !IsNumeral(f)).ToArray();

    /// <summary>No mem before a two-letter name: "mem + Ran" is Maran / Maharan, other people.</summary>
    private static bool Fits(string prefix, int nameLength) => nameLength >= 3 || nameLength == 2 && prefix[0] != 'מ';

    private static string Core(string raw)
        => SeforimDbCatalogTextNormalizer.StripQuoteGlyphs(SeforimDbCatalogTextNormalizer.TrimEdgeNonWord(raw));

    // ── Hebrew numerals 1-999 ───────────────────────────────────────────────────

    private static readonly Dictionary<string, int> NumeralValues = Enumerable.Range(1, 999).ToDictionary(Numeral, n => n, StringComparer.Ordinal);

    /// <summary>1-999 written in letters or digits; 0 = not a number.</summary>
    private static int NumberOf(string word)
        => NumeralValues.TryGetValue(word, out int n) ? n
            : word.Length is > 0 and <= 3 && word.All(c => c is >= '0' and <= '9') ? int.Parse(word) : 0;

    private static bool IsNumeral(string letters) => NumeralValues.ContainsKey(letters);

    private static string Numeral(int n)
    {
        var sb = new System.Text.StringBuilder();
        for (; n >= 400; n -= 400) sb.Append('ת');
        if (n >= 100) { sb.Append("קרש"[n / 100 - 1]); n %= 100; }
        if (n is 15 or 16) return sb.Append('ט').Append(n == 15 ? 'ו' : 'ז').ToString();
        if (n >= 10) { sb.Append("יכלמנסעפצ"[n / 10 - 1]); n %= 10; }
        if (n > 0) sb.Append("אבגדהוזחט"[n - 1]);
        return sb.ToString();
    }
}
