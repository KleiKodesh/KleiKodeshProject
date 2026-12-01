# Task: links / commentary / footnotes for books of EXTRA libraries (from `external_link`)

Work on branch `library-links` (this branch). Never merge to master. Paths are relative to the repo root.

## Goal
Books of an extra library (the community library, ~3.4k books, 6.6M lines) have NO `link` table. Their cross
references live in a table `external_link` instead. The book view of a library book should show them the way it
shows the main library's links: the commentary / links panel for a line (and the footnote and reference
connections), opening the target at the right line. Behaviour for the main library must stay byte-identical, and
nothing may get slower when no extra library is configured.

## Read first
- `KitveiHakodesh/CSharpBackend/KitveiHakodesh.Core/CLAUDE.md` (layers: SQL only in `SeforimDb/SeforimDbSqlStrings.cs`
  and `SeforimDb/SeforimDbQueries.cs`; AOT / no reflection; MessagePack wire types need `[MessagePackObject]`; no silent
  catch; files via AppFileLocator).
- How an extra library is wired (already on master): `SeforimDb/SeforimDbLibraryId.cs` (ids), `SeforimDb/SeforimDbAdditionalLibraryRouting.cs`
  (a book of library slot N is routed to a reader of that library's own file, `SeforimDbQueries.ForAdditionalLibrary`),
  `SeforimDb/SeforimDbCategoryGraph.cs` (merged catalog tree), `Settings/SeforimDbAdditionalLibraries.cs`. Id design:
  slot 0 = main library, ids unchanged; library slot N: book ids `N*50_000_000+local` (int32), line and TOC ids
  `(N<<40)+local` (long). The community library's own line ids reach 10.3e9.
- The existing link/commentary code for the main library: find it with grep (`link` table, `GetCommentaryList`,
  `GetCommentaryLinkGroups`/groups, `SeforimDbCommentaryList.cs`, `SeforimDbRelatedBooks.cs`, the line decoration and
  word-link code, `SeforimDbBookCommentaryCategory.cs`, the Dispatcher ops `getCommentaryList`, `getCommentaryLineContents`,
  ...) and the front end consumers (`KitveiHakodesh/vue-frontend/src/features/book-view/commentary/`, `webview-host/seforimApi.ts`).
  Understand what a "connection type" is in the main library (targum, reference, source, commentary, other) and how the
  panel groups links by target book and type.

## The data (community library v53, verified)
`external_link(sourceBookId INTEGER, sourceLineIndex INTEGER, targetSource TEXT, targetTitle TEXT NOT NULL, targetRef TEXT,
targetLineIndex INTEGER, connectionType TEXT)`, index `idx_external_link_source`. 1,046,543 rows; `targetLineIndex` is never
NULL. `connectionType`: FOOTNOTES 686,930; SOURCE 324,983; REFERENCE 30,915; COMMENTARY 3,715. `targetSource`:
`'official'` 314,746 (the target is a book of the MAIN library, identified by `targetTitle`, at line index
`targetLineIndex`) and `'otzarya-unofficial-books'` 731,797 (the target is a book of the SAME library, by title). 1,225
distinct source books, 343 distinct target titles. `sourceBookId` is the library's LOCAL book id and `sourceLineIndex` a
line index inside that book (not a line id). Example: source book 1512 line 375 -> official book titled
"<title>" line 350, type SOURCE, targetRef "<ref text>". The community DB file is at
https://github.com/YairDaniel11/Otzarya-Unofficial-Books/releases/download/db-v53/otzarya-unofficial-books-53.db.zst
(863 MB zstd; see how `.github/workflows/library-search-check.yml` on master downloads and caches it).

## What to design and build
1. Decide, by reading the main-library code, which of the four types map to which existing connection types and how
   the target BOOK is resolved: by exact title against the main library (targetSource official) or the same library
   (title lookup within that library). Titles may need the same normalisation the catalog uses (see
   `SeforimDbBookByName.cs` / `SeforimDbCatalogBookFind.cs`). Report how many of the 343 titles resolve and how many links
   are therefore usable.
2. Make the existing link/commentary queries answer for a library book's lines: translate the global line id to the
   library's (book, lineIndex), read `external_link`, resolve targets to GLOBAL book ids and the target LINE ids
   (target line index -> line id in the target book's own file), lift ids into the global id space, and return the same
   wire shapes the main library returns, so the front end needs no change (change it only if unavoidable, and say why).
   Keep the "has links" flags of `BookInfo` (hasSourceConnection, hasReferenceConnection, hasCommentaryConnection, ...)
   truthful for library books (they are columns the community `book` table lacks: derive them cheaply, cached per book).
3. Footnote links (FOOTNOTES, the large group) target footnote books of the same library: make sure the book view can
   show them like the main library's notes/footnotes connection, or explain precisely why not.
4. Nothing may be read for a library book unless the user opens one: no startup scans of the 1M rows; per-request
   reads must use `idx_external_link_source` (check the query plan in CI output).
5. Optional, only if clean: the reverse direction for main-library books (library lines that cite a main book line),
   behind the same code path; if it costs index changes or memory, do not build it and say so.

## Verification (GitHub Actions; do not do heavy work in the sandbox)
Add `.github/workflows/library-links-check.yml` (`workflow_dispatch` + push on this branch) that builds Core, downloads
the community DB once (cache by tag), and runs a small console rig (put it under `.github/parity/LibraryLinksCheck/`, like
the existing `.github/parity/LibrarySearchCheck/`) that, with the community library registered the way that rig does it,
prints for ~20 sampled library lines of each connection type: the link count, the resolved target book titles, target
line texts (first 60 chars) and a check that the target line really is the line `targetLineIndex` of that target book;
the resolution rate of the 343 titles; timings per request; the `EXPLAIN QUERY PLAN` of the new link query; and a
comparison showing that main-library link/commentary answers for 50 sampled main lines are byte-identical with and
without a library configured. Run it with `gh workflow run`, read it with `gh run view --log`, iterate to green.

## Process
Small commits on the branch. Commit message: subject, body, then `User-facing: new - Book view: <one plain sentence>`
and `User-facing-he: <same sentence in Hebrew>` (`User-facing: none` for internal-only), ending with the line
`Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. `dotnet build` of KitveiHakodesh.Core and
KitveiHakodeshService before each commit; `npm run type-check` in `KitveiHakodesh/vue-frontend` if you touch the front
end. Push the branch and finish with a report: files changed, how main-library behaviour stays identical, the CI log
evidence, the title resolution rate, what is NOT covered and why.
