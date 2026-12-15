using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// A Hugging Face <c>tokenizer.json</c> of the WordPiece kind, as the semantic query models ship it: normalizers
/// (Sequence, NFC/NFD/NFKC/NFKD, Lowercase, StripAccents, Replace), pre-tokenizers (Sequence, Whitespace,
/// WhitespaceSplit, Split), WordPiece and the TemplateProcessing special tokens. A port of Pardes's
/// <c>HfTokenizer.kt</c> step for step, so the query gets the same ids as in Pardes (and as the Python
/// <c>tokenizers</c> library). Anything else in the file is refused rather than guessed.
/// </summary>
public sealed class SemanticTokenizer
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

    private SemanticTokenizer(List<Func<string, string>> normalizers, Func<string, List<string>> preTokenizer,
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
    public static SemanticTokenizer FromFile(string path)
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(path));
        return FromJson(doc.RootElement);
    }

    public static SemanticTokenizer FromJson(JsonElement root)
    {
        JsonElement model = root.GetProperty("model");
        string type = model.GetProperty("type").GetString()!;
        if (type != "WordPiece") throw new NotSupportedException($"Unsupported tokenizer model: {type}");
        var vocab = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (JsonProperty p in model.GetProperty("vocab").EnumerateObject()) vocab[p.Name] = p.Value.GetInt32();
        string unk = Str(model, "unk_token") ?? "[UNK]";
        if (!vocab.TryGetValue(unk, out int unkId)) throw new InvalidDataException($"No id for the unknown token {unk}");
        var (prefix, suffix) = PostProcessor(Opt(root, "post_processor"));
        return new SemanticTokenizer(
            Normalizers(Opt(root, "normalizer")),
            PreTokenizer(Opt(root, "pre_tokenizer")),
            vocab,
            unkId,
            Str(model, "continuing_subword_prefix") ?? "##",
            model.TryGetProperty("max_input_chars_per_word", out JsonElement m) && m.ValueKind == JsonValueKind.Number ? m.GetInt32() : 100,
            prefix,
            suffix,
            AddedTokens(Opt(root, "added_tokens")));
    }

    private static JsonElement? Opt(JsonElement e, string name) =>
        e.TryGetProperty(name, out JsonElement v) && v.ValueKind != JsonValueKind.Null ? v : null;

    private static string? Str(JsonElement e, string name) =>
        e.TryGetProperty(name, out JsonElement v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    private static bool Flag(JsonElement e, string name) =>
        e.TryGetProperty(name, out JsonElement v) && v.ValueKind == JsonValueKind.True;

    private static List<KeyValuePair<string, int>> AddedTokens(JsonElement? array)
    {
        var output = new List<KeyValuePair<string, int>>();
        if (array == null) return output;
        foreach (JsonElement token in array.Value.EnumerateArray())
        {
            string content = token.GetProperty("content").GetString()!;
            if (content.Length == 0 || Flag(token, "normalized") || Flag(token, "single_word") || Flag(token, "lstrip") || Flag(token, "rstrip"))
                throw new NotSupportedException("Unsupported added token");
            output.Add(new KeyValuePair<string, int>(content, token.GetProperty("id").GetInt32()));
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
                    output.Add(s => s.Replace(literal, content));
                }
                else
                {
                    Regex regex = Compile(pattern.GetProperty("Regex").GetString()!);
                    output.Add(s => regex.Replace(s, content.Replace("$", "$$")));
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
            case "Whitespace": return Split(Compile(@"\w+|[^\w\s]+"), "Removed", invert: true);
            case "WhitespaceSplit": return Split(Compile(@"\s+"), "Removed", invert: false);
            case "Split":
            {
                JsonElement pattern = obj.GetProperty("pattern");
                Regex regex = pattern.TryGetProperty("String", out JsonElement lit)
                    ? new Regex(Regex.Escape(lit.GetString()!), RegexOptions.CultureInvariant)
                    : Compile(pattern.GetProperty("Regex").GetString()!);
                return Split(regex, obj.GetProperty("behavior").GetString()!, Flag(obj, "invert"));
            }
            default: throw new NotSupportedException($"Unsupported pre-tokenizer: {type}");
        }
    }

    private static Func<string, List<string>> Split(Regex regex, string behavior, bool invert)
    {
        if (behavior != "Removed" && behavior != "Isolated") throw new NotSupportedException($"Unsupported Split behavior: {behavior}");
        bool isolated = behavior == "Isolated";
        return s =>
        {
            var output = new List<string>();
            int last = 0;
            for (Match m = regex.Match(s); m.Success; m = m.NextMatch())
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

    private static (int[] Prefix, int[] Suffix) PostProcessor(JsonElement? node)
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

    // Oniguruma's \w \s \d (Unicode) in .NET terms, as HfTokenizer.kt rewrites them for Java
    private const string OnigWord = @"\p{L}\p{M}\p{Nd}\p{Pc}";
    private const string OnigSpace = @"\t\n\u000B\f\r \u0085\p{Z}";
    private const string OnigDigit = @"\p{Nd}";

    private static Regex Compile(string regex) => new(OnigClasses(regex), RegexOptions.CultureInvariant);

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
                string? set = Class(next);
                string? negated = char.IsUpper(next) ? Class(char.ToLowerInvariant(next)) : null;
                if (set != null) sb.Append(inClass > 0 ? set : "[" + set + "]");
                else if (negated != null) sb.Append("[^").Append(negated).Append(']');
                else sb.Append(c).Append(next);
                i += 2;
                continue;
            }
            if (c == '[') inClass++;
            else if (c == ']' && inClass > 0) inClass--;
            sb.Append(c);
            i++;
        }
        return sb.ToString();

        static string? Class(char c) => c switch { 'w' => OnigWord, 's' => OnigSpace, 'd' => OnigDigit, _ => null };
    }

    private static string Lowercase(string s)
    {
        var sb = new StringBuilder(s.Length);
        for (int i = 0; i < s.Length;)
        {
            int cp = char.ConvertToUtf32(s, i);
            string str = char.ConvertFromUtf32(cp);
            UnicodeCategory cat = CharUnicodeInfo.GetUnicodeCategory(s, i);
            sb.Append(cat == UnicodeCategory.UppercaseLetter || cat == UnicodeCategory.TitlecaseLetter ? str.ToLowerInvariant() : str);
            i += str.Length;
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
