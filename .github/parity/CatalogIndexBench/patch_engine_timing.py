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
# The compact batch path (engine ABI 56+), timed the same way when present.
old_batch = """            byte[] bytes = batch.ToBytes();
            fixed (byte* b = bytes)
            {
                long added = NativeMethods.se_docs_writer_add_batch(_handle, b, (UIntPtr)bytes.Length);
                if (added < 0) throw Interop.Fail(Interop.LastError());
                return added;
            }"""
new_batch = """            long t0 = System.Diagnostics.Stopwatch.GetTimestamp();
            byte[] bytes = batch.ToBytes();
            long t1 = System.Diagnostics.Stopwatch.GetTimestamp();
            long added;
            fixed (byte* b = bytes)
            {
                added = NativeMethods.se_docs_writer_add_batch(_handle, b, (UIntPtr)bytes.Length);
                if (added < 0) throw Interop.Fail(Interop.LastError());
            }
            BenchSerializeTicks += t1 - t0;
            BenchNativeTicks += System.Diagnostics.Stopwatch.GetTimestamp() - t1;
            BenchWireBytes += bytes.Length;
            BenchWireHash.AppendData(bytes);
            BenchDump?.Write(BitConverter.GetBytes(bytes.Length), 0, 4);
            BenchDump?.Write(bytes, 0, bytes.Length); BenchDump?.Flush();
            return added;"""
if src.count(old_batch) == 1:
    src = src.replace(old_batch, new_batch)
    print("batch path patched too")
anchor = "        internal DocumentsWriter(DocsWriterHandle handle) { _handle = handle; }"
src = src.replace(anchor, anchor + "\n        public static long BenchSerializeTicks, BenchNativeTicks, BenchWireBytes;"
                  + "\n        public static System.Security.Cryptography.IncrementalHash BenchWireHash ="
                  + " System.Security.Cryptography.IncrementalHash.CreateHash(System.Security.Cryptography.HashAlgorithmName.SHA256);")
# BENCH_DUMP_DIR set: the first build's schema spec and batches go there for the Linux replay.
src = src.replace(anchor, anchor + "\n        public static System.IO.FileStream? BenchDump ="
                  + " Environment.GetEnvironmentVariable(\"BENCH_DUMP_DIR\") is string bd"
                  + " ? System.IO.File.Create(System.IO.Path.Combine(bd, \"batches.bin\")) : null;")
old_create = "            byte[] spec = DocsWire.Request(schemaSpecJson);"
if src.count(old_create) != 1:
    sys.exit("patch_engine_timing: DocumentsIndex.Create not found as expected")
src = src.replace(old_create, old_create
                  + "\n            if (Environment.GetEnvironmentVariable(\"BENCH_DUMP_DIR\") is string bdir"
                  + " && !System.IO.File.Exists(System.IO.Path.Combine(bdir, \"spec.json\")))"
                  + " System.IO.File.WriteAllText(System.IO.Path.Combine(bdir, \"spec.json\"), schemaSpecJson);")
open(path, "w",encoding="utf-8", newline="").write(src)
print("engine DocumentsWriter.Add patched with bench timing")
