# CI-only: adds timing to the engine package's DocumentsWriter.Add (the checkout, never committed),
# so the bench can split "engine add" into C# serialization and the native call.
import sys

path = sys.argv[1]
src = open(path, encoding="utf-8").read()
old = """            var w = new WireWriter().BeginArray();
            foreach (var doc in documents) DocsWire.WriteValue(w, doc);
            return AddWire(w.End().ToBytes());"""
new = """            long t0 = System.Diagnostics.Stopwatch.GetTimestamp();
            var w = new WireWriter().BeginArray();
            foreach (var doc in documents) DocsWire.WriteValue(w, doc);
            byte[] bytes = w.End().ToBytes();
            long t1 = System.Diagnostics.Stopwatch.GetTimestamp();
            long added = AddWire(bytes);
            BenchSerializeTicks += t1 - t0;
            BenchNativeTicks += System.Diagnostics.Stopwatch.GetTimestamp() - t1;
            BenchWireBytes += bytes.Length;
            BenchWireHash.AppendData(bytes);
            return added;"""
if src.count(old) != 1:
    sys.exit("patch_engine_timing: DocumentsWriter.Add not found as expected")
src = src.replace(old, new)
anchor = "        internal DocumentsWriter(DocsWriterHandle handle) { _handle = handle; }"
src = src.replace(anchor, anchor + "\n        public static long BenchSerializeTicks, BenchNativeTicks, BenchWireBytes;"
                  + "\n        public static System.Security.Cryptography.IncrementalHash BenchWireHash ="
                  + " System.Security.Cryptography.IncrementalHash.CreateHash(System.Security.Cryptography.HashAlgorithmName.SHA256);")
open(path, "w", encoding="utf-8", newline="").write(src)
print("engine DocumentsWriter.Add patched with bench timing")
