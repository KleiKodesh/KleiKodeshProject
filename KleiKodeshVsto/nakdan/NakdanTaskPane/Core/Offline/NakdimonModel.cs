using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using Microsoft.ML.OnnxRuntime;
using Microsoft.ML.OnnxRuntime.Tensors;

namespace NakdanTaskPane.Core.Offline
{
    /// <summary>
    /// The Nakdimon model (MIT, Elazar Gershuni) run by a minimal ONNX Runtime 1.28 build that
    /// knows only this model's operators (KleiKodesh/onnxruntime, release nakdimon-minimal-1.28.0).
    /// Files beside the add-in: Nakdimon\Nakdimon.int8.ort, Nakdimon\win-x64|win-x86\onnxruntime.dll.
    /// Loaded on first use and kept for the life of Word.
    /// </summary>
    internal sealed class NakdimonModel
    {
        /// <summary>Row length the model reads; Nakdimon's own tests use 80 (79 characters + padding).</summary>
        public const int RowLength = 80;

        private static readonly object LoadLock = new object();
        private static NakdimonModel _instance;

        private readonly InferenceSession _session;
        private readonly string _inputName;

        private NakdimonModel(InferenceSession session)
        {
            _session = session;
            _inputName = session.InputMetadata.Keys.First();
        }

        public static string Folder =>
            Path.Combine(Path.GetDirectoryName(new Uri(typeof(NakdimonModel).Assembly.CodeBase).LocalPath), "Nakdimon");

        /// <summary>True when the model and the runtime for this process's bitness are installed.</summary>
        public static bool IsInstalled =>
            File.Exists(Path.Combine(Folder, "Nakdimon.int8.ort")) && File.Exists(NativeDllPath);

        private static string NativeDllPath =>
            Path.Combine(Folder, Environment.Is64BitProcess ? "win-x64" : "win-x86", "onnxruntime.dll");

        public static NakdimonModel Get()
        {
            lock (LoadLock)
            {
                if (_instance != null)
                    return _instance;

                // The managed wrapper imports "onnxruntime"; loading our copy first by full path makes
                // Windows reuse it, so the right bitness is used and nothing is searched for elsewhere.
                if (LoadLibrary(NativeDllPath) == IntPtr.Zero)
                    throw new DllNotFoundException(NativeDllPath + " (error " + Marshal.GetLastWin32Error() + ")");

                var options = new SessionOptions { IntraOpNumThreads = 2, InterOpNumThreads = 1 };
                _instance = new NakdimonModel(new InferenceSession(Path.Combine(Folder, "Nakdimon.int8.ort"), options));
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
            using (IDisposableReadOnlyCollection<DisposableNamedOnnxValue> results = _session.Run(inputs))
            {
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
        }

        internal sealed class Scores
        {
            public float[] Niqqud;   // [rows * RowLength * 16]
            public float[] Dagesh;   // [rows * RowLength * 3]
            public float[] Sin;      // [rows * RowLength * 4]
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr LoadLibrary(string path);
    }
}
