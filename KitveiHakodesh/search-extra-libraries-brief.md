# Task: full-text search over EXTRA book libraries

Goal: search results include lines of extra libraries' books, with the same quality (snippets, placement,
book/category filters, ordering) as the main library, and NO behaviour or speed change when no extra
library is configured (use the combined path only when `SeforimDbAdditionalLibraries.GetAll().Count > 0`).

Paths are relative to the repo root. Work on branch `search-extra-libraries` (this branch). Never merge to master.

## Read first
- `KitveiHakodesh/CSharpBackend/KitveiHakodesh.Core/CLAUDE.md` - rules: native AOT (no reflection), MessagePack wire
  types need `[MessagePackObject]`, layers (SQL strings only in `SeforimDb/SeforimDbSqlStrings.cs`, SQL calls only in
  `SeforimDb/SeforimDbQueries.cs`, thinking files hold no SQL/connection), files only via AppFileLocator, no silent catch.
- Under `KitveiHakodesh/CSharpBackend/KitveiHakodesh.Core/`:
  - `SeforimDb/SeforimDbLibraryId.cs` - id math.
  - `Settings/SeforimDbAdditionalLibraries.cs` - persisted list of libraries, each with a persisted slot.
  - `SeforimDb/SeforimDbAdditionalLibraryRouting.cs` - routes a book to a reader of the library's own file
    (`SeforimDbQueries.ForAdditionalLibrary`).
  - `SeforimDb/SeforimDbCategoryGraph.cs` - the merged catalog tree (folders of a library merge into main folders by
    full path); use it for merged category ids.

## Id design (already built)
Slot 0 = main seforim.db, ids unchanged. Extra library in slot N: book and category ids = `N*50_000_000 + local`
(int32); line and TOC-entry ids = `(N<<40) + local` (long). The community library's own line ids reach 10.3e9. Its DB
has NO `category_closure` and NO `link` table (only `external_link`); its zstd dictionary differs from the main one
(`SeforimDbLineContentCodec` handles it per file); its `book` table lacks some optional columns (capability gating:
`SeforimDbSchema`).

## Current search code (what makes this hard)
`KitveiHakodesh/CSharpBackend/KitveiHakodesh.Core/SeforimDbFullTextSearch/` and `KitveiHakodesh/CSharpBackend/FtsLib-Csharp/FtsLib/`.
FtsLib indexes any `IFtsCorpus` (`IFtsCorpus.cs`, `IFtsOrderedCorpus.cs`, `IFtsScopedCorpus.cs`, `IFtsPlacedCorpus.cs`;
all long ids; ids must be positive and ascending). `SeforimDbFtsCorpus` is the corpus over ONE db file. BUT
`SeforimDbFtsSearcher.cs`, `SeforimDbFtsEngine.cs` (`OpenCorpus`) and `SeforimDbFtsIndexCoordinator.cs` use the CONCRETE
`SeforimDbFtsCorpus` for placements (`FetchPlacements`), snippets (`FetchSnippetTexts`), `PositionOfLine`,
`BookPositionRanges`, `BlockScopeKeys`. `FtsHit` (`SeforimDbFtsModels.cs`) carries int line/book ids.
`SeforimDbFtsSelectionScope.cs` filters by category ids of the main library. The index is per database and is rebuilt
when the corpus changes (find how the coordinator decides staleness).

## Design to follow
1. A `CompositeFtsCorpus` that concatenates the main corpus and each extra library's `SeforimDbFtsCorpus` (opened on
   that library's file) in ascending slot order, lifting ids at the boundary: line ids via
   `SeforimDbLibraryId.ToGlobalLarge(slot, id)` (main unchanged, so the whole sequence stays globally ascending), book
   ids via `ToGlobalSmall`. Count / after / fetch / neighbour / placement / scope-key / snippet calls route to the owning
   source by id band.
2. Extract an interface for the extra members the searcher and engine need from the concrete corpus, so both
   `SeforimDbFtsCorpus` and the composite satisfy it.
3. Widen `FtsHit` line/book ids to long only where needed. The front end reads plain numbers
   (`KitveiHakodesh/vue-frontend/src/webview-host`).
4. Book selection filters (`SeforimDbFtsSelectionScope`) must understand merged category ids via
   `SeforimDbCategoryGraph`: a filter on a folder that merged a library folder includes that library's books.
5. The index must be rebuilt when the set or identity of libraries changes: include slot + path + file size/mtime in
   whatever staleness signature the coordinator uses.
6. Everything AOT-safe (no reflection).

## Verification: GitHub Actions (do not build a big index in this sandbox)
Add `.github/workflows/library-search-check.yml` (`workflow_dispatch`) that builds Core and the service, obtains the main
`seforim.db` the same way existing workflows in `.github/workflows/` do, downloads the community DB ONCE from the public
GitHub release `db-v53` of `YairDaniel11/Otzarya-Unofficial-Books` (asset `otzarya-unofficial-books-53.db.zst`; cache it
with actions/cache keyed on the tag), builds the FTS index over main + community, runs several Hebrew queries and PRINTS
hit counts, sample snippets with their book titles, and a placement check to the log; also run main-only and compare with
the combined run (main results must be unchanged). Run it with `gh workflow run`, read it with `gh run view --log`, and
iterate until the log shows library hits with correct snippets. Download nothing from any other third-party site. No
secrets in commits.

## Process
Small commits on the branch. Message format: subject, body, then `User-facing: new - Search: <one plain sentence>` and
`User-facing-he: <same sentence in Hebrew>` (`User-facing: none` for internal-only commits), and end every message with
`Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. `dotnet build` of KitveiHakodesh.Core and
KitveiHakodeshService before each commit; `npm run type-check` in `KitveiHakodesh/vue-frontend` if front-end types
change. No unit tests unless a workflow needs them. Push the branch and report: files changed, how the no-library path is
guaranteed untouched, the CI log evidence (hit counts, sample snippets, timings main-only vs combined), and what did not
work.
