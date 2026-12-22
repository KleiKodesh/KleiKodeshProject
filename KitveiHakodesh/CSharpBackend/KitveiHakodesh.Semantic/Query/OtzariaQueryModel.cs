using System.Text.Json;

namespace KitveiHakodesh.Semantic.Query;

/// <summary>
/// Otzaria's query model (port of the engine's semantic-query otzaria_query.rs, query role), as
/// otzaria_search_engine embeds a query (recipe.rs, onnx_backend.rs): model.json's normalization, then the role
/// recipe (<c>[QUERY] </c> + trimmed for text versions 2 and 4, <c>query: </c> for 3, as is for 1), truncated to
/// <c>query_max_tokens</c> (else <c>max_tokens</c>), the first output L2-normalized in f32.
/// </summary>
public sealed class OtzariaQueryModel : QueryModel
{
    public const string IdentityFileName = "model.json";
    private const string QueryPrefix = "[QUERY] ";

    private readonly OnnxQuerySession _session;
    private readonly Func<string, int, long[]> _encode; // Meivin: Unigram; Daas (BEREL): WordPiece
    private readonly int _textVersion, _normalizationVersion, _dimension;

    public int QueryMaxTokens { get; }
    public string FamilyId { get; }
    /// <summary>model.json's text, which a vector set install must match.</summary>
    public string IdentityJson { get; }
    public override int Dimension => _dimension;

    private OtzariaQueryModel(string dir, string graph)
    {
        IdentityJson = File.ReadAllText(Path.Combine(dir, IdentityFileName));
        using (var doc = JsonDocument.Parse(IdentityJson))
        {
            var m = doc.RootElement;
            long? Int(string k) => m.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out long x) ? x : null;
            _dimension = (int)(Int("embedding_dim") ?? throw new InvalidDataException("model.json: no embedding_dim"));
            long maxTokens = Int("max_tokens") ?? throw new InvalidDataException("model.json: no max_tokens");
            long queryMax = Int("query_max_tokens") ?? maxTokens;
            if (maxTokens <= 0 || queryMax <= 0 || queryMax > maxTokens)
                throw new InvalidDataException($"model.json: query_max_tokens {queryMax}, max_tokens {maxTokens}");
            QueryMaxTokens = (int)queryMax;
            _textVersion = (int)(Int("embedding_text_version") ?? 1);
            _normalizationVersion = (int)(Int("normalization_version") ?? 1);
            if (_textVersion is < 1 or > 4) throw new InvalidDataException($"model.json: embedding_text_version {_textVersion} is not supported");
            if (_normalizationVersion is not (1 or 2 or 4)) throw new InvalidDataException($"model.json: normalization_version {_normalizationVersion} is not supported");
            FamilyId = m.TryGetProperty("family_id", out var f) && f.ValueKind == JsonValueKind.String ? f.GetString()! : "";
        }
        _encode = Tokenizer(Path.Combine(dir, "tokenizer.json"));
        // Otzaria (embedding.rs for_text_recipe): text recipe 3 runs with KleidiAI off on every CPU.
        _session = new OnnxQuerySession(Path.Combine(dir, graph), null, otzaria: true, disableKleidiAi: _textVersion == 3);
    }

    public static new OtzariaQueryModel Open(string dir, string graph) => new(dir, graph);

    private static Func<string, int, long[]> Tokenizer(string path)
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(path));
        string? type = doc.RootElement.GetProperty("model").GetProperty("type").GetString();
        return type == "WordPiece" ? WordPieceTokenizer.FromJson(doc.RootElement).Encode : UnigramTokenizer.FromJson(doc.RootElement).Encode;
    }

    /// <summary>Otzaria's TextNormalizationRecipe::apply (1 = as is, 2 = pardes-clean-1, 4 = the Daas cleaner).</summary>
    internal static string Normalize(int normalizationVersion, string text) => normalizationVersion switch
    {
        2 => PardesCleaner.Clean(text),
        4 => DaasCleaner.Clean(text),
        _ => text,
    };

    /// <summary>Otzaria's EmbeddingTextRecipe::query_text on text already normalized.</summary>
    internal static string QueryRecipe(int textVersion, string normalized) => textVersion switch
    {
        2 or 4 => QueryPrefix + RustText.Trim(normalized),
        3 => "query: " + normalized,
        _ => normalized,
    };

    /// <summary>The text Otzaria feeds the tokenizer for a query: normalized, then the role recipe.</summary>
    public string QueryText(string query)
    {
        string normalized = Normalize(_normalizationVersion, query);
        if (RustText.Trim(normalized).Length == 0) throw new EmptyQueryException();
        return QueryRecipe(_textVersion, normalized);
    }

    protected override long[] Tokens(string query) => _encode(QueryText(query), QueryMaxTokens);

    protected override float[] Compute(string query)
    {
        float[] v = _session.Run(Tokens(query));
        if (v.Length != _dimension) throw new InvalidDataException($"the model returns {v.Length} values, expected {_dimension}");
        L2Normalize(v);
        return v;
    }

    /// <summary>Otzaria's l2_normalize in f32, step for step; a degenerate vector is an error.</summary>
    internal static void L2Normalize(float[] v)
    {
        float sum = 0;
        foreach (float x in v) { float sq = x * x; sum += sq; }
        float norm = MathF.Sqrt(sum);
        if (!float.IsFinite(norm) || norm <= 1e-12f) throw new InvalidDataException($"the model returned a vector of norm {norm}");
        float inv = 1.0f / norm;
        for (int i = 0; i < v.Length; i++) v[i] *= inv;
    }

    public override void Dispose() => _session.Dispose();
}

/// <summary>Rust's str helpers the ported code relies on.</summary>
internal static class RustText
{
    /// <summary>Rust <c>char::is_whitespace</c> (Unicode White_Space; not U+FEFF).</summary>
    public static bool IsWhiteSpace(char ch)
    {
        int c = ch;
        return (c >= 0x09 && c <= 0x0D) || c == 0x20 || c == 0x85 || c == 0xA0 || c == 0x1680
            || (c >= 0x2000 && c <= 0x200A) || c == 0x2028 || c == 0x2029 || c == 0x202F || c == 0x205F || c == 0x3000;
    }

    /// <summary>Rust <c>str::trim</c>.</summary>
    public static string Trim(string s)
    {
        int a = 0, b = s.Length;
        while (a < b && IsWhiteSpace(s[a])) a++;
        while (b > a && IsWhiteSpace(s[b - 1])) b--;
        return s.Substring(a, b - a);
    }
}
