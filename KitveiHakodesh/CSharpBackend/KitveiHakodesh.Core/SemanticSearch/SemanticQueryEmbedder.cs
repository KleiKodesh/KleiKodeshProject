using System.Text.Json;
using Microsoft.ML.OnnxRuntime;
using Microsoft.ML.OnnxRuntime.Tensors;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// Embeds a search query with Pardes's open model (folder <c>pardes-model</c>: <c>pardes-model.json</c>,
/// the ONNX file, <c>tokenizer.json</c>), as Pardes's OnnxEmbeddingProvider does for a query:
/// prefix + cleaned text, at most <c>queryMaxTokens</c> tokens, the <c>sentence_embedding</c> output.
/// The engine quantizes the floats the way Pardes does.
/// </summary>
public sealed class SemanticQueryEmbedder : IDisposable
{
    public const string ManifestFileName = "pardes-model.json";

    private readonly InferenceSession _session;
    private readonly SemanticTokenizer _tokenizer;
    private readonly object _runLock = new();
    private string? _lastQuery;
    private float[]? _lastVector;

    public string ModelId { get; }
    public int Dimension { get; }
    public string QueryPrefix { get; }
    public int QueryMaxTokens { get; }
    public string OutputName { get; }
    public string Attribution { get; }
    public string License { get; }

    private SemanticQueryEmbedder(string dir, JsonElement m)
    {
        int format = m.TryGetProperty("format", out var f) ? f.GetInt32() : -1;
        if (format != 1) throw new InvalidDataException($"{ManifestFileName}: format {format}, this app reads 1");
        string cleaner = m.GetProperty("cleaner").GetString() ?? "";
        if (!string.Equals(cleaner, SemanticQueryCleaner.Id, StringComparison.Ordinal))
            throw new InvalidDataException($"{ManifestFileName}: cleaner {cleaner}, this app has {SemanticQueryCleaner.Id}");
        ModelId = m.GetProperty("id").GetString() ?? "";
        Dimension = m.GetProperty("dimension").GetInt32();
        OutputName = Str(m, "output", "sentence_embedding");
        QueryPrefix = Str(m, "queryPrefix", "");
        QueryMaxTokens = m.TryGetProperty("queryMaxTokens", out var q) ? q.GetInt32() : 128;
        Attribution = Str(m, "attribution", "");
        License = Str(m, "license", "");
        string onnx = Path.Combine(dir, m.GetProperty("onnx").GetString()!);
        string tok = Path.Combine(dir, m.GetProperty("tokenizer").GetString()!);
        if (!File.Exists(onnx)) throw new FileNotFoundException("Semantic model file missing", onnx);
        _tokenizer = SemanticTokenizer.FromFile(tok);
        var options = new SessionOptions
        {
            GraphOptimizationLevel = Diagnostics?.Level ?? GraphOptimizationLevel.ORT_ENABLE_ALL,
            IntraOpNumThreads = Math.Max(1, Math.Min(4, Environment.ProcessorCount / 2)),
            InterOpNumThreads = 1,
        };
        // int8 weights as uint8: the same vectors on every CPU (OnnxInt8Weights)
        byte[] bytes = File.ReadAllBytes(onnx);
        int moved = 0;
        if (Diagnostics?.Uint8 ?? true) bytes = OnnxInt8Weights.ToUint8(bytes, out moved);
        _session = new InferenceSession(bytes, options);
        Uint8Tensors = moved;
    }

    private static string Str(JsonElement m, string name, string fallback) =>
        m.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? fallback : fallback;

    /// <summary>Diagnostics only (SemanticSearchCheck): the optimization level and weight conversion of the next Open.</summary>
    public static (GraphOptimizationLevel Level, bool Uint8)? Diagnostics { get; set; }

    /// <summary>How many int8 weight tensors the model loaded as uint8 (OnnxInt8Weights).</summary>
    public int Uint8Tensors { get; private set; }

    /// <summary>Opens the model folder; throws when the manifest or a file is missing or of another kind.</summary>
    public static SemanticQueryEmbedder Open(string modelDir)
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(modelDir, ManifestFileName)));
        return new SemanticQueryEmbedder(modelDir, doc.RootElement);
    }

    /// <summary>The query's embedding (normalized floats, <see cref="Dimension"/> long). The last query is cached.</summary>
    public float[] Embed(string query)
    {
        lock (_runLock)
        {
            if (_lastVector != null && string.Equals(_lastQuery, query, StringComparison.Ordinal)) return _lastVector;
            long[] ids = _tokenizer.Encode(QueryPrefix + SemanticQueryCleaner.Clean(query), QueryMaxTokens);
            var mask = new long[ids.Length];
            Array.Fill(mask, 1L);
            int[] shape = [1, ids.Length];
            var inputs = new List<NamedOnnxValue>
            {
                NamedOnnxValue.CreateFromTensor("input_ids", new DenseTensor<long>(ids, shape)),
                NamedOnnxValue.CreateFromTensor("attention_mask", new DenseTensor<long>(mask, shape)),
            };
            using var results = _session.Run(inputs, [OutputName]);
            var tensor = results[0].AsTensor<float>();
            if (tensor.Length != Dimension)
                throw new InvalidDataException($"The model returns {tensor.Length} values, expected {Dimension}");
            var vector = tensor.ToArray();
            _lastQuery = query;
            _lastVector = vector;
            return vector;
        }
    }

    public void Dispose() => _session.Dispose();
}
