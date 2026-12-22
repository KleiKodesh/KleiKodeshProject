using System.Runtime.InteropServices;
using Microsoft.ML.OnnxRuntime;
using Microsoft.ML.OnnxRuntime.Tensors;

namespace KitveiHakodesh.Semantic.Query;

/// <summary>
/// One ONNX query session (port of the engine's semantic-query onnx_runner.rs): graph optimizations up to layout (ORT_ENABLE_LAYOUT), intra-op
/// threads half the cores up to 4, one inter-op thread; every input of the graph fed by name
/// (<c>input_ids</c> = the ids, <c>attention_mask</c> = ones, any other input zeros).
/// </summary>
internal sealed class OnnxQuerySession : IDisposable
{
    private readonly InferenceSession _session;
    private readonly string[] _inputs;
    private readonly string _output;
    private readonly object _runLock = new();
    private bool _disposed;

    /// <param name="graph">The ONNX file.</param>
    /// <param name="output">The output to read (null = the first).</param>
    /// <param name="otzaria">Otzaria's sessions (onnx_backend.rs): on x86-64 <c>session.x64quantprecision</c> = 1, so
    /// an int8 graph's products are exact on CPUs without VNNI; Pardes's own models keep the runtime's default.</param>
    /// <param name="disableKleidiAi">Otzaria's text recipe 3: ARM's KleidiAI int8 kernels off.</param>
    public OnnxQuerySession(string graph, string? output, bool otzaria, bool disableKleidiAi)
    {
        if (!File.Exists(graph)) throw new FileNotFoundException($"model file missing: {graph}", graph);
        using var options = new SessionOptions
        {
            GraphOptimizationLevel = GraphOptimizationLevel.ORT_ENABLE_LAYOUT, // ort Level3, as the Rust runner
            IntraOpNumThreads = Math.Clamp(Environment.ProcessorCount / 2, 1, 4),
            InterOpNumThreads = 1,
        };
        if (otzaria && RuntimeInformation.ProcessArchitecture == Architecture.X64)
            options.AddSessionConfigEntry("session.x64quantprecision", "1");
        if (disableKleidiAi) options.AddSessionConfigEntry("mlas.disable_kleidiai", "1");
        _session = new InferenceSession(graph, options);
        try
        {
            _inputs = _session.InputMetadata.Keys.ToArray();
            _output = output ?? _session.OutputMetadata.Keys.FirstOrDefault()
                ?? throw new InvalidDataException("the model has no output");
            if (!_session.OutputMetadata.ContainsKey(_output)) throw new InvalidDataException($"no output {_output}");
        }
        catch
        {
            _session.Dispose();
            throw;
        }
    }

    /// <summary>Runs one query; the output's floats as the model returns them.</summary>
    public float[] Run(long[] ids)
    {
        int n = ids.Length;
        int[] shape = [1, n];
        var feeds = new List<NamedOnnxValue>(_inputs.Length);
        foreach (string name in _inputs)
        {
            var data = new long[n];
            if (name == "input_ids") ids.CopyTo(data, 0);
            else if (name == "attention_mask") Array.Fill(data, 1L);
            feeds.Add(NamedOnnxValue.CreateFromTensor(name, new DenseTensor<long>(data, shape)));
        }
        lock (_runLock)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            using var results = _session.Run(feeds, [_output]);
            return results[0].AsTensor<float>().ToArray();
        }
    }

    /// <summary>Waits for a running query, then frees the session; later runs throw ObjectDisposedException.</summary>
    public void Dispose()
    {
        lock (_runLock)
        {
            if (_disposed) return;
            _disposed = true;
            _session.Dispose();
        }
    }
}
