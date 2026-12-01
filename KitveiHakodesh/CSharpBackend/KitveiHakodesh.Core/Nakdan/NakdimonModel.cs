using Microsoft.ML.OnnxRuntime;
using Microsoft.ML.OnnxRuntime.Tensors;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.Nakdan
{
    /// <summary>
    /// The Nakdimon model (MIT, Elazar Gershuni), run by a minimal ONNX Runtime 1.28 build that knows
    /// only this model's operators (KleiKodesh/onnxruntime, release nakdimon-minimal-1.28.0).
    /// Files beside the service: Nakdan\Nakdimon.int8.ort and onnxruntime.dll (see Nakdan\README.md).
    /// It runs in the service, never in Word: Office loads its own onnxruntime.dll into Word, and
    /// the wrapper would bind to that copy by name.
    /// Loaded on first use; the service itself stops when no one uses it.
    /// </summary>
    internal sealed class NakdimonModel
    {
        /// <summary>Row length the model reads; Nakdimon's own tests use 80 (79 characters + padding).</summary>
        public const int RowLength = 80;

        private static readonly object LoadLock = new();
        private static NakdimonModel? _instance;

        private readonly InferenceSession _session;
        private readonly string _inputName;

        private NakdimonModel(InferenceSession session)
        {
            _session = session;
            _inputName = session.InputMetadata.Keys.First();
        }

        private static string? ModelPath => AppFileLocator.FindFile(Path.Combine("Nakdan", "Nakdimon.int8.ort"));

        /// <summary>True when the model file is installed beside the service.</summary>
        public static bool IsInstalled => ModelPath != null;

        public static NakdimonModel Get()
        {
            lock (LoadLock)
            {
                if (_instance != null)
                    return _instance;
                string path = ModelPath ?? throw new FileNotFoundException("Nakdan\\Nakdimon.int8.ort is not installed beside the service");
                var options = new SessionOptions { IntraOpNumThreads = 2, InterOpNumThreads = 1 };
                _instance = new NakdimonModel(new InferenceSession(path, options));
                return _instance;
            }
        }

        /// <summary>
        /// Runs the model on rows of model ids ([rows, RowLength], 0 = padding).
        /// Returns raw scores per position: vowel (16), dagesh (3), sin (4).
        /// </summary>
        public Scores Run(int[] ids, int rows)
        {
            var input = new DenseTensor<int>(ids, new[] { rows, RowLength });
            var inputs = new List<NamedOnnxValue> { NamedOnnxValue.CreateFromTensor(_inputName, input) };
            using IDisposableReadOnlyCollection<DisposableNamedOnnxValue> results = _session.Run(inputs);
            var scores = new Scores();
            foreach (DisposableNamedOnnxValue r in results)
            {
                float[] data = r.AsTensor<float>().ToArray();
                switch (r.Name)
                {
                    case "N": scores.Niqqud = data; break;
                    case "D": scores.Dagesh = data; break;
                    case "S": scores.Sin = data; break;
                }
            }
            return scores;
        }

        internal sealed class Scores
        {
            public float[] Niqqud = Array.Empty<float>();   // [rows * RowLength * 16]
            public float[] Dagesh = Array.Empty<float>();   // [rows * RowLength * 3]
            public float[] Sin = Array.Empty<float>();      // [rows * RowLength * 4]
        }
    }
}
