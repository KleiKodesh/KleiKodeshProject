# FtsLib/

Full-text search over Hebrew/Aramaic seforim, over the SeforimLibrarySearchEngine (tantivy) index.

## Structure

```
FtsLib/
├── Index/           ← FtsSeforimIndex (public entry) over SeforimLibrarySearchEngine
├── Indexing/        ← FtsLog, IndexWriteLockException, BackgroundPriorityScope, SegmentHandle
│                      (read handle over a term dictionary: terms.db + terms.dat)
├── Search/          ← QueryParser, expanders (wildcard, fuzzy, grammar, ketiv),
│                      TrigramIndex sidecar, Levenshtein
├── SeforimDb/       ← SearchResult, SnippetDescriptorPipeline
├── Snippets/        ← Snippet window location (offsets, no HTML)
├── Tokenization/    ← HTML text tokenization
└── IFtsCorpus*.cs   ← The corpus seam: the caller supplies the documents
```

The FTS5 engine is net10.0 only (`#if NET6_0_OR_GREATER`); the net48 leg builds the shared
helpers only.

The old custom segment engine (SeforimIndex, IndexWriter, segment store/merger, posting
iterators, RoaringBitmap) was removed once the app moved to FTS5 — see git history.

## Several programs on one index folder

The folder may be shared with another program (another copy of the app) through the engine's
cross-process lock (engine ENGINE-REFERENCE, "Several processes on one index folder"):
- a build or reset (`BuildIndex`, `Reset`, `ResetFolder`) holds the engine's update lock
  (`UpdateLock.Take`, owner named by the host); another program holding it:
  `IndexWriteLockException`, nothing changed, searches go on - retry later;
- a reset is the engine's create: the folder is wiped when no handle has it open, else the index
  is replaced in place (no file deleted under the other program);
- every search follows other programs' commits (`ReloadIfChanged`, at once after a meta.json
  write, else every 2 s) and raises `CommittedElsewhere` with the commit's record
  (`CommitRecord`: a build or not, finished or not, its source, its lines);
- every commit records the host's `SourceStamp` (the library it was built from) and whether the
  build finished, so a host can check them before trusting an index another program built
  (`CommittedRecord`, `ReadCommittedRecord`); a resume continues only a build of the same source;
- `Reset(beforeEmptying)` runs the host's check and clean-up under the update lock, before
  anything changes;
- `readOnly` opens a folder that belongs to another program (`OpenReadOnly`): no writer, no lock file.

## Dependencies

- `Microsoft.Data.Sqlite` (10.0.9) + `SQLitePCLRaw.lib.e_sqlite3`

## Building

```
dotnet build FtsLib.csproj
```
