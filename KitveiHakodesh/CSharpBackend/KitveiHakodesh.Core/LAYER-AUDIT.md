# Core layer audit (2026-11-26) - known violations of CLAUDE.md section 5

Clean examples: `SeforimDbCommentaryList.cs`, `SeforimDbCommentaryBookFacts.cs`, `SeforimDbBookInfo.cs`, `SeforimDbWordLinkPreview.cs`.

Multi-step thinking (related-books click, TOC sections, base texts, library id map) holds a
`SeforimDbQueries.ReadSession` (one open connection + its readers, in `SeforimDbQueries.cs`), never a connection.

- Connection only handed THROUGH (no SQL, no reads) where outside callers own the connection:
  `SeforimDbBookTreeOrder.Load/LoadMainWork(SqliteConnection)` (catalog indexer, FTS corpus, tests),
  `SeforimDbSchema.ForDatabase/Probe/TableExists/ColumnExists(DbConnection)`,
  `SeforimDbNoteIds.EnsureRepresentable(DbConnection)`, `SeforimDbLineContentCodec.Create(connection)`
  (the codec also decodes reader columns by design). Goes away with the outside-`SeforimDb/` bullet below.
- Two readers take a stop predicate from thinking, to keep their early stop (no full read):
  `ReadFirstLineIndexWhere` (page-marker scan), `ReadSession.ReadFirstSeifStartAfter` (seif range end).
- Still in `SeforimDbQueries.cs` (not part of the 2026-11-28 cleanup): per-instance schema-flag caches
  (`_bookHasDependenceType`, `_lineHasCharCount`, `_linkHasTargetLineIndex`, ...) and the column/table checks
  that pick a statement (`ReadAllCategories`, `ReadBookInfo`, `ReadBookTreeOrderState`, `ReadBookFactsData`).
- Whole-catalog in memory: `GetAllCategories/GetAllBooks` (`SeforimDbBookByName.cs` no longer uses them: candidate SQL per name).
- Outside `SeforimDb/` but part of the wrapper: the FTS corpus reader `SeforimDbFullTextSearch/SeforimDbFtsCorpus.cs`
  and the catalog indexer's readers (the Lucene engines themselves are a separate library).
- Public surface that is not CLI-like: raw intermediate data (`GetAllCategories/Books`, `GetReverseLineData`,
  `GetStaticFilterBooks`, `GetTocPathsForLines` returning two lists, `GetAllConnectionTypes`, flat-triple calls).
- The tree-order tables live in the COMPANION database (ONE sidecar file, `seforim-db-companion.db` (named for what it is: it can hold any data derived from the library), in the app's
  folder, rebuilt for whichever library is open, attached as schema `companion`), not in seforim.db: DDL in the library file moves its schema version,
  which the search-index stamps read, and would rebuild both indexes. Any future derived data goes there too.
