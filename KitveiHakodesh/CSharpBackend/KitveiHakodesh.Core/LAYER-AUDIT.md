# Core layer audit (updated 2026-11-29) - known violations of CLAUDE.md section 5

Clean examples: `SeforimDbCommentaryList.cs`, `SeforimDbCommentaryBookFacts.cs`, `SeforimDbBookInfo.cs`, `SeforimDbWordLinkPreview.cs`.

Multi-step thinking (related-books click, TOC sections, base texts, library id map) holds a
`SeforimDbQueries.ReadSession` (one open connection + its readers, in `SeforimDbQueries.cs`), never a connection.
Long scans (the full-text corpus, the catalog indexer) hold a `SeforimDbQueries.ScanSession` the same way.
Schema facts (optional tables/columns) live in `SeforimDbSchema` (probed once per file); the gates that skip a
read on an older library are in `SeforimDbSchemaGatedReads.cs`.

- Connection only handed THROUGH, called from `SeforimDbQueries.cs` alone:
  `SeforimDbSchema.ForDatabase/Probe/TableExists/ColumnExists(DbConnection)` and
  `SeforimDbLineContentCodec.Create(connection)` (the codec also decodes stored values by design).
- Still a check that picks a statement inside `SeforimDbQueries.cs`: `ReadBookTreeOrderState` reads the
  companion's stored signature only when its tables exist (it returns that existence as data; the companion is
  rebuilt at runtime, so it is not a cached schema fact) and the `schema_meta` gate in `ReadContentFingerprintParts`
  (static, path-taking probe read; it reads the cached `SeforimDbSchema.HasSchemaMeta` fact).
  `ReadBookFactsData` no longer checks: callers pass `EnsureBookTreeOrder()`'s answer.
- Public surface: the dead `getReverseLineData` / `getReverseBooks` / `getStaticFilterBooks` commands are gone
  (2026-11-29; their Core readers are internal, used by the equivalence tests). Kept on purpose:
  `GetTocPathsForLines` returns lines + each distinct path once (a wire dedupe; the page only expands it),
  `GetAllConnectionTypes` (the page's type-name table). `GetEnclosingTocPathForLineRanges` takes typed ranges (internal, chunked).
- The tree-order tables live in the COMPANION database (ONE sidecar file, `seforim-db-companion.db` (named for what it is: it can hold any data derived from the library), in the app's
  folder, rebuilt for whichever library is open, attached as schema `companion`), not in seforim.db: DDL in the library file moves its schema version,
  which the search-index stamps read, and would rebuild both indexes. Any future derived data goes there too.
- `word_link_line_map` (companion, 1.4 MB: which lines have a word-link mark, `SeforimDbWordLinkLineMap.cs`) stands in for a line id the library's
  `link_anchor` lacks (#403; asked for in https://github.com/Otzaria/SeforimLibrary/issues/342). When Otzaria's library has one, read by it and delete the map.
