# KitveiHakodesh.Semantic

The app's semantic search in C#, on its own (no reference to any other app project; Core references it).
Ported from the search engine's Rust semantic crates (SeforimLibrarySearchEngine `semantic/` at app pin
a0979552, now on the engine's branch `old-semantic`), behaviour identical, proved by Rust-vs-C# parity legs in
`semantic-search-check.yml`. Since part 5 the app uses no engine semantic API; the query, Pardes k-NN, chunk-key and
resolver parity legs went with it (their last green run: 50894979920) and C#-only checks stand in their place
(below). The vector set legs still compare with the Rust, built from a fixed engine commit (`SemanticSearchCheck/oxv-ref`).

- `Query/`: query models (Otzaria's `model.json`, Pardes's `pardes-model.json`), tokenizers, cleaners, ONNX.
  Ported; was equal to the Rust (identical token ids; vectors equal in run 50837618857, gate 1e-5). Checked now
  by the `check` job (Pardes: token ids, vectors and hits of the Linux reference), `daas-embed` (Daas against
  Otzaria's own query_encoder.py) and the otzaria job's searches (Meivin). The app's query models run on it
  (Core `SemanticQueryModel`).
- `Pardes/`: Pardes's packs (Lucene HNSW vector index), k-NN: `VectorKnnIndex` (same API as the engine's), ported;
  was equal to the Rust (`pardes-knn-parity`, run 50894979920); checked now by the `check` job (k-NN hits against
  the Linux reference's). The app's Pardes search and pack checks run on it (Core `SemanticSearcher`,
  `SemanticPackLocation`, `SemanticPackInstaller`).
- `Otzaria/`: Otzaria's vector sets of the earlier format, as Otzaria 7.6.1 leaves them, read and searched where they lie
  (sets of the new format are downloaded, updated and searched by the engine: Core `SemanticVectorsInstall`,
  `SemanticEngineSource`; nothing here writes a set). Reader + set + exact scan (`Oxv`, `VectorSet`, `VectorScan`,
  `Kernel`): parity leg `oxv-parity`, identical dumps on synthetic sets of three codecs and on the small Meivin and Daas
  sets of `KitveiHakodeshService.Tests/TestData/semantic-pack/otzaria-old-set`. Resolver + search (`OtzariaLineSearcher`, on
  `ChunkKeys/`): was equal to the Rust on Otzaria's real sets (run 50894979920: meivin, daas, merged), now searched over
  the same small sets by `--semantic-pack-selftest` (every line finds itself). The app's search of such a set runs on it
  (Core `SemanticSearcher`).
- `ChunkKeys/`: Otzaria's chunk keys per line (port of the engine's chunker) in their own store file beside the app
  (path from the caller), built from seforim.db book by book; job `chunk-keys` (generated books against the Rust-checked digest, the store
  over the real library). The app keys its
  Otzaria library with it (Core `OtzariaChunkKeys`).

Rules: read only what a search needs from disk (memory-mapped / seek), never a whole vector set in memory; no
disk caches; no paths of its own (callers pass them; Core resolves files beside the app).
