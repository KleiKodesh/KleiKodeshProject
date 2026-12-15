using System.Text.Json;
using Microsoft.ML.OnnxRuntime;
using Microsoft.ML.OnnxRuntime.Tensors;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// Embeds a query with one of Otzaria's own models (<see cref="OtzariaSemanticModel"/>; its folder holds
/// <c>model.json</c>, <c>tokenizer.json</c> and the graph), as Otzaria does (recipe.rs + onnx_backend.rs):
/// the text normalization and role prefix of model.json, truncated to <c>query_max_tokens</c>,
/// the first output L2-normalized in f32. Port of the search engine's Dart <c>meivin_embedder.dart</c>.
/// </summary>
public sealed class MeivinQueryEmbedder : IDisposable
{
    public const string IdentityFileName = "model.json";

    private readonly InferenceSession _session;
    private readonly Func<string, int, long[]> _tokenize; // Meivin: Unigram; Daas (BEREL): WordPiece
    private readonly string[] _inputs;
    private readonly string _output;
    private readonly int _textVersion, _normalizationVersion;
    private readonly object _runLock = new();
    private string? _lastQuery;
    private float[]? _lastVector;

    public string FamilyId { get; }
    public int Dimension { get; }
    public int QueryMaxTokens { get; }
    /// <summary>model.json's text, which a vector set install must match.</summary>
    public string IdentityJson { get; }

    private MeivinQueryEmbedder(string dir, string graph)
    {
        IdentityJson = File.ReadAllText(Path.Combine(dir, IdentityFileName));
        using var doc = JsonDocument.Parse(IdentityJson);
        var m = doc.RootElement;
        FamilyId = m.TryGetProperty("family_id", out var f) ? f.GetString() ?? "" : "";
        Dimension = m.GetProperty("embedding_dim").GetInt32();
        QueryMaxTokens = m.TryGetProperty("query_max_tokens", out var q) ? q.GetInt32() : m.GetProperty("max_tokens").GetInt32();
        _textVersion = m.TryGetProperty("embedding_text_version", out var t) ? t.GetInt32() : 1;
        _normalizationVersion = m.TryGetProperty("normalization_version", out var n) ? n.GetInt32() : 1;
        if (_textVersion is < 1 or > 3) throw new InvalidDataException($"model.json: embedding_text_version {_textVersion} is not supported");
        if (_normalizationVersion is not (1 or 2 or 4)) throw new InvalidDataException($"model.json: normalization_version {_normalizationVersion} is not supported");
        string onnx = Path.Combine(dir, graph);
        if (!File.Exists(onnx)) throw new FileNotFoundException("Otzaria model file missing", onnx);
        _tokenize = Tokenizer(Path.Combine(dir, "tokenizer.json"));
        var options = new SessionOptions
        {
            GraphOptimizationLevel = GraphOptimizationLevel.ORT_ENABLE_ALL,
            IntraOpNumThreads = Math.Max(1, Math.Min(4, Environment.ProcessorCount / 2)),
            InterOpNumThreads = 1,
        };
        _session = new InferenceSession(onnx, options);
        _inputs = _session.InputMetadata.Keys.ToArray();
        _output = _session.OutputMetadata.Keys.First();
    }

    private static Func<string, int, long[]> Tokenizer(string path)
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(path));
        string? type = doc.RootElement.GetProperty("model").GetProperty("type").GetString();
        return type == "WordPiece" ? SemanticTokenizer.FromJson(doc.RootElement).Encode : MeivinTokenizer.FromJson(doc.RootElement).Encode;
    }

    /// <summary>Opens an Otzaria model folder; throws when a file is missing or of another kind.</summary>
    public static MeivinQueryEmbedder Open(string modelDir, string graph) => new(modelDir, graph);

    /// <summary>The query text Otzaria feeds the tokenizer (normalized, then the role recipe).</summary>
    public string QueryText(string query)
    {
        string normalized = _normalizationVersion switch
        {
            2 => SemanticQueryCleaner.Clean(query),
            4 => DaasQueryCleaner.Clean(query),
            _ => query,
        };
        if (RustTrim(normalized).Length == 0) throw new ArgumentException("The query holds no text", nameof(query));
        return _textVersion switch
        {
            2 => "[QUERY] " + RustTrim(normalized),
            3 => "query: " + normalized,
            _ => normalized,
        };
    }

    public long[] QueryTokens(string query) => _tokenize(QueryText(query), QueryMaxTokens);

    /// <summary>The query's embedding, L2-normalized (Otzaria's query vector). The last query is cached.</summary>
    public float[] Embed(string query)
    {
        lock (_runLock)
        {
            if (_lastVector != null && string.Equals(_lastQuery, query, StringComparison.Ordinal)) return _lastVector;
            long[] ids = QueryTokens(query);
            int[] shape = [1, ids.Length];
            var inputs = new List<NamedOnnxValue>();
            foreach (string name in _inputs)
            {
                var data = new long[ids.Length];
                if (name == "input_ids") ids.CopyTo(data, 0);
                else if (name == "attention_mask") Array.Fill(data, 1L);
                inputs.Add(NamedOnnxValue.CreateFromTensor(name, new DenseTensor<long>(data, shape)));
            }
            using var results = _session.Run(inputs, [_output]);
            var vector = results[0].AsTensor<float>().ToArray();
            if (vector.Length != Dimension)
                throw new InvalidDataException($"The model returns {vector.Length} values, expected {Dimension}");
            L2Normalize(vector);
            _lastQuery = query;
            _lastVector = vector;
            return vector;
        }
    }

    /// <summary>Otzaria's <c>l2_normalize</c> in f32 step for step.</summary>
    private static void L2Normalize(float[] v)
    {
        float sum = 0;
        foreach (float x in v) { float sq = x * x; sum += sq; }
        float norm = MathF.Sqrt(sum);
        if (!float.IsFinite(norm) || norm <= 1e-12f) throw new InvalidDataException($"The model returned a vector of norm {norm}");
        float inv = 1.0f / norm;
        for (int i = 0; i < v.Length; i++) v[i] *= inv;
    }

    /// <summary>Rust <c>str::trim</c> (Unicode White_Space; not U+FEFF).</summary>
    private static string RustTrim(string s)
    {
        static bool Ws(char ch)
        {
            int c = ch;
            return (c >= 0x09 && c <= 0x0D) || c == 0x20 || c == 0x85 || c == 0xA0 || c == 0x1680
                || (c >= 0x2000 && c <= 0x200A) || c == 0x2028 || c == 0x2029 || c == 0x202F || c == 0x205F || c == 0x3000;
        }
        int a = 0, b = s.Length;
        while (a < b && Ws(s[a])) a++;
        while (b > a && Ws(s[b - 1])) b--;
        return s.Substring(a, b - a);
    }

    public void Dispose() => _session.Dispose();
}
