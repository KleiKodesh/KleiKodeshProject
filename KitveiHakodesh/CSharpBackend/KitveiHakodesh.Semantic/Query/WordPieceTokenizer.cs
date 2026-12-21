using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace KitveiHakodesh.Semantic.Query;

/// <summary>
/// A Hugging Face <c>tokenizer.json</c> of the WordPiece kind, as the semantic query models ship it: normalizers
/// (Sequence, NFC/NFD/NFKC/NFKD, Lowercase, StripAccents, Replace), pre-tokenizers (Sequence, Whitespace,
/// WhitespaceSplit, Split), WordPiece and the TemplateProcessing special tokens. A port of Pardes's
/// <c>HfTokenizer.kt</c> step for step, so the query gets the same ids as in Pardes (and as the Python
/// <c>tokenizers</c> library). Anything else in the file is refused rather than guessed.
/// </summary>
internal sealed class WordPieceTokenizer
{
    private readonly List<Func<string, string>> _normalizers;
    private readonly Func<string, List<string>> _preTokenizer;
    private readonly Dictionary<string, int> _vocab;
    private readonly int _unkId;
    private readonly string _subwordPrefix;
    private readonly int _maxInputCharsPerWord;
    private readonly int[] _prefixIds;
    private readonly int[] _suffixIds;
    private readonly List<KeyValuePair<string, int>> _addedTokens;

    private WordPieceTokenizer(List<Func<string, string>> normalizers, Func<string, List<string>> preTokenizer,
        Dictionary<string, int> vocab, int unkId, string subwordPrefix, int maxInputCharsPerWord,
        int[] prefixIds, int[] suffixIds, List<KeyValuePair<string, int>> addedTokens)
    {
        _normalizers = normalizers;
        _preTokenizer = preTokenizer;
        _vocab = vocab;
        _unkId = unkId;
        _subwordPrefix = subwordPrefix;
        _maxInputCharsPerWord = maxInputCharsPerWord;
        _prefixIds = prefixIds;
        _suffixIds = suffixIds;
        _addedTokens = addedTokens;
    }

    /// <summary>The padding id (<c>[PAD]</c>, else 0).</summary>
    public int PadId
    {
        get
        {
            foreach (var t in _addedTokens)
                if (t.Key == "[PAD]") return t.Value;
            return 0;
        }
    }

    /// <summary>The ids of <paramref name="text"/> with the special tokens, at most <paramref name="maxTokens"/>.</summary>
    public long[] Encode(string text, int maxTokens)
    {
        int room = maxTokens - _prefixIds.Length - _suffixIds.Length;
        if (room <= 0) throw new ArgumentException($"maxTokens {maxTokens} leaves no room for the text");
        List<int> ids = Tokenize(text, room);
        int n = Math.Min(ids.Count, room);
        var output = new long[_prefixIds.Length + n + _suffixIds.Length];
        int i = 0;
        foreach (int id in _prefixIds) output[i++] = id;
        for (int k = 0; k < n; k++) output[i++] = ids[k];
        foreach (int id in _suffixIds) output[i++] = id;
        return output;
    }

    private List<int> Tokenize(string text, int room)
    {
        var ids = new List<int>();
        foreach (var (piece, addedId) in SplitOnAddedTokens(text))
        {
            if (addedId is int added)
            {
                ids.Add(added);
            }
            else
            {
                string normalized = piece;
                foreach (var n in _normalizers) normalized = n(normalized);
                foreach (string word in _preTokenizer(normalized))
                {
                    WordPiece(word, ids);
                    if (ids.Count >= room) break;
                }
            }
            if (ids.Count >= room) break;
        }
        return ids;
    }

    private List<(string, int?)> SplitOnAddedTokens(string text)
    {
        var output = new List<(string, int?)>();
        if (_addedTokens.Count == 0)
        {
            output.Add((text, null));
            return output;
        }
        int last = 0, i = 0;
        while (i < text.Length)
        {
            KeyValuePair<string, int>? best = null;
            foreach (var t in _addedTokens)
                if (string.CompareOrdinal(text, i, t.Key, 0, t.Key.Length) == 0 && i + t.Key.Length <= text.Length
                    && (best == null || t.Key.Length > best.Value.Key.Length))
                    best = t;
            if (best == null)
            {
                i++;
                continue;
            }
            if (i > last) output.Add((text.Substring(last, i - last), null));
            output.Add((best.Value.Key, best.Value.Value));
            i += best.Value.Key.Length;
            last = i;
        }
        if (last < text.Length) output.Add((text.Substring(last), null));
        return output;
    }

