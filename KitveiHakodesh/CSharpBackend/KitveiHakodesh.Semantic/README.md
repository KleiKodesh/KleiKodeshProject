# KitveiHakodesh.Semantic

The app's semantic search in C#, on its own (no reference to any other app project; Core references it).
Ported from the search engine's Rust semantic crates (SeforimLibrarySearchEngine `semantic/` at app pin
a0979552), behaviour identical, proved by Rust-vs-C# parity legs in `semantic-search-check.yml`.

- `Query/`: query models (Otzaria's `model.json`, Pardes's `pardes-model.json`), tokenizers, cleaners, ONNX.
  Ported; parity leg `query-parity` (identical token ids; vectors equal in run 50837618857, gate 1e-5). The app's query models run on it
  (Core `SemanticQueryModel`).
- `Pardes/`: Pardes's packs (Lucene HNSW vector index), k-NN: `VectorKnnIndex` (same API as the engine's), ported;
  parity leg `pardes-knn-parity`. The app's Pardes search and pack checks run on it (Core `SemanticSearcher`,
  `SemanticPackLocation`, `SemanticPackInstaller`).
- `Otzaria/`: Otzaria's vector sets as Otzaria 7.6.1 leaves them. Reader + set + exact scan ported (`Oxv`, `VectorSet`,
  `VectorScan`, `Kernel`); parity leg `oxv-parity` (synthetic sets, three codecs) and the otzaria job's "Vector set
  parity" step (real Meivin / Daas sets): identical dumps. Resolver + search (`OtzariaLineSearcher`, on `ChunkKeys/`) ported for Meivin and Daas; parity in the otzaria job (Check step: meivin, daas, merged); the app's Otzaria search runs on it (Core `SemanticSearcher`). Install, compaction, verify / retire / dir info ported (`VectorInstall`, `VectorCompact`, `VectorVerify`, `Writer`,
  `SetFiles`); parity leg `oxv-install-parity` (synthetic base + deltas per codec, Otzaria's real v43 -> v44 chain, the set
  lock across processes, a pointer replaced while read, a full disk).
- `ChunkKeys/`: Otzaria's chunk keys per line (port of the engine's chunker) in their own store file beside the app
  (path from the caller), built from seforim.db book by book; parity leg `chunk-key-parity`. The app keys its
  Otzaria library with it (Core `OtzariaChunkKeys`).

Rules: read only what a search needs from disk (memory-mapped / seek), never a whole vector set in memory; no
disk caches; no paths of its own (callers pass them; Core resolves files beside the app).
