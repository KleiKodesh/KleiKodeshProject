using System.Runtime.InteropServices;
using System.Text.Json;

namespace KitveiHakodesh.Semantic.Query;

/// <summary>
/// Pardes's query model (port of the engine's semantic-query pardes_query.rs): <c>pardes-model.json</c> format 1
/// (one model: <c>pardes-clean-1</c>, the query prefix, the named output, as the graph returns it) or format 2
/// (several models joined, Pardes's JointEmbeddingProvider.kt: each part's vector normalized and times the square
/// root of its weight, side by side, projected, normalized again; a Hebrew-only part left out of a query without
/// a Hebrew letter).
/// </summary>
public sealed class PardesQueryModel : QueryModel
{
    public const string ManifestFileName = "pardes-model.json";
    public const string CleanerId = "pardes-clean-1";
    private const int FormatSingle = 1, FormatJoint = 2;

    // Format 1
    private readonly OnnxQuerySession? _session;
    private readonly WordPieceTokenizer? _tokenizer;
    private readonly string _prefix = "";
    private readonly int _maxTokens;
    // Format 2
    private readonly PardesQueryModel[]? _parts;
    private readonly float[]? _scales;
    private readonly bool[]? _hebrewOnly;
    private readonly float[]? _projection; // row-major, one row per output dimension
    private readonly int _rows, _columns;

    private readonly int _dimension;
    public string Id { get; }
    public override int Dimension => _dimension;

    /// <summary>The manifest's format when this code reads it; throws naming what it does not read.</summary>
    public static int CheckReadable(JsonElement m)
    {
        int format = m.TryGetProperty("format", out var f) && f.ValueKind == JsonValueKind.Number && f.TryGetInt32(out int x) ? x : -1;
        if (format is not (FormatSingle or FormatJoint))
            throw new InvalidDataException($"{ManifestFileName}: format {format}, this app reads {FormatSingle} and {FormatJoint}");
        string cleaner = Str(m, "cleaner", "");
        if (!string.Equals(cleaner, CleanerId, StringComparison.Ordinal))
            throw new InvalidDataException($"{ManifestFileName}: cleaner {cleaner}, this app has {CleanerId}");
        return format;
    }

