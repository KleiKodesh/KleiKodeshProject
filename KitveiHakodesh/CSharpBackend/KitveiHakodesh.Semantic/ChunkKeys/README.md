# ChunkKeys/ (planned, not ported yet)

Otzaria's chunk keys (the vectors' map to lines), owned by the semantic project: the C# chunker (port of the
engine's `seforim-vectors` chunker and `otzaria-semantic` chunk_columns.rs: per line chunk_key, line_hash,
line_check, window_keys, and the book's text_hash fingerprint, as the full-text index columns hold them today) and a chunk-key file in a subfolder beside the app (path from the caller: Core
resolves it through AppFileLocator, keyed by library and vector set; never in Otzaria's own folder in tandem mode), built from seforim.db when vectors are installed or updated, or on first use if missing (windowed,
with progress). Never inside the full-text index.
It is an index (like the full-text index), not a cache; building it reads all of seforim.db once (said up front,
as the lazy-loading rule asks). Design decided by the coordinator, 2026-12-21.
Rebuilt when the library changes (a new seforim.db with the same vectors: today's VectorsLibraryChanged), so it
never points to old line ids.
