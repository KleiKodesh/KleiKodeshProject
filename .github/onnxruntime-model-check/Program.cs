// Runs one model on one onnxruntime.dll (given by full path) and writes every output as raw floats, so a CI step can
// compare our static-runtime build against the stock NuGet build. Args: <onnxruntime.dll> <model> <out.bin>
using System.Diagnostics;
using System.Reflection;
using System.Runtime.InteropServices;
using Microsoft.ML.OnnxRuntime;
using Microsoft.ML.OnnxRuntime.Tensors;

string dll = Path.GetFullPath(args[0]), model = args[1], outFile = args[2];
NativeLibrary.SetDllImportResolver(typeof(InferenceSession).Assembly,
    (name, _, _) => name.StartsWith("onnxruntime", StringComparison.OrdinalIgnoreCase) ? NativeLibrary.Load(dll) : 0);

var sw = Stopwatch.StartNew();
using var session = new InferenceSession(model, new SessionOptions { GraphOptimizationLevel = GraphOptimizationLevel.ORT_ENABLE_ALL });
long loadMs = sw.ElapsedMilliseconds;
var rnd = new Random(1);
var inputs = new List<NamedOnnxValue>();
foreach (var (name, meta) in session.InputMetadata)
{
    if (meta.ElementType == typeof(int))
    {
        // Nakdimon: [rows, 80] character ids, 0 = padding.
        var ids = new int[2 * 80];
        for (int i = 0; i < 60; i++) ids[i] = rnd.Next(2, 30);
        inputs.Add(NamedOnnxValue.CreateFromTensor(name, new DenseTensor<int>(ids, [2, 80])));
    }
    else
    {
        // Query models: [1, 16] token ids, mask of ones, token types of zeros.
        var v = new long[16];
        for (int i = 0; i < v.Length; i++)
            v[i] = name.Contains("mask") ? 1 : name.Contains("type") ? 0 : i == 0 ? 0 : i == v.Length - 1 ? 2 : rnd.Next(5, 1000);
        inputs.Add(NamedOnnxValue.CreateFromTensor(name, new DenseTensor<long>(v, [1, 16])));
    }
}
sw.Restart();
using var results = session.Run(inputs);
long runMs = sw.ElapsedMilliseconds;
using var w = new BinaryWriter(File.Create(outFile));
foreach (var r in results)
{
    float[] data = r.AsTensor<float>().ToArray();
    Console.WriteLine($"  {r.Name}: {data.Length} values, all finite: {data.All(float.IsFinite)}");
    foreach (float f in data) w.Write(f);
}
string loaded = Process.GetCurrentProcess().Modules.Cast<ProcessModule>()
    .First(m => m.ModuleName.Equals("onnxruntime.dll", StringComparison.OrdinalIgnoreCase)).FileName;
Console.WriteLine($"  load {loadMs} ms, run {runMs} ms, loaded {loaded}");
if (!string.Equals(loaded, dll, StringComparison.OrdinalIgnoreCase)) { Console.WriteLine("::error::wrong onnxruntime.dll loaded"); return 1; }
return 0;
