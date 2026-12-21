# CI-only: adds timing to the engine's Rust batch add and to the C# batch writer (the checkout,
# never committed). Rust totals print to stderr at the build's final commit (the one with a
# payload); C# StringId totals are read by the bench rig through reflection.
import sys

root = sys.argv[1]  # the engine checkout


def patch(rel, old, new, once=True):
    path = f"{root}/{rel}"
    src = open(path, encoding="utf-8").read()
    if src.count(old) != 1:
        sys.exit(f"patch_engine_deep_timing: anchor not found once in {rel}: {old[:60]!r}")
    open(path, "w", encoding="utf-8", newline="").write(src.replace(old, new))


# Rust: decode vs add_document (add_document blocks while the indexing threads are behind).
patch("engine/seforim-engine/src/documents/batch.rs",
      "        let doc_count = r.varint()? as usize;",
      "        let bench_t0 = std::time::Instant::now();\n        let doc_count = r.varint()? as usize;")
patch("engine/seforim-engine/src/documents/batch.rs",
      "        for doc in docs {\n            self.writer.add_document(doc)?;\n        }",
      "        let bench_t1 = std::time::Instant::now();\n"
      "        for doc in docs {\n            self.writer.add_document(doc)?;\n        }\n"
      "        BENCH_DECODE_NS.fetch_add((bench_t1 - bench_t0).as_nanos() as u64, std::sync::atomic::Ordering::Relaxed);\n"
      "        BENCH_ADD_NS.fetch_add(bench_t1.elapsed().as_nanos() as u64, std::sync::atomic::Ordering::Relaxed);")
patch("engine/seforim-engine/src/documents/batch.rs",
      "const MAGIC: &[u8; 4] = b\"SDB1\";",
      "const MAGIC: &[u8; 4] = b\"SDB1\";\n"
      "pub static BENCH_DECODE_NS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);\n"
      "pub static BENCH_ADD_NS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);")
patch("engine/seforim-engine/src/documents.rs",
      "        let mut prepared = self.writer.prepare_commit()?;",
      "        let bench_c0 = std::time::Instant::now();\n"
      "        let mut prepared = self.writer.prepare_commit()?;")
patch("engine/seforim-engine/src/documents.rs",
      "        prepared.commit()?;\n        self.index.reload()",
      "        prepared.commit()?;\n"
      "        if payload.is_some() {\n"
      "            use std::sync::atomic::Ordering::Relaxed;\n"
      "            eprintln!(\"RUSTTIME decode {:.1}s, add_document (incl. waiting on indexing threads) {:.1}s, final commit {:.1}s, threads {}\",\n"
      "                batch::BENCH_DECODE_NS.load(Relaxed) as f64 / 1e9, batch::BENCH_ADD_NS.load(Relaxed) as f64 / 1e9,\n"
      "                bench_c0.elapsed().as_secs_f64(), std::thread::available_parallelism().map(|n| n.get()).unwrap_or(0));\n"
      "        }\n"
      "        self.index.reload()")

# Rust: time inside add_value (building the tantivy document) apart from parsing.
patch("engine/seforim-engine/src/documents/batch.rs",
      "                self.add_value(&mut out, *field, spec, value)?;",
      "                let bench_v0 = std::time::Instant::now();\n"
      "                self.add_value(&mut out, *field, spec, value)?;\n"
      "                BENCH_VALUE_NS.fetch_add(bench_v0.elapsed().as_nanos() as u64, std::sync::atomic::Ordering::Relaxed);")
patch("engine/seforim-engine/src/documents/batch.rs",
      "pub static BENCH_ADD_NS:",
      "pub static BENCH_VALUE_NS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);\npub static BENCH_ADD_NS:")
patch("engine/seforim-engine/src/documents.rs",
      "eprintln!(\"RUSTTIME decode {:.1}s,",
      "eprintln!(\"RUSTTIME add_value {:.1}s of\", batch::BENCH_VALUE_NS.load(Relaxed) as f64 / 1e9);\n"
      "            eprintln!(\"RUSTTIME decode {:.1}s,")

# Optional: mimalloc as the native library's allocator (argv[2] == "mimalloc").
if len(sys.argv) > 2 and sys.argv[2] == "mimalloc":
    patch("engine/engine-ffi/Cargo.toml", "[dependencies]\n", "[dependencies]\nmimalloc = { version = \"0.1\", default-features = false }\n")
    patch("engine/engine-ffi/src/lib.rs", "pub const SE_ABI_VERSION", "#[global_allocator]\nstatic BENCH_GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;\n\npub const SE_ABI_VERSION")
    print("engine-ffi uses mimalloc")

# C#: time spent interning strings in the batch writer.
patch("engine/bindings/csharp/SeforimSearch.Engine/DocumentBatch.cs",
      "        private int StringId(string s)\n        {\n            if (_stringIds.TryGetValue(s, out int id)) return id;",
      "        public static long BenchStringIdTicks, BenchStringIdCalls;\n"
      "        private int StringId(string s)\n        {\n"
      "            long benchStart = System.Diagnostics.Stopwatch.GetTimestamp();\n"
      "            try { return StringIdCore(s); }\n"
      "            finally { BenchStringIdTicks += System.Diagnostics.Stopwatch.GetTimestamp() - benchStart; BenchStringIdCalls++; }\n"
      "        }\n\n"
      "        private int StringIdCore(string s)\n        {\n            if (_stringIds.TryGetValue(s, out int id)) return id;")
print("engine patched with deep timing (Rust batch add, C# string interning)")
