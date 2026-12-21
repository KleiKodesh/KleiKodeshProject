namespace KitveiHakodesh.Semantic.Query;

/// <summary>The query holds no text once normalized (a lone maqaf, tags only): there is nothing to search.</summary>
public sealed class EmptyQueryException : ArgumentException
{
    public EmptyQueryException() : base("the query holds no text") { }
}

/// <summary>
/// A semantic library's query model, opened from its folder by the settings file it holds (port of the engine's
/// semantic-query lib.rs): Otzaria's <c>model.json</c> (<see cref="OtzariaQueryModel"/>) or Pardes's
/// <c>pardes-model.json</c> (<see cref="PardesQueryModel"/>). The native onnxruntime.dll must sit beside the exe.
/// </summary>
public abstract class QueryModel : IDisposable
{
    private readonly object _lastLock = new();
    private string? _lastQuery;
    private float[]? _lastVector;

    /// <summary>Opens <paramref name="dir"/>; <paramref name="graph"/> names the ONNX file of Otzaria's model.json
    /// (Otzaria keeps several; Pardes's manifest names its own, so null there).</summary>
    public static QueryModel Open(string dir, string? graph = null)
    {
        if (File.Exists(Path.Combine(dir, PardesQueryModel.ManifestFileName))) return PardesQueryModel.Open(dir);
        if (File.Exists(Path.Combine(dir, OtzariaQueryModel.IdentityFileName)))
            return OtzariaQueryModel.Open(dir, graph ?? throw new ArgumentException("an Otzaria model folder needs the name of its ONNX graph"));
        throw new FileNotFoundException($"{dir}: no {OtzariaQueryModel.IdentityFileName} or {PardesQueryModel.ManifestFileName}");
    }

    /// <summary>The vector length.</summary>
    public abstract int Dimension { get; }

    /// <summary>The token ids the model gets (empty for a joint Pardes model: each part has its own).
    /// Throws <see cref="EmptyQueryException"/> for an Otzaria query with no text.</summary>
    public long[] QueryTokens(string query) => Tokens(ValidText(query));

    protected abstract long[] Tokens(string query);

    /// <summary>The query as the engine got it: UTF-8 encoded, so a lone surrogate became U+FFFD.</summary>
    internal static string ValidText(string s)
    {
        for (int i = 0; i < s.Length; i++)
        {
            char c = s[i];
            if (char.IsHighSurrogate(c) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1])) { i++; continue; }
            if (char.IsSurrogate(c)) return string.Create(s.Length, s, static (span, src) =>
            {
                for (int k = 0; k < src.Length; k++)
                {
                    char ch = src[k];
                    if (char.IsHighSurrogate(ch) && k + 1 < src.Length && char.IsLowSurrogate(src[k + 1])) { span[k] = ch; span[k + 1] = src[k + 1]; k++; }
                    else span[k] = char.IsSurrogate(ch) ? '\uFFFD' : ch;
                }
            });
        }
        return s;
    }

    /// <summary>The query's vector, <see cref="Dimension"/> long. The last query is cached (hosts embed the same
    /// query again for each page). Throws <see cref="EmptyQueryException"/> for an Otzaria query with no text.</summary>
    public float[] Embed(string query)
    {
        lock (_lastLock)
        {
            if (_lastVector != null && string.Equals(_lastQuery, query, StringComparison.Ordinal)) return (float[])_lastVector.Clone();
            float[] v = Compute(ValidText(query));
            _lastQuery = query;
            _lastVector = v;
            return (float[])v.Clone();
        }
    }

    protected abstract float[] Compute(string query);

    public abstract void Dispose();
}
