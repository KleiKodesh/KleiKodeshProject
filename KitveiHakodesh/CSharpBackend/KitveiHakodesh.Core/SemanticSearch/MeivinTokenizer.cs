using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// The Unigram tokenizer of Otzaria's Meivin model (its <c>tokenizer.json</c>), encoding as HF
/// <c>tokenizers</c> does with <c>add_special_tokens = true</c>: added tokens split first (literal
/// match in the raw text), each remaining piece normalized (NFKC / Replace sequence), the Metaspace
/// pre-tokenizer, Viterbi over the piece scores (unknown = min score - 10, consecutive unknowns fused),
/// then the [CLS] A [SEP] template. Port of the search engine's Dart <c>meivin_tokenizer.dart</c>.
/// </summary>
public sealed class MeivinTokenizer
{
    private readonly Dictionary<string, int> _vocab;
    private readonly double[] _scores;
    private readonly int _unkId;
    private readonly double _unkScore;
    private readonly int _maxPieceRunes;
    private readonly List<(string Text, int Id)> _added;
    private readonly List<Func<string, string>> _normalizers = new();
    private readonly string _replacement;
    private readonly bool _prependAlways, _split;
    private readonly int? _clsId, _sepId;

    private MeivinTokenizer(JsonElement j)
    {
        var model = j.GetProperty("model");
        if (model.GetProperty("type").GetString() != "Unigram") throw new InvalidDataException("tokenizer.json: not a Unigram model");
        if (model.TryGetProperty("byte_fallback", out var bf) && bf.ValueKind == JsonValueKind.True)
            throw new InvalidDataException("tokenizer.json: byte_fallback is not supported");
        var vocab = model.GetProperty("vocab");
        _vocab = new Dictionary<string, int>(vocab.GetArrayLength(), StringComparer.Ordinal);
        _scores = new double[vocab.GetArrayLength()];
        double min = double.PositiveInfinity;
        int maxRunes = 1, i = 0;
        foreach (var e in vocab.EnumerateArray())
        {
            string piece = e[0].GetString()!;
            double score = e[1].GetDouble();
            _vocab.TryAdd(piece, i);
            _scores[i++] = score;
            if (score < min) min = score;
            int n = 0;
            foreach (var _ in piece.EnumerateRunes()) n++;
            if (n > maxRunes) maxRunes = n;
        }
        _unkId = model.GetProperty("unk_id").GetInt32();
        _unkScore = min - 10.0;
        _maxPieceRunes = maxRunes;
        _added = new();
        if (j.TryGetProperty("added_tokens", out var added) && added.ValueKind == JsonValueKind.Array)
            foreach (var t in added.EnumerateArray())
            {
                foreach (string opt in new[] { "normalized", "single_word", "lstrip", "rstrip" })
                    if (t.TryGetProperty(opt, out var o) && o.ValueKind == JsonValueKind.True)
                        throw new InvalidDataException($"tokenizer.json: added token option {opt} is not supported");
                _added.Add((t.GetProperty("content").GetString()!, t.GetProperty("id").GetInt32()));
            }
        _added.Sort((a, b) => b.Text.Length.CompareTo(a.Text.Length)); // stable enough: longest first
        if (j.TryGetProperty("normalizer", out var norm) && norm.ValueKind == JsonValueKind.Object) AddNormalizer(norm);
        var pre = j.GetProperty("pre_tokenizer");
        if (pre.GetProperty("type").GetString() != "Metaspace") throw new InvalidDataException("tokenizer.json: pre_tokenizer is not Metaspace");
        string scheme = pre.TryGetProperty("prepend_scheme", out var ps) ? ps.GetString() ?? "always" : "always";
        if (scheme != "always" && scheme != "never") throw new InvalidDataException($"tokenizer.json: prepend_scheme {scheme}");
        _replacement = pre.GetProperty("replacement").GetString()!;
        _prependAlways = scheme == "always";
        _split = !pre.TryGetProperty("split", out var sp) || sp.ValueKind != JsonValueKind.False;
        _clsId = Special(j, "[CLS]");
        _sepId = Special(j, "[SEP]");
    }

    private static int? Special(JsonElement j, string name) =>
        j.TryGetProperty("post_processor", out var pp) && pp.ValueKind == JsonValueKind.Object
        && pp.TryGetProperty("special_tokens", out var st) && st.TryGetProperty(name, out var t)
            ? t.GetProperty("ids")[0].GetInt32() : null;

