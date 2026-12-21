# Otzaria/ (planned, not ported yet)

Otzaria's vector sets as Otzaria 7.6.1 leaves them, in C#: the `.oxv` segment reader and the set (base + deltas,
`.del` bitmaps, links), the exact scan, the resolver (records to live lines through `../ChunkKeys/`), search,
install and compact. Port of the engine's `seforim-vectors` (oxv, set, scan, kernel, moves, coverage, retire,
scrub, install, compact, writer) and `otzaria-semantic` (semantic, semantic_resolver, semantic_moves). Reader, scan and search: memory-mapped, read-only, only what a search needs; install, compact and writer write
the set the caller names: only where the app installs today (OtzariaSemanticPack decides; never a change of
which sets the app writes).
Hybrid, nearest and semantic_highlight are not ported: the app does not call them (checked by grep, 2026-12-21).
