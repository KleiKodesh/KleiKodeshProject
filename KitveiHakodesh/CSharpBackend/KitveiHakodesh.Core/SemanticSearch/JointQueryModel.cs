using System.Runtime.InteropServices;
using System.Text.Json;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// The query model of one index made from several models (<c>pardes-model.json</c> format 2: Pardes's packs 6 and 7),
/// a port of Pardes's JointEmbeddingProvider.kt. Each part embeds the query with its own prefix and tokenizer; the
/// vectors, each normalised and times the square root of its weight, go side by side, are projected by the
/// manifest's matrix and normalised again. A part for Hebrew alone is left out of a query without a Hebrew letter.
/// </summary>
internal sealed class JointQueryModel : IDisposable
{
    private readonly SemanticQueryEmbedder[] _parts;
    private readonly float[] _scales;
    private readonly bool[] _hebrewOnly;
    private readonly float[] _projection; // row-major, one row per output dimension
    private readonly int _rows;
    private readonly int _columns;

    private JointQueryModel(SemanticQueryEmbedder[] parts, float[] scales, bool[] hebrewOnly, float[] projection, int rows, int columns)
    {
        _parts = parts;
        _scales = scales;
        _hebrewOnly = hebrewOnly;
        _projection = projection;
        _rows = rows;
        _columns = columns;
    }

    /// <summary>Opens every part's model; throws when the manifest, a part or the projection does not add up.</summary>
    public static JointQueryModel Open(string dir, JsonElement m, int dimension)
    {
        string[] names = m.GetProperty("parts").EnumerateArray().Select(e => e.GetString()!).ToArray();
        float[] scales = m.GetProperty("weights").EnumerateArray().Select(e => (float)Math.Sqrt(e.GetDouble())).ToArray();
        bool[] hebrewOnly = m.TryGetProperty("hebrewOnly", out var h) && h.ValueKind == JsonValueKind.Array
            ? h.EnumerateArray().Select(e => e.GetBoolean()).ToArray()
            : new bool[names.Length];
        if (names.Length < 2 || scales.Length != names.Length || hebrewOnly.Length != names.Length)
            throw new InvalidDataException($"{dir}: {names.Length} parts, {scales.Length} weights, {hebrewOnly.Length} hebrewOnly");
        var shape = m.GetProperty("projectionShape");
        int rows = shape[0].GetInt32(), columns = shape[1].GetInt32();
        byte[] bytes = File.ReadAllBytes(Path.Combine(dir, m.GetProperty("projection").GetString()!));
        if (rows != dimension || bytes.Length != (long)rows * columns * sizeof(float))
            throw new InvalidDataException($"{dir}: a projection of {rows} x {columns} in {bytes.Length} bytes, for {dimension} dimensions");

        var parts = new List<SemanticQueryEmbedder>(names.Length);
        try
        {
            foreach (string name in names) parts.Add(SemanticQueryEmbedder.Open(Path.Combine(dir, name), isPart: true));
            if (parts.Sum(p => p.Dimension) != columns)
                throw new InvalidDataException($"{dir}: a projection of {columns} columns for parts of {parts.Sum(p => p.Dimension)} dimensions");
            return new JointQueryModel(parts.ToArray(), scales, hebrewOnly,
                MemoryMarshal.Cast<byte, float>(bytes).ToArray(), rows, columns);
        }
        catch
        {
            foreach (var p in parts) p.Dispose();
            throw;
        }
    }

    public float[] Embed(string query)
    {
        bool hebrew = query.Any(c => c is >= '\u05D0' and <= '\u05EA');
        var joined = new float[_columns];
        int offset = 0;
        for (int i = 0; i < _parts.Length; i++)
        {
            if (hebrew || !_hebrewOnly[i])
            {
                float[] vector = _parts[i].Embed(query);
                float scale = _scales[i] / Norm(vector);
                for (int k = 0; k < vector.Length; k++) joined[offset + k] = vector[k] * scale;
            }
            offset += _parts[i].Dimension;
        }
        var output = new float[_rows];
        for (int r = 0; r < _rows; r++)
        {
            float sum = 0;
            int row = r * _columns;
            for (int c = 0; c < _columns; c++) sum += _projection[row + c] * joined[c];
            output[r] = sum;
        }
        float n = Norm(output);
        for (int r = 0; r < _rows; r++) output[r] /= n;
        return output;
    }

    private static float Norm(float[] vector)
    {
        float sum = 0;
        foreach (float v in vector) sum += v * v;
        return Math.Max(MathF.Sqrt(sum), 1e-12f);
    }

    public void Dispose()
    {
        foreach (var p in _parts) p.Dispose();
    }
}
