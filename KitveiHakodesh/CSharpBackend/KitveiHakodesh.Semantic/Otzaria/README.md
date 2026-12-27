# Otzaria/ (reader, scan, resolver and search of the earlier format)

Otzaria's vector sets as Otzaria 7.6.1 leaves them, in C#: the `.oxv` segment reader and the set (base + deltas,
`.del` bitmaps, links), the exact scan, the resolver (records to live lines through `../ChunkKeys/`) and search. Port of
the engine's `seforim-vectors` (oxv, set, scan, kernel, moves, coverage) and `otzaria-semantic` (semantic,
semantic_resolver, semantic_moves). Memory-mapped, read-only, only what a search needs; a set is never written, repaired
or deleted here. Sets of the new format are the engine's.
Hybrid, nearest and semantic_highlight are not ported: the app does not call them (checked by grep, 2026-12-21).

Ported (part 3(a)): `Oxv.cs` (segment reader, oxv.rs), `VectorSet.cs` (set: CURRENT / PREVIOUS, .del, .links,
verdicts; set.rs open / info / scan entry points), `VectorScan.cs` (scan.rs: plan, shares, top-k, also-merge,
effective role, records), `Kernel.cs` (kernel.rs: prepared query, AVX2 / scalar integer dots, float dot). Checked
against the engine's Rust by `SemanticSearchCheck oxv-parity` with `SemanticSearchCheck/oxv-ref` (Rust, built from the fixed engine commit bf716837, not the pin):
byte-identical dumps on synthetic f32 / i8-sym-vec / rot192-i8i4 sets and on the small Meivin and Daas sets of
`KitveiHakodeshService.Tests/TestData/semantic-pack/otzaria-old-set` (locally 2026-12-26); CI job oxv-parity of
semantic-search-check.yml.

Ported (part 3(c)): `OtzariaLineSearch.cs`: `OtzariaLineSearcher` = semantic.rs `semantic_search` + set.rs `search_lines`
+ semantic_resolver.rs `LiveResolver::resolve` with Otzaria-compat off (the app's setting): hint, nearest in book,
repeats, aliases, window keys, the pass over the whole library for texts that moved (places kept in memory, at most
1024 values), occurrence penalties, one result per line, cut to k, books filter. It sits on `../ChunkKeys/`
(the store stands in for the index's `chunk_key` / `window_keys` columns): a book's keys are read only when a search
names it and let go after it; texts are read from the caller's library only for a window of a row's 256th piece or
later. A recipe the store does not key (Daas p256) is resolved from line texts as the engine does without the
column (`RecipeChunker.cs`: chunker.rs `Chunker` for production and Daas p256; keys recomputed only within each
record's reach, rows read alone through `IChunkKeyLibrary.RowsOfBook(book, first, count)` when every row of the
book is one line). Not ported: Pardes's recipe in an Otzaria set (no Otzaria set uses it); Otzaria-compat (plans,
stale checks: the app keeps it off). Was equal to the Rust: the otzaria job's resolver parity (meivin, daas and the merged-index leg, the
same query vectors through the engine's `OtzariaSemanticSearch` and C#, unfiltered and filtered, k 10 / 50 / 150;
last run 50894979920); it went with the engine's semantic code (part 5). Known difference by design: the pass over the
library meets books in book-id order where the index meets them in its document order (only ties between books of a
moved text could order differently).