    private void WordPiece(string word, List<int> into)
    {
        if (word.Length == 0) return;
        var bounds = new List<int>();
        for (int offset = 0; offset < word.Length; offset += char.IsSurrogatePair(word, offset) ? 2 : 1)
            bounds.Add(offset);
        bounds.Add(word.Length);
        int chars = bounds.Count - 1;
        if (chars > _maxInputCharsPerWord)
        {
            into.Add(_unkId);
            return;
        }
        var pieces = new List<int>();
        int start = 0;
        while (start < chars)
        {
            int end = chars, found = -1;
            while (start < end)
            {
                string sub = word.Substring(bounds[start], bounds[end] - bounds[start]);
                if (_vocab.TryGetValue(start > 0 ? _subwordPrefix + sub : sub, out int id))
                {
                    found = id;
                    break;
                }
                end--;
            }
            if (found < 0)
            {
                into.Add(_unkId);
                return;
            }
            pieces.Add(found);
            start = end;
        }
        into.AddRange(pieces);
    }

    /// <summary>Reads a <c>tokenizer.json</c> file.</summary>
    public static WordPieceTokenizer FromFile(string path)
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(path));
        return FromJson(doc.RootElement);
    }

    public static WordPieceTokenizer FromJson(JsonElement root)
    {
        JsonElement model = root.GetProperty("model");
        string type = model.GetProperty("type").GetString()!;
        if (type != "WordPiece") throw new NotSupportedException($"Unsupported tokenizer model: {type}");
        var vocab = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (JsonProperty p in model.GetProperty("vocab").EnumerateObject()) vocab[p.Name] = p.Value.GetInt32();
        string unk = Str(model, "unk_token") ?? "[UNK]";
        if (!vocab.TryGetValue(unk, out int unkId)) throw new InvalidDataException($"No id for the unknown token {unk}");
        var (prefix, suffix) = PostProcessor(Opt(root, "post_processor"));
        return new WordPieceTokenizer(
            Normalizers(Opt(root, "normalizer")),
            PreTokenizer(Opt(root, "pre_tokenizer")),
            vocab,
            unkId,
            Str(model, "continuing_subword_prefix") ?? "##",
            model.TryGetProperty("max_input_chars_per_word", out JsonElement m) && m.ValueKind == JsonValueKind.Number ? m.GetInt32() : 100,
            prefix,
            suffix,
            AddedTokens(Opt(root, "added_tokens"), vocab));
    }

    private static JsonElement? Opt(JsonElement e, string name) =>
        e.TryGetProperty(name, out JsonElement v) && v.ValueKind != JsonValueKind.Null ? v : null;

    private static string? Str(JsonElement e, string name) =>
        e.TryGetProperty(name, out JsonElement v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    private static bool Flag(JsonElement e, string name) =>
        e.TryGetProperty(name, out JsonElement v) && v.ValueKind == JsonValueKind.True;

    /// <summary>
    /// HF AddedVocabulary::add_tokens: an added token's id is not its JSON "id" but the model vocab's id of its content,
    /// else the next id past max(vocab size, the highest added id so far); a repeated content keeps its first id.
    /// </summary>
    internal static int HfAddedId(string content, Func<string, int?> vocabId, int vocabSize, Dictionary<string, int> assigned)
    {
        if (assigned.TryGetValue(content, out int had)) return had;
        int id;
        if (vocabId(content) is int v) id = v;
        else if (assigned.Count == 0) id = vocabSize;
        else { int max = assigned.Values.Max(); id = max >= vocabSize ? max + 1 : vocabSize; }
        assigned[content] = id;
        return id;
    }

    private static List<KeyValuePair<string, int>> AddedTokens(JsonElement? array, Dictionary<string, int> vocab)
    {
        var output = new List<KeyValuePair<string, int>>();
        if (array == null) return output;
        var assigned = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (JsonElement token in array.Value.EnumerateArray())
        {
            string content = token.GetProperty("content").GetString()!;
            if (content.Length == 0 || Flag(token, "normalized") || Flag(token, "single_word") || Flag(token, "lstrip") || Flag(token, "rstrip"))
                throw new NotSupportedException("Unsupported added token");
            if (assigned.ContainsKey(content)) continue;
            int id = HfAddedId(content, c => vocab.TryGetValue(c, out int v) ? v : null, vocab.Count, assigned);
            output.Add(new KeyValuePair<string, int>(content, id));
        }
        return output;
    }

    private static List<Func<string, string>> Normalizers(JsonElement? node)
    {
        var output = new List<Func<string, string>>();
        if (node == null) return output;
        JsonElement obj = node.Value;
        string type = obj.GetProperty("type").GetString()!;
        switch (type)
        {
            case "Sequence":
                foreach (JsonElement n in obj.GetProperty("normalizers").EnumerateArray()) output.AddRange(Normalizers(n));
                break;
            case "NFC": output.Add(s => UnicodeNormalizer.Normalize(s, NormalizationForm.FormC)); break;
            case "NFD": output.Add(s => UnicodeNormalizer.Normalize(s, NormalizationForm.FormD)); break;
            case "NFKC": output.Add(s => UnicodeNormalizer.Normalize(s, NormalizationForm.FormKC)); break;
            case "NFKD": output.Add(s => UnicodeNormalizer.Normalize(s, NormalizationForm.FormKD)); break;
            case "Lowercase": output.Add(Lowercase); break;
            case "StripAccents": output.Add(StripMarks); break;
            case "Replace":
            {
                string content = obj.GetProperty("content").GetString()!;
                JsonElement pattern = obj.GetProperty("pattern");
                if (pattern.TryGetProperty("String", out JsonElement lit))
                {
                    string literal = lit.GetString()!;
                    if (literal.Length > 0) output.Add(s => s.Replace(literal, content)); // HF: an empty literal never matches
                }
                else
                {
                    string source = pattern.GetProperty("Regex").GetString()!;
                    Regex regex = Compile(source);
                    var guard = Guard(source);
                    output.Add(s => regex.Replace(guard(s), content.Replace("$", "$$")));
                }
                break;
            }
            default: throw new NotSupportedException($"Unsupported normalizer: {type}");
        }
        return output;
    }

    private static Func<string, List<string>> PreTokenizer(JsonElement? node)
    {
        if (node == null) return s => new List<string> { s };
        JsonElement obj = node.Value;
        string type = obj.GetProperty("type").GetString()!;
        switch (type)
        {
            case "Sequence":
            {
                var steps = new List<Func<string, List<string>>>();
                foreach (JsonElement p in obj.GetProperty("pretokenizers").EnumerateArray()) steps.Add(PreTokenizer(p));
                return s =>
                {
                    var pieces = new List<string> { s };
                    foreach (var step in steps)
                    {
                        var next = new List<string>();
                        foreach (string piece in pieces) next.AddRange(step(piece));
                        pieces = next;
                    }
                    return pieces;
                };
            }
            case "Whitespace": return WhitespacePieces;
            case "WhitespaceSplit": return WhitespaceSplitPieces;
            case "Split":
            {
                JsonElement pattern = obj.GetProperty("pattern");
                // A literal string matches the same on UTF-16 units as on code points.
                bool literal = pattern.TryGetProperty("String", out JsonElement lit);
                string source = literal ? "" : pattern.GetProperty("Regex").GetString()!;
                Regex regex = literal ? new Regex(Regex.Escape(lit.GetString()!), RegexOptions.CultureInvariant) : Compile(source);
                // HF keeps empty matches as split points; this port drops them, so refuse such a pattern.
                if (regex.IsMatch("")) throw new NotSupportedException("tokenizer Split pattern that can match empty text");
                return Split(regex, literal ? static s => s : Guard(source), obj.GetProperty("behavior").GetString()!, Flag(obj, "invert"));
            }
            default: throw new NotSupportedException($"Unsupported pre-tokenizer: {type}");
        }
    }

    private static Func<string, List<string>> Split(Regex regex, Func<string, string> guard, string behavior, bool invert)
    {
        if (behavior != "Removed" && behavior != "Isolated") throw new NotSupportedException($"Unsupported Split behavior: {behavior}");
        bool isolated = behavior == "Isolated";
        return s =>
        {
            var output = new List<string>();
            int last = 0;
            for (Match m = regex.Match(guard(s)); m.Success; m = m.NextMatch())
            {
                if (m.Length == 0) continue;
                if (m.Index > last && (!invert || isolated)) output.Add(s.Substring(last, m.Index - last));
                if (invert || isolated) output.Add(m.Value);
                last = m.Index + m.Length;
            }
            if (last < s.Length && (!invert || isolated)) output.Add(s.Substring(last));
            return output;
        };
    }

    internal static (int[] Prefix, int[] Suffix) PostProcessor(JsonElement? node)
    {
        if (node == null) return (Array.Empty<int>(), Array.Empty<int>());
        JsonElement obj = node.Value;
        string type = obj.GetProperty("type").GetString()!;
        if (type != "TemplateProcessing") throw new NotSupportedException($"Unsupported post-processor: {type}");
        JsonElement special = obj.GetProperty("special_tokens");
        var prefix = new List<int>();
        var suffix = new List<int>();
        bool seenSequence = false;
        foreach (JsonElement item in obj.GetProperty("single").EnumerateArray())
        {
            if (item.TryGetProperty("Sequence", out _))
            {
                seenSequence = true;
            }
            else if (item.TryGetProperty("SpecialToken", out JsonElement st))
            {
                string id = st.GetProperty("id").GetString()!;
                foreach (JsonElement v in special.GetProperty(id).GetProperty("ids").EnumerateArray())
                    (seenSequence ? suffix : prefix).Add(v.GetInt32());
            }
        }
        return (prefix.ToArray(), suffix.ToArray());
    }

    // The Rust path's regex crate classes (tokenizers 0.23 with fancy-regex), Unicode: \w = Alphabetic + M + Nd + Pc +
    // Join_Control (Alphabetic = L + Nl + Other_Alphabetic; its marks are in \p{M}, its circled letters listed;
    // characters above U+FFFF in regex steps: see Guard);
    // \s = White_Space; \d = Nd.
    private const string OnigWord = @"\p{L}\p{Nl}\p{M}\p{Nd}\p{Pc}\u200C\u200D\u24B6-\u24E9";
    private const string OnigSpace = @"\t\n\u000B\f\r \u0085\p{Z}";
    private const string OnigDigit = @"\p{Nd}";

    /// <summary>Rust regex Unicode \w on a code point (see OnigWord).</summary>
    internal static bool IsWord(Rune r)
    {
        int v = r.Value;
        if (v is 0x200C or 0x200D || (v >= 0x24B6 && v <= 0x24E9) || (v >= 0x1F130 && v <= 0x1F149)
            || (v >= 0x1F150 && v <= 0x1F169) || (v >= 0x1F170 && v <= 0x1F189)) return true;
        switch (Rune.GetUnicodeCategory(r))
        {
            case UnicodeCategory.UppercaseLetter: case UnicodeCategory.LowercaseLetter: case UnicodeCategory.TitlecaseLetter:
            case UnicodeCategory.ModifierLetter: case UnicodeCategory.OtherLetter: case UnicodeCategory.LetterNumber:
            case UnicodeCategory.NonSpacingMark: case UnicodeCategory.SpacingCombiningMark: case UnicodeCategory.EnclosingMark:
            case UnicodeCategory.DecimalDigitNumber: case UnicodeCategory.ConnectorPunctuation:
                return true;
            default: return false;
        }
    }

    /// <summary>Rust regex Unicode \s (White_Space).</summary>
    internal static bool IsSpace(Rune r) => r.IsBmp && RustText.IsWhiteSpace((char)r.Value);

    /// <summary>HF Whitespace pre-tokenizer (<c>\w+|[^\w\s]+</c>), on code points.</summary>
    private static List<string> WhitespacePieces(string s)
    {
        var output = new List<string>();
        int start = -1, kind = 0; // 1 word run, 2 other run
        for (int i = 0; i < s.Length;)
        {
            Rune r = Rune.GetRuneAt(s, i);
            int k = IsWord(r) ? 1 : IsSpace(r) ? 0 : 2;
            if (k != kind)
            {
                if (kind != 0) output.Add(s.Substring(start, i - start));
                start = i;
                kind = k;
            }
            i += r.Utf16SequenceLength;
        }
        if (kind != 0) output.Add(s.Substring(start));
        return output;
    }

    /// <summary>HF WhitespaceSplit pre-tokenizer (split on \s+), on code points.</summary>
    private static List<string> WhitespaceSplitPieces(string s)
    {
        var output = new List<string>();
        int start = -1;
        for (int i = 0; i < s.Length;)
        {
            Rune r = Rune.GetRuneAt(s, i);
            if (IsSpace(r)) { if (start >= 0) output.Add(s.Substring(start, i - start)); start = -1; }
            else if (start < 0) start = i;
            i += r.Utf16SequenceLength;
        }
        if (start >= 0) output.Add(s.Substring(start));
        return output;
    }

    /// <summary>
    /// A tokenizer.json regex (Split, Replace) runs on UTF-16 units in .NET but on code points in the Rust path, so
    /// a character above U+FFFF would match otherwise: such text is refused, never tokenized differently. (The
    /// shipped models' Whitespace / WhitespaceSplit / Metaspace steps work on code points and take any text.)
    /// </summary>
    internal static string BmpOnly(string s)
    {
        foreach (char c in s)
            if (char.IsSurrogate(c)) throw new NotSupportedException("this model's tokenizer regex cannot read characters above U+FFFF");
        return s;
    }

    /// <summary>
    /// What a tokenizer.json regex can do to a character above U+FFFF, which .NET sees as two UTF-16 halves (category Cs)
    /// where the Rust path sees one code point. Hard unsafe (<paramref name="hard"/>, any such text refused): a
    /// negated shorthand (\W \S \D \P), anchors and lookarounds, a surrogate or a class range over the surrogates,
    /// a negated class or '.' that is not a greedy + or * run ending its top-level alternative (Guard also
    /// refuses a pattern that can match empty). Otherwise a negated class or '.' takes such a character whole in
    /// both engines, and the classes can only match the characters they name (a class inside a negated class counts as named); the returned categories are the ones its \p{..} / \d classes hold (<paramref name="word"/>:
    /// it has \w, checked per character with <see cref="IsWord"/>). A
    /// character of none of them is matched by neither engine, so the two agree on it.
    /// </summary>
    internal static HashSet<UnicodeCategory> AstralCategories(string pattern, out bool hard, out bool word)
    {
        word = false;
        var categories = new HashSet<UnicodeCategory>();
        hard = true;
        if (pattern.Length == 0) return categories;
        bool inClass = false, negated = false, range = false;
        int previous = -1;
        // A negated class or '.' takes a character above U+FFFF in both engines when greedy '+' or '*' follows it
        // (.NET: both halves, as Rust takes the code point); any other quantity counts halves.
        // It must also end its top-level alternative (not in a group, nothing after it): anything after it could
        // make .NET backtrack into the middle of a pair.
        int depth = 0;
        bool Greedy(int next) => depth == 0 && next < pattern.Length && pattern[next] is '+' or '*'
            && (next + 1 >= pattern.Length || pattern[next + 1] == '|');
        for (int i = 0; i < pattern.Length; i++)
        {
            char c = pattern[i];
            int atom = -1;
            if (c == '\\' && i + 1 < pattern.Length)
            {
                char n = pattern[++i];
                if (n is 'W' or 'S' or 'D' or 'P' or 'X' or 'R' or 'N' or 'C' or 'b' or 'B' or 'A' or 'z' or 'Z' or 'G') return categories;
                // A class inside a negated class counts as named too: Rust leaves the characters above U+FFFF it
                // holds out, .NET not - such characters are refused at run time like any named one.
                if (n == 'w') { word = true; continue; } // checked per character with IsWord
                if (n == 'd') { categories.Add(UnicodeCategory.DecimalDigitNumber); continue; }
                if (n == 's') continue; // White_Space is all below U+FFFF
                if (n == 'p')
                {
                    int close = pattern.IndexOf('}', i);
                    if (i + 1 >= pattern.Length || pattern[i + 1] != '{' || close < 0) return categories;
                    var named = PropertyCategories(pattern.Substring(i + 2, close - i - 2));
                    // Cs: .NET matches each half of a pair (the Rust path never) - refuse such text.
                    if (named == null || named.Contains(UnicodeCategory.Surrogate)) return categories;
                    categories.UnionWith(named);
                    i = close;
                    continue;
                }
                if (n == 'x' && i + 1 < pattern.Length && pattern[i + 1] == '{') return categories;
                if (n == 'u' && i + 4 < pattern.Length
                    && int.TryParse(pattern.AsSpan(i + 1, 4), NumberStyles.AllowHexSpecifier, null, out int code))
                {
                    atom = code;
                    i += 4;
                }
                else atom = n;
            }
            else if (!inClass && c == '.') { if (!Greedy(i + 1)) return categories; continue; }
            else if (!inClass && c == '^') return categories;
            // Lookarounds and other (?..) constructs; a plain (?: group is fine.
            else if (!inClass && c == '(' && i + 1 < pattern.Length && pattern[i + 1] == '?'
                     && !(i + 2 < pattern.Length && pattern[i + 2] == ':')) return categories;
            else if (!inClass && c == '(') { depth++; continue; }
            else if (!inClass && c == ')') { depth--; continue; }
            else if (!inClass && c is '|' or '*' or '+' or '?' or '{' or '}' or ',') continue;
            else if (c == '[' && !inClass)
            {
                inClass = true; previous = -1; range = false;
                negated = i + 1 < pattern.Length && pattern[i + 1] == '^';
                if (negated) i++;
                continue;
            }
            else if (c == ']' && inClass)
            {
                if (negated && !Greedy(i + 1)) return categories;
                inClass = negated = false;
                continue;
            }
            else if (c == '-' && inClass && previous >= 0) { range = true; continue; }
            else atom = c;
            if (atom is >= 0xD800 and <= 0xDFFF) return categories;
            if (inClass)
            {
                if (range && previous <= 0xDFFF && atom >= 0xD800) return categories;
                previous = range ? -1 : atom;
                range = false;
            }
        }
        hard = false;
        return categories;
    }

    /// <summary>The general categories a \p{..} name covers (one or two letters, short or long name); null = not a
    /// general category (scripts and binary properties are refused).</summary>
    private static UnicodeCategory[]? PropertyCategories(string name)
    {
        var all = Enum.GetValues<UnicodeCategory>();
        string Short(UnicodeCategory u) => u switch
        {
            UnicodeCategory.UppercaseLetter => "Lu", UnicodeCategory.LowercaseLetter => "Ll", UnicodeCategory.TitlecaseLetter => "Lt",
            UnicodeCategory.ModifierLetter => "Lm", UnicodeCategory.OtherLetter => "Lo", UnicodeCategory.NonSpacingMark => "Mn",
            UnicodeCategory.SpacingCombiningMark => "Mc", UnicodeCategory.EnclosingMark => "Me", UnicodeCategory.DecimalDigitNumber => "Nd",
            UnicodeCategory.LetterNumber => "Nl", UnicodeCategory.OtherNumber => "No", UnicodeCategory.SpaceSeparator => "Zs",
            UnicodeCategory.LineSeparator => "Zl", UnicodeCategory.ParagraphSeparator => "Zp", UnicodeCategory.Control => "Cc",
            UnicodeCategory.Format => "Cf", UnicodeCategory.Surrogate => "Cs", UnicodeCategory.PrivateUse => "Co",
            UnicodeCategory.ConnectorPunctuation => "Pc", UnicodeCategory.DashPunctuation => "Pd", UnicodeCategory.OpenPunctuation => "Ps",
            UnicodeCategory.ClosePunctuation => "Pe", UnicodeCategory.InitialQuotePunctuation => "Pi", UnicodeCategory.FinalQuotePunctuation => "Pf",
            UnicodeCategory.OtherPunctuation => "Po", UnicodeCategory.MathSymbol => "Sm", UnicodeCategory.CurrencySymbol => "Sc",
            UnicodeCategory.ModifierSymbol => "Sk", UnicodeCategory.OtherSymbol => "So", _ => "Cn",
        };
        string n = name switch
        {
            "Letter" => "L", "Mark" => "M", "Number" => "N", "Punctuation" => "P", "Symbol" => "S", "Separator" => "Z", "Other" => "C",
            "Control" => "Cc", "Format" => "Cf", _ => name,
        };
        if (n.Length is < 1 or > 2 || "LMNPSZC".IndexOf(n[0]) < 0) return null;
        var hit = all.Where(u => n.Length == 1 ? Short(u)[0] == n[0] : Short(u) == n).ToArray();
        return hit.Length == 0 ? null : hit;
    }

    /// <summary>The regex steps' guard (see <see cref="AstralCategories"/>): text passes when no character above
    /// U+FFFF in it can be matched; otherwise it is refused (<see cref="BmpOnly"/>), never tokenized differently.</summary>
    internal static Func<string, string> Guard(string pattern)
    {
        var categories = AstralCategories(pattern, out bool hard, out bool word);
        // A pattern that can match empty text also matches between the two halves of a pair in .NET.
        if (hard || Compile(pattern).IsMatch("")) return BmpOnly;
        if (categories.Count == 0 && !word) return static s => s;
        return s =>
        {
            for (int i = 0; i < s.Length; i++)
                if (char.IsHighSurrogate(s[i]) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1]))
                {
                    var rune = new Rune(s[i], s[i + 1]);
                    var category = Rune.GetUnicodeCategory(rune);
                    // OtherNotAssigned: newer than .NET's tables, the Rust tables may know it - refuse, never guess.
                    if (categories.Contains(category) || (word && IsWord(rune)) || category == UnicodeCategory.OtherNotAssigned) BmpOnly(s);
                    i++;
                }
            return s;
        };
    }

    internal static Regex Compile(string regex) => new(OnigClasses(regex), RegexOptions.CultureInvariant);

    internal static string OnigClasses(string regex)
    {
        var sb = new StringBuilder(regex.Length);
        int inClass = 0, i = 0;
        while (i < regex.Length)
        {
            char c = regex[i];
            if (c == '\\' && i + 1 < regex.Length)
            {
                char next = regex[i + 1];
                if (next is 'b' or 'B' && inClass == 0) throw new NotSupportedException($"tokenizer regex: \\{next}");
                string? set = Class(next);
                string? negated = char.IsUpper(next) ? Class(char.ToLowerInvariant(next)) : null;
                if (set != null) sb.Append(inClass > 0 ? set : "[" + set + "]");
                else if (negated != null)
                {
                    // A negated class inside a bracket class has no .NET spelling as a union: refuse it, never guess.
                    if (inClass > 0) throw new NotSupportedException($"tokenizer regex: \\{next} inside a character class");
                    sb.Append("[^").Append(negated).Append(']');
                }
                else sb.Append(c).Append(next);
                i += 2;
                continue;
            }
            // Only plain classes: .NET reads a nested '[', a leading ']' and the anchors and boundaries
            // ($, \b, \B) otherwise than the Rust regex crate does - refuse them, never guess.
            if (c == '[')
            {
                if (inClass > 0) throw new NotSupportedException("tokenizer regex: '[' inside a character class");
                inClass++;
                sb.Append(c);
                i++;
                if (i < regex.Length && regex[i] == '^') { sb.Append('^'); i++; }
                if (i < regex.Length && regex[i] == ']') throw new NotSupportedException("tokenizer regex: a class starting with ']'");
                continue;
            }
            if (inClass > 0 && i + 1 < regex.Length && (c is '&' or '-' or '~') && regex[i + 1] == c)
                throw new NotSupportedException($"tokenizer regex: class set operation '{c}{c}'");
            if (c == ']' && inClass > 0) inClass--;
            else if (c == '$' && inClass == 0) throw new NotSupportedException("tokenizer regex: '$'");
            sb.Append(c);
            i++;
        }
        return sb.ToString();

        static string? Class(char c) => c switch { 'w' => OnigWord, 's' => OnigSpace, 'd' => OnigDigit, _ => null };
    }

    /// <summary>HF NormalizedString::lowercase: Rust <c>char::to_lowercase</c> on every character (full mappings:
    /// U+0130 becomes "i\u0307").</summary>
    private static string Lowercase(string s)
    {
        var sb = new StringBuilder(s.Length);
        for (int i = 0; i < s.Length;)
        {
            int len = char.IsSurrogatePair(s, i) ? 2 : 1;
            if (s[i] == '\u0130') sb.Append("i\u0307");
            else sb.Append(s.Substring(i, len).ToLowerInvariant());
            i += len;
        }
        return sb.ToString();
    }

    private static string StripMarks(string s)
    {
        var sb = new StringBuilder(s.Length);
        for (int i = 0; i < s.Length;)
        {
            int len = char.IsSurrogatePair(s, i) ? 2 : 1;
            UnicodeCategory cat = CharUnicodeInfo.GetUnicodeCategory(s, i);
            if (cat != UnicodeCategory.NonSpacingMark && cat != UnicodeCategory.SpacingCombiningMark && cat != UnicodeCategory.EnclosingMark)
                sb.Append(s, i, len);
            i += len;
        }
        return sb.ToString();
    }
}
