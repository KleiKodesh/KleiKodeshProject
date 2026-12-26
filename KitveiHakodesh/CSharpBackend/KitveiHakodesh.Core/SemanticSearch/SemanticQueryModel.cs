using System.Text.Json;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Semantic.Query;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// The query model of a semantic library (KitveiHakodesh.Semantic's <see cref="QueryModel"/>: Otzaria's model.json
/// recipes and Pardes's pardes-model.json), on the app's own ONNX Runtime beside the exe.
/// </summary>
public static class SemanticQueryModel
{
    /// <summary>Pardes's model manifest in a pack's model folder.</summary>
    public const string ManifestFileName = "pardes-model.json";

    private const string OnnxRuntimeFileName = "onnxruntime.dll";
    private const string CleanerId = "pardes-clean-1";

    /// <summary>The newest pardes-model.json format this app reads (2: several models joined).</summary>
    public const int NewestFormat = 2;

    /// <summary>Opens the model in <paramref name="modelDir"/>; <paramref name="graph"/>: the ONNX file of
    /// Otzaria's model.json (null for Pardes, whose manifest names its own).</summary>
    public static QueryModel Open(string modelDir, string? graph)
    {
        UseRuntime(AppFileLocator.FindFile(OnnxRuntimeFileName)
            ?? throw new DllNotFoundException("ONNX Runtime not found beside the app: " + OnnxRuntimeFileName));
        return QueryModel.Open(modelDir, graph);
    }

    private static readonly object RuntimeLock = new();
    private static string? _runtimePath;

    /// <summary>The managed ONNX Runtime wrapper loads exactly the runtime found beside the app (as the engine's
    /// InitRuntime did), never another onnxruntime.dll on the default search path (System32's Windows ML copy).
    /// Set once per process; the first path found wins (the runtime cannot be swapped once loaded).</summary>
    private static void UseRuntime(string path)
    {
        lock (RuntimeLock)
        {
            if (_runtimePath != null) return;
            _runtimePath = path;
            try
            {
                System.Runtime.InteropServices.NativeLibrary.SetDllImportResolver(typeof(Microsoft.ML.OnnxRuntime.InferenceSession).Assembly,
                    (name, _, _) => name.StartsWith("onnxruntime", StringComparison.OrdinalIgnoreCase)
                                    && !name.Contains("providers", StringComparison.OrdinalIgnoreCase)
                        ? System.Runtime.InteropServices.NativeLibrary.Load(_runtimePath!) : IntPtr.Zero);
            }
            catch (InvalidOperationException) { } // another part of the app set the wrapper's resolver first: its choice stands
        }
    }

    /// <summary>Throws when the query model cannot read this Pardes manifest (format, cleaner).</summary>
    internal static void CheckReadable(JsonElement m)
    {
        int format = m.TryGetProperty("format", out var f) && f.ValueKind == JsonValueKind.Number ? f.GetInt32() : -1;
        if (format is < 1 or > NewestFormat)
            throw new NotSupportedException($"{ManifestFileName}: format {format}, this app reads 1 to {NewestFormat}");
        string cleaner = m.TryGetProperty("cleaner", out var c) && c.ValueKind == JsonValueKind.String ? c.GetString()! : "";
        if (!string.Equals(cleaner, CleanerId, StringComparison.Ordinal))
            throw new NotSupportedException($"{ManifestFileName}: cleaner {cleaner}, this app has {CleanerId}");
    }

    /// <summary>Reads the model's files and compares each with the sha256 its pardes-model.json gives (Pardes's describedFiles:
    /// the ONNX file, the tokenizer and the passage table; of a joint model its projection, and the same of every part). A
    /// file the manifest gives no sha256 for only has to be there. Throws <see cref="InvalidDataException"/>.</summary>
    internal static void VerifyFiles(string modelDir, CancellationToken ct)
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(modelDir, ManifestFileName)));
        var m = doc.RootElement;
        void CheckFile(JsonElement of, string name, string sum)
        {
            if (!of.TryGetProperty(name, out var file) || file.ValueKind != JsonValueKind.String) return;
            string path = Path.Combine(modelDir, file.GetString()!);
            if (!File.Exists(path)) throw new InvalidDataException("Missing in the pack: " + file.GetString());
            if (!of.TryGetProperty(sum, out var sha) || sha.ValueKind != JsonValueKind.String || sha.GetString() is not { Length: > 0 } expected) return;
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 20, FileOptions.SequentialScan);
            using var hash = System.Security.Cryptography.IncrementalHash.CreateHash(System.Security.Cryptography.HashAlgorithmName.SHA256);
            byte[] buffer = new byte[1 << 20];
            for (int n; (n = stream.Read(buffer, 0, buffer.Length)) > 0; ct.ThrowIfCancellationRequested()) hash.AppendData(buffer, 0, n);
            string actual = Convert.ToHexString(hash.GetHashAndReset());
            if (!string.Equals(actual, expected, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException($"Damaged in the pack: {file.GetString()} (sha256 {actual}, the pack says {expected})");
        }
        CheckFile(m, "onnx", "onnxSha256");
        CheckFile(m, "tokenizer", "tokenizerSha256");
        CheckFile(m, "projection", "projectionSha256");
        if (m.TryGetProperty("passageTable", out var table) && table.ValueKind == JsonValueKind.Object) CheckFile(table, "file", "sha256");
        if (m.TryGetProperty("parts", out var parts) && parts.ValueKind == JsonValueKind.Array)
            foreach (var part in parts.EnumerateArray())
                if (part.ValueKind == JsonValueKind.String) VerifyFiles(Path.Combine(modelDir, part.GetString()!), ct);
    }

    /// <summary>The Pardes manifest's attribution line ("" when it has none).</summary>
    public static string ReadAttribution(string modelDir)
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(modelDir, ManifestFileName)));
        return doc.RootElement.TryGetProperty("attribution", out var a) && a.ValueKind == JsonValueKind.String ? a.GetString()! : "";
    }
}
