# Core layer audit (2026-11-26) - known violations of CLAUDE.md section 5

Clean examples: `SeforimDbCommentaryList.cs`, `SeforimDbCommentaryBookFacts.cs`, `SeforimDbBookInfo.cs`, `SeforimDbWordLinkPreview.cs`.

- SQL text AND calls mixed with rules, whole file: `SeforimDbRelatedBookTarget.cs`,
  `SeforimDbTocSectionLookup.cs`, `SeforimDbBaseTextLookup.cs`, `SeforimDbRelatedBooks.cs`
  (3 texts + 2 readers), `SeforimDbBookProtectionTables.cs`, `SeforimDbContentFingerprint.cs`.
- A few lines each: `SeforimDbCommentaryFilterGroups.cs` (ReadReverseBooks), `SeforimDbBookTreeOrder.cs`
  (Load readers), `SeforimDbLineAnchorLookup.cs`, `SeforimDbSchema.cs`, `SeforimDbConnection.cs`
  (probes, staleness), `SeforimDbNoteIds.cs`, `SeforimDbLineContentCodec.cs` (zstd_dict read),
  `SeforimDbLineContentSql.cs` (SQL fragments belong in SqlStrings), `TalmudPdf/TalmudBavliPdfLocator.cs`
  (use GetBookSummaries), `UserAnnotations/LibraryIdMap.cs` (reads seforim.db).
- Thinking inside `SeforimDbQueries.cs`: catalog caches + `GetAllBooks` (tree order, protection,
  cache), the per-book commentary-id cache, the Seifim merge in `GetAllTocEntries`, LIKE rules in
  `GetTocTitlesForBooks`.
- Whole-catalog in memory: `SeforimDbBookByName.cs` (folded-title index), `GetAllCategories/GetAllBooks`.
- Outside `SeforimDb/` but part of the wrapper: the FTS corpus reader `SeforimDbFullTextSearch/SeforimDbFtsCorpus.cs`
  and the catalog indexer's readers (the Lucene engines themselves are a separate library).
- Public surface that is not CLI-like: raw intermediate data (`GetAllCategories/Books`, `GetReverseLineData`,
  `GetStaticFilterBooks`, `GetTocPathsForLines` returning two lists, `GetAllConnectionTypes`, flat-triple calls).
- The tree-order tables live in the COMPANION database (ONE sidecar file, `seforim-db-companion.db` (named for what it is: it can hold any data derived from the library), in the app's
  folder, rebuilt for whichever library is open, attached as schema `companion`), not in seforim.db: DDL in the library file moves its schema version,
  which the search-index stamps read, and would rebuild both indexes. Any future derived data goes there too.
