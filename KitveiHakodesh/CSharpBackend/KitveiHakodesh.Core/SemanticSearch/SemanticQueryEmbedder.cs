using System.Text.Json;
using Microsoft.ML.OnnxRuntime;
using Microsoft.ML.OnnxRuntime.Tensors;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// Embeds a search query with Pardes's open model (folder <c>pardes-model</c>: <c>pardes-model.json</c>,
/// the ONNX file, <c>tokenizer.json</c>), as Pardes's OnnxEmbeddingProvider does for a query:
/// prefix + cleaned text, at most <c>queryMaxTokens</c> tokens, the <c>sentence_embedding</c> output.
/// The engine quantizes the floats the way Pardes does. A format-2 model (packs 6 and 7) is several such models
/// joined: <see cref="JointQueryModel"/>.
/// </summary>
public sealed class SemanticQueryEmbedder : IDisposable
{
    public const string ManifestFileName = "pardes-model.json";

    private const int FormatSingle = 1;
    private const int FormatJoint = 2;

    private readonly InferenceSession? _session;
    private readonly SemanticTokenizer? _tokenizer;
    private readonly JointQueryModel? _joint;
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

    /// <summary>Throws <see cref="InvalidDataException"/> when the manifest is of a kind this app does not read. Returns its format.</summary>
    internal static int CheckReadable(JsonElement m)
    {
        int format = m.TryGetProperty("format", out var f) && f.ValueKind == JsonValueKind.Number ? f.GetInt32() : -1;
        if (format is not (FormatSingle or FormatJoint))
            throw new InvalidDataException($"{ManifestFileName}: format {format}, this app reads {FormatSingle} and {FormatJoint}");
        string cleaner = Str(m, "cleaner", "");
        if (!string.Equals(cleaner, SemanticQueryCleaner.Id, StringComparison.Ordinal))
            throw new InvalidDataException($"{ManifestFileName}: cleaner {cleaner}, this app has {SemanticQueryCleaner.Id}");
        return format;
    }

    private SemanticQueryEmbedder(string dir, JsonElement m, bool isPart)
    {
        int format = CheckReadable(m);
        ModelId = m.GetProperty("id").GetString() ?? "";
        Dimension = m.GetProperty("dimension").GetInt32();
        OutputName = Str(m, "output", "sentence_embedding");
        QueryPrefix = Str(m, "queryPrefix", "");
        QueryMaxTokens = m.TryGetProperty("queryMaxTokens", out var q) ? q.GetInt32() : 128;
        Attribution = Str(m, "attribution", "");
        License = Str(m, "license", "");
        if (format == FormatJoint)
        {
            if (isPart) throw new InvalidDataException($"{dir}: a part of a joint model is joint itself");
            _joint = JointQueryModel.Open(dir, m, Dimension);
            return;
        }
        string onnx = Path.Combine(dir, m.GetProperty("onnx").GetString()!);
        string tok = Path.Combine(dir, m.GetProperty("tokenizer").GetString()!);
        if (!File.Exists(onnx)) throw new FileNotFoundException("Semantic model file missing", onnx);
        _tokenizer = SemanticTokenizer.FromFile(tok);
        var options = new SessionOptions
        {
            GraphOptimizationLevel = GraphOptimizationLevel.ORT_ENABLE_ALL,
            IntraOpNumThreads = Math.Max(1, Math.Min(4, Environment.ProcessorCount / 2)),
            InterOpNumThreads = 1,
        };
        _session = new InferenceSession(onnx, options);
    }

    private static string Str(JsonElement m, string name, string fallback) =>
        m.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? fallback : fallback;

    /// <summary>Opens the model folder; throws when the manifest or a file is missing or of another kind.</summary>
    public static SemanticQueryEmbedder Open(string modelDir) => Open(modelDir, isPart: false);

    internal static SemanticQueryEmbedder Open(string modelDir, bool isPart)
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(modelDir, ManifestFileName)));
        return new SemanticQueryEmbedder(modelDir, doc.RootElement, isPart);
    }

    /// <summary>The query's embedding (normalized floats, <see cref="Dimension"/> long). The last query is cached.</summary>
    public float[] Embed(string query)
    {
        lock (_runLock)
        {
            if (_lastVector != null && string.Equals(_lastQuery, query, StringComparison.Ordinal)) return _lastVector;
            var vector = _joint != null ? _joint.Embed(query) : Run(query);
            _lastQuery = query;
            _lastVector = vector;
            return vector;
        }
    }

    /// <summary>The token ids the model gets for a query (of a joint model: none, each part has its own).</summary>
    public long[] QueryTokens(string query) =>
        _tokenizer == null ? [] : _tokenizer.Encode(QueryPrefix + SemanticQueryCleaner.Clean(query), QueryMaxTokens);

    private float[] Run(string query)
    {
        long[] ids = QueryTokens(query);
        var mask = new long[ids.Length];
        Array.Fill(mask, 1L);
        int[] shape = [1, ids.Length];
        var inputs = new List<NamedOnnxValue>
        {
            NamedOnnxValue.CreateFromTensor("input_ids", new DenseTensor<long>(ids, shape)),
            NamedOnnxValue.CreateFromTensor("attention_mask", new DenseTensor<long>(mask, shape)),
        };
        using var results = _session!.Run(inputs, [OutputName]);
        var tensor = results[0].AsTensor<float>();
        if (tensor.Length != Dimension)
            throw new InvalidDataException($"The model returns {tensor.Length} values, expected {Dimension}");
        return tensor.ToArray();
    }

    public void Dispose()
    {
        _session?.Dispose();
        _joint?.Dispose();
    }
}
