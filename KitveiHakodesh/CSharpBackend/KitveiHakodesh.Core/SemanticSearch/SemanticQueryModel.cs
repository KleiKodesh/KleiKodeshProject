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

    /// <summary>Opens the model in <paramref name="modelDir"/>; <paramref name="graph"/>: the ONNX file of
    /// Otzaria's model.json (null for Pardes, whose manifest names its own).</summary>
    public static QueryModel Open(string modelDir, string? graph)
    {
        UseRuntime(AppFileLocator.FindFile(OnnxRuntimeFileName)
            ?? throw new FileNotFoundException("ONNX Runtime not found beside the app", OnnxRuntimeFileName));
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
        if (format is not (1 or 2))
            throw new InvalidDataException($"{ManifestFileName}: format {format}, this app reads 1 and 2");
        string cleaner = m.TryGetProperty("cleaner", out var c) && c.ValueKind == JsonValueKind.String ? c.GetString()! : "";
        if (!string.Equals(cleaner, CleanerId, StringComparison.Ordinal))
            throw new InvalidDataException($"{ManifestFileName}: cleaner {cleaner}, this app has {CleanerId}");
    }

    /// <summary>The Pardes manifest's attribution line ("" when it has none).</summary>
    public static string ReadAttribution(string modelDir)
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(modelDir, ManifestFileName)));
        return doc.RootElement.TryGetProperty("attribution", out var a) && a.ValueKind == JsonValueKind.String ? a.GetString()! : "";
    }
}
