# ChunkKeys

Otzaria's chunk keys per book line: which line each Otzaria vector was embedded from. Owned by the semantic
search, kept in its own file in the semantic data folder; never part of the full-text index.

- `OtzariaChunker`: port of the engine's Rust (app pin bf71683) for every column `SeforimIndexWriter.BookChunkKeys`
  writes into the full-text index (otzaria-semantic `chunk_columns.rs` `set_book_chunk_keys`): per Otzaria line
  `chunk_key`, `line_hash`, `line_check`, `window_keys` (seforim-vectors `chunker.rs` `book_line_columns`) and per
  book `text_hash` (otzaria-compat `fingerprint.rs` `book_content_fingerprint`). The book's lines as Otzaria
  indexes them (footnotes put back, `data:` URIs removed, rows split on newlines, heading sections,
  `normalize_text_for_indexing`), then the production recipe (window 0 = `chunk_key`, the windows of a long line
  = `window_keys`). `RustUnicode`: Rust's `is_alphanumeric` / `to_lowercase` tables for `line_hash`. Same output:
  equal to the engine's own code on 100,000 generated books and every book of the real seforim.db (the former
  `chunk-key-parity` leg, run 50894979920). Now the `chunk-keys` job of `semantic-search-check.yml` checks the same
  generated books against that run's columns digest, and the store over the real library against the chunker.
- `ChunkKeyStore`: one file per build, `<path>.<n>` (base path from the caller). `Build` reads the library one book
  at a time through `IChunkKeyLibrary` (the caller reads seforim.db), keys a bounded batch in parallel, writes
  `<path>.tmp`, then renames it to the next `<n>`: no file an open store reads is ever replaced, a cancelled or failed
  build keeps the old ones; older builds are deleted once no store holds them. Progress and cancellation. `Open`
  takes the newest build of the library identity asked for, or null (missing, another library / recipe, damaged:
  build again, after vectors are installed or updated, or on first use). Reads are lazy: the book directory on
  open, then `ReadBook` / `ReadRows` seek to only the rows asked for, every column (null for damaged bytes).

Status: chunker and store done, checked in CI. The app's Otzaria search uses it (Core `OtzariaChunkKeys`: one store
per library under `semantic\otzaria-chunk-keys\` beside the app, built in the background on first use and when the
library file changes; `SeforimDbChunkKeyLibrary` reads seforim.db). The full-text build writes no chunk keys.