    /// <summary>The manifest's attribution line ("" when it has none).</summary>
    public static string ReadAttribution(string dir)
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(dir, ManifestFileName)));
        return Str(doc.RootElement, "attribution", "");
    }

    public static PardesQueryModel Open(string dir) => Open(dir, isPart: false);

    private static PardesQueryModel Open(string dir, bool isPart)
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(dir, ManifestFileName)));
        return new PardesQueryModel(dir, doc.RootElement, isPart);
    }

    private static string Str(JsonElement m, string k, string fallback) =>
        m.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? fallback : fallback;

    private PardesQueryModel(string dir, JsonElement m, bool isPart)
    {
        int format = CheckReadable(m);
        Id = Str(m, "id", "");
        _dimension = m.TryGetProperty("dimension", out var d) && d.ValueKind == JsonValueKind.Number && d.TryGetInt32(out int dim) && dim >= 0
            ? dim : throw new InvalidDataException($"{ManifestFileName}: no dimension");
        if (format == FormatJoint)
        {
            if (isPart) throw new InvalidDataException($"{dir}: a part of a joint model is joint itself");
            JsonElement[] Arr(string k) => m.TryGetProperty(k, out var a) && a.ValueKind == JsonValueKind.Array ? a.EnumerateArray().ToArray() : [];
            string[] names = Arr("parts").Where(e => e.ValueKind == JsonValueKind.String).Select(e => e.GetString()!).ToArray();
            float[] scales = Arr("weights").Where(e => e.ValueKind == JsonValueKind.Number).Select(e => (float)Math.Sqrt(e.GetDouble())).ToArray();
            bool[] hebrewOnly = m.TryGetProperty("hebrewOnly", out var h) && h.ValueKind == JsonValueKind.Array
                ? h.EnumerateArray().Select(e => e.ValueKind == JsonValueKind.True).ToArray()
                : new bool[names.Length];
            if (names.Length < 2 || scales.Length != names.Length || hebrewOnly.Length != names.Length)
                throw new InvalidDataException($"{dir}: {names.Length} parts, {scales.Length} weights, {hebrewOnly.Length} hebrewOnly");
            var shape = Arr("projectionShape");
            int Dim(int i) => i < shape.Length && shape[i].ValueKind == JsonValueKind.Number && shape[i].TryGetInt32(out int v) && v >= 0
                ? v : throw new InvalidDataException("projectionShape");
            int rows = Dim(0), columns = Dim(1);
            string file = m.TryGetProperty("projection", out var p) && p.ValueKind == JsonValueKind.String ? p.GetString()!
                : throw new InvalidDataException($"{ManifestFileName}: no projection");
            byte[] bytes = File.ReadAllBytes(Path.Combine(dir, file));
            if (rows != _dimension || bytes.Length != (long)rows * columns * 4)
                throw new InvalidDataException($"{dir}: a projection of {rows} x {columns} in {bytes.Length} bytes, for {_dimension} dimensions");
            var parts = new List<PardesQueryModel>(names.Length);
            try
            {
                foreach (string n in names) parts.Add(Open(Path.Combine(dir, n), isPart: true));
                int sum = parts.Sum(x => x._dimension);
                if (sum != columns) throw new InvalidDataException($"{dir}: a projection of {columns} columns for parts of {sum} dimensions");
            }
            catch
            {
                foreach (var x in parts) x.Dispose();
                throw;
            }
            _parts = parts.ToArray();
            _scales = scales;
            _hebrewOnly = hebrewOnly;
            _projection = MemoryMarshal.Cast<byte, float>(bytes).ToArray();
            _rows = rows;
            _columns = columns;
            return;
        }
        _maxTokens = m.TryGetProperty("queryMaxTokens", out var q) && q.ValueKind == JsonValueKind.Number && q.TryGetInt32(out int qm) && qm >= 0 ? qm : 128;
        string File_(string k) => m.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? Path.Combine(dir, v.GetString()!)
            : throw new InvalidDataException($"{ManifestFileName}: no {k}");
        _tokenizer = WordPieceTokenizer.FromFile(File_("tokenizer"));
        _session = new OnnxQuerySession(File_("onnx"), Str(m, "output", "sentence_embedding"), otzaria: false, disableKleidiAi: false);
        _prefix = Str(m, "queryPrefix", "");
    }

    protected override long[] Tokens(string query) =>
        _tokenizer == null ? [] : _tokenizer.Encode(_prefix + PardesCleaner.Clean(query), _maxTokens);

    protected override float[] Compute(string query)
    {
        float[] v = _parts != null ? Joint(query) : _session!.Run(Tokens(query));
        if (v.Length != _dimension) throw new InvalidDataException($"the model returns {v.Length} values, expected {_dimension}");
        return v;
    }

    private float[] Joint(string query)
    {
        bool hebrew = query.Any(c => c is >= '\u05D0' and <= '\u05EA');
        var joined = new float[_columns];
        int offset = 0;
        for (int i = 0; i < _parts!.Length; i++)
        {
            if (hebrew || !_hebrewOnly![i])
            {
                float[] v = _parts[i].Embed(query);
                float scale = _scales![i] / Norm(v);
                for (int k = 0; k < v.Length; k++) joined[offset + k] = v[k] * scale;
            }
            offset += _parts[i]._dimension;
        }
        var output = new float[_rows];
        for (int r = 0; r < _rows; r++)
        {
            float sum = 0;
            int row = r * _columns;
            for (int c = 0; c < _columns; c++) sum += _projection![row + c] * joined[c];
            output[r] = sum;
        }
        float n = Norm(output);
        for (int r = 0; r < _rows; r++) output[r] /= n;
        return output;
    }

    private static float Norm(float[] v)
    {
        float sum = 0;
        foreach (float x in v) sum += x * x;
        return Math.Max(MathF.Sqrt(sum), 1e-12f);
    }

    public override void Dispose()
    {
        _session?.Dispose();
        if (_parts != null) foreach (var p in _parts) p.Dispose();
    }
}
