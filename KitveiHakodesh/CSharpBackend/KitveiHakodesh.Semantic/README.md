# KitveiHakodesh.Semantic

The app's semantic search in C#, on its own (no reference to any other app project; Core references it).
Ported from the search engine's Rust semantic crates (SeforimLibrarySearchEngine `semantic/` at app pin
a0979552), behaviour identical, proved by Rust-vs-C# parity legs in `semantic-search-check.yml`.

- `Query/`: query models (Otzaria's `model.json`, Pardes's `pardes-model.json`), tokenizers, cleaners, ONNX.
- `Pardes/`: Pardes's packs (Lucene HNSW vector index), k-NN: `VectorKnnIndex` (same API as the engine's), ported;
  parity leg `pardes-knn-parity`. App call sites not switched yet.
- `Otzaria/`: Otzaria's vector sets as Otzaria 7.6.1 leaves them: search, hybrid, nearest, resolver, install.

Rules: read only what a search needs from disk (memory-mapped / seek), never a whole vector set in memory; no
disk caches; no paths of its own (callers pass them; Core resolves files beside the app).