    private void AddNormalizer(JsonElement n)
    {
        string? type = n.TryGetProperty("type", out var t) ? t.GetString() : null;
        switch (type)
        {
            case "Sequence":
                foreach (var s in n.GetProperty("normalizers").EnumerateArray()) AddNormalizer(s);
                break;
            case "NFKC": _normalizers.Add(s => s.Normalize(NormalizationForm.FormKC)); break;
            case "NFC": _normalizers.Add(s => s.Normalize(NormalizationForm.FormC)); break;
            case "NFKD": _normalizers.Add(s => s.Normalize(NormalizationForm.FormKD)); break;
            case "NFD": _normalizers.Add(s => s.Normalize(NormalizationForm.FormD)); break;
            case "Replace":
                var p = n.GetProperty("pattern");
                string content = n.GetProperty("content").GetString()!;
                if (p.TryGetProperty("Regex", out var re))
                {
                    var regex = new Regex(re.GetString()!, RegexOptions.CultureInvariant);
                    _normalizers.Add(s => regex.Replace(s, content));
                }
                else
                {
                    string lit = p.GetProperty("String").GetString()!;
                    _normalizers.Add(s => s.Replace(lit, content, StringComparison.Ordinal));
                }
                break;
            case null: break;
            default: throw new InvalidDataException($"tokenizer.json: normalizer {type} is not supported");
        }
    }

    public static MeivinTokenizer FromFile(string path)
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(path));
        return new MeivinTokenizer(doc.RootElement);
    }

    /// <summary>Token ids with the template's specials; <paramref name="maxTokens"/> truncates on
    /// the right keeping the specials (the total counts them).</summary>
    public long[] Encode(string text, int maxTokens)
    {
        var content = new List<int>();
        foreach (var (piece, addedId) in SplitAdded(text))
        {
            if (addedId is int id) content.Add(id);
            else EncodePiece(piece, content);
        }
        int specials = (_clsId == null ? 0 : 1) + (_sepId == null ? 0 : 1);
        if (maxTokens > 0 && content.Count + specials > maxTokens)
            content.RemoveRange(Math.Max(0, maxTokens - specials), content.Count - Math.Max(0, maxTokens - specials));
        var ids = new List<long>(content.Count + 2);
        if (_clsId is int c) ids.Add(c);
        foreach (int x in content) ids.Add(x);
        if (_sepId is int s) ids.Add(s);
        return ids.ToArray();
    }

    private List<(string, int?)> SplitAdded(string text)
    {
        var output = new List<(string, int?)>();
        int start = 0, i = 0;
        while (i < text.Length)
        {
            (string Text, int Id)? hit = null;
            foreach (var a in _added)
                if (string.CompareOrdinal(text, i, a.Text, 0, a.Text.Length) == 0 && i + a.Text.Length <= text.Length) { hit = a; break; }
            if (hit == null) { i++; continue; }
            if (i > start) output.Add((text.Substring(start, i - start), null));
            output.Add((hit.Value.Text, hit.Value.Id));
            i += hit.Value.Text.Length;
            start = i;
        }
        if (start < text.Length) output.Add((text.Substring(start), null));
        return output;
    }

    private void EncodePiece(string raw, List<int> output)
    {
        string s = raw;
        foreach (var n in _normalizers) s = n(s);
        if (s.Length == 0) return;
        s = s.Replace(" ", _replacement, StringComparison.Ordinal);
        if (_prependAlways && !s.StartsWith(_replacement, StringComparison.Ordinal)) s = _replacement + s;
        if (!_split) { Viterbi(s, output); return; }
        // MergedWithNext: each replacement starts a new word
        int b = 0;
        for (int k = 1; k <= s.Length; k++)
            if (k == s.Length || string.CompareOrdinal(s, k, _replacement, 0, _replacement.Length) == 0)
            {
                Viterbi(s.Substring(b, k - b), output);
                b = k;
            }
    }

    private void Viterbi(string word, List<int> output)
    {
        var runes = new List<string>();
        foreach (var r in word.EnumerateRunes()) runes.Add(r.ToString());
        int n = runes.Count;
        var best = new double[n + 1];
        var from = new int[n + 1];
        var ids = new int[n + 1];
        Array.Fill(best, double.NegativeInfinity);
        Array.Fill(from, -1);
        best[0] = 0;
        var sb = new StringBuilder();
        for (int i = 0; i < n; i++)
        {
            if (double.IsNegativeInfinity(best[i])) continue;
            bool single = false;
            sb.Clear();
            for (int len = 1; len <= _maxPieceRunes && i + len <= n; len++)
            {
                sb.Append(runes[i + len - 1]);
                if (!_vocab.TryGetValue(sb.ToString(), out int id)) continue;
                if (len == 1) single = true;
                double sc = best[i] + _scores[id];
                if (from[i + len] < 0 || sc > best[i + len]) { best[i + len] = sc; from[i + len] = i; ids[i + len] = id; }
            }
            if (!single)
            {
                double sc = best[i] + _unkScore;
                if (from[i + 1] < 0 || sc > best[i + 1]) { best[i + 1] = sc; from[i + 1] = i; ids[i + 1] = _unkId; }
            }
        }
        var rev = new List<int>();
        for (int e = n; e > 0; e = from[e]) rev.Add(ids[e]);
        int last = -1;
        bool any = false;
        for (int k = rev.Count - 1; k >= 0; k--)
        {
            int id = rev[k];
            if (id == _unkId && any && last == _unkId) continue; // fuse consecutive unknowns
            output.Add(id);
            last = id;
            any = true;
        }
    }
}
