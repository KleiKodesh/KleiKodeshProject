# Otzaria/ (reader, scan, resolver and search ported; install planned)

Otzaria's vector sets as Otzaria 7.6.1 leaves them, in C#: the `.oxv` segment reader and the set (base + deltas,
`.del` bitmaps, links), the exact scan, the resolver (records to live lines through `../ChunkKeys/`), search,
install and compact. Port of the engine's `seforim-vectors` (oxv, set, scan, kernel, moves, coverage, retire,
scrub, install, compact, writer) and `otzaria-semantic` (semantic, semantic_resolver, semantic_moves). Reader, scan and search: memory-mapped, read-only, only what a search needs; install, compact and writer write
the set the caller names: only where the app installs today (OtzariaSemanticPack decides; never a change of
which sets the app writes).
Hybrid, nearest and semantic_highlight are not ported: the app does not call them (checked by grep, 2026-12-21).

Ported (part 3(a)): `Oxv.cs` (segment reader, oxv.rs), `VectorSet.cs` (set: CURRENT / PREVIOUS, .del, .links,
verdicts; set.rs open / info / scan entry points), `VectorScan.cs` (scan.rs: plan, shares, top-k, also-merge,
effective role, records), `Kernel.cs` (kernel.rs: prepared query, AVX2 / scalar integer dots, float dot). Checked
against the engine's Rust by `SemanticSearchCheck oxv-parity` with `SemanticSearchCheck/oxv-ref` (Rust, engine pin):
byte-identical dumps on synthetic f32 / i8-sym-vec / rot192-i8i4 sets locally (2026-12-21); CI legs in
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
stale checks: the app keeps it off); install, compact. Parity: the otzaria job's Check step (`RESOLVER_PARITY_STORE`, `SemanticSearchCheck/ResolverParityCheck.cs`)
(meivin, daas and the merged-index leg) searches the same query vectors through the Rust path (`OtzariaSemanticSearch` over the full-text index) and C#,
unfiltered and filtered, k 10 / 50 / 150, and prints both timings. Known difference by design: the pass over the
library meets books in book-id order where the index meets them in its document order (only ties between books of a
moved text could order differently).
