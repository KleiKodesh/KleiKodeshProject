# ChunkKeys

Otzaria's chunk keys per book line: which line each Otzaria vector was embedded from. Owned by the semantic
search, kept in its own file in the semantic data folder; never part of the full-text index.

- `OtzariaChunker`: port of the engine's Rust chunker (`semantic/seforim-vectors/src/chunker.rs`,
  `book_column_values` = what `SeforimIndexWriter.BookChunkKeys` writes into the index's `chunk_key` column, app
  pin a0979552): the book's lines as Otzaria indexes them (footnotes put back, `data:` URIs removed, rows split on
  newlines, heading sections, `normalize_text_for_indexing`), then the production recipe's window-0 key. Same
  output, proved by the `chunk-key-parity` leg of `semantic-search-check.yml` (generated books + every book of the
  real seforim.db, against the engine's own code via `SemanticSearchCheck/chunkkey-ref`).
- `ChunkKeyStore`: one file per build, `<path>.<n>` (base path from the caller). `Build` reads the library one book
  at a time through `IChunkKeyLibrary` (the caller reads seforim.db), keys a bounded batch in parallel, writes
  `<path>.tmp`, then renames it to the next `<n>`: no file an open store reads is ever replaced, a cancelled or failed
  build keeps the old ones; older builds are deleted once no store holds them. Progress and cancellation. `Open`
  takes the newest build of the library identity asked for, or null (missing, another library / recipe, damaged:
  build again, after vectors are installed or updated, or on first use). Reads are lazy: the book directory on
  open, then `ReadBook` / `ReadRows` seek to only the rows asked for (null for damaged bytes).

Status: chunker and store done, parity leg in CI. Not used by the app yet (part 5 switches it).
