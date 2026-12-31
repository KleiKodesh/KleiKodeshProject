# commentary

Commentary display, filtering, and navigation for the book view. All commentary-related logic is contained here.

## Components

**CommentaryView.vue** - main commentary display grouped by book. Renders commentary groups with headers and content. Handles scroll restoration and group rendering.

**SingleCommentaryView.vue** / **SingleCommentaryText.vue** - a panel's single mode (the toolbar's list button: its icon shows one item or several): ONE commentary as a whole book, in the lines view (`lines/BookViewLinesBase.vue`), under the same toolbar. Takes `CommentaryView`'s place in `CommentaryPanelHost` and answers the same calls; the picker offers every commentary on the book, whatever the line.

**CommentaryHeader.vue** - header for a commentary book group with connection type selector and navigation buttons.

**CommentaryHeaderNav.vue** - previous/next section navigation within a commentary book.

**useCommentaryPanelSlot.ts** - the per-panel factory. The book view runs one panel per `CommentarySlot` ('bottom', 'side', 'side-left'); this assembles everything one panel owns - pin, filter tree state + check-tree scope, scroll lifecycle, in-panel search, render cache, divider fraction - on top of the one shared `useCommentary` fetch. See `../README.md` for the per-panel vs shared table.

**CommentaryPanelHost.vue** - renders one panel: binds a `CommentaryPanel` slot object plus the shared line-level props to `CommentaryView`, so `BookViewPage` does not repeat a thirty-prop block once per panel. For the two SIDE slots it also hosts that panel's filter dropdown, clipped to its own column; the bottom panel's runs the full body height and so is rendered by `BookViewPage` instead.

**CommentaryFilterList.vue** - the commentary filter: section pills (`CommentaryScopePills.vue`) over one flat, windowed list of the panel's books, each with its section path. One instance per commentary panel, so its `scopeKey` is fixed by construction. The pills limit both the list and the panel's commentaries (scope in `uncheckedCommentaryBooks.ts`, folded into the filter Core applies); a book's checkbox hides it in the panel; the search box only filters the list (`SegmentSearchTree` over sectionLabel / subSectionLabel / bookTitle) and navigates (arrows move a highlight, Enter goes to the commentator).

**CommentaryScopePills.vue** - the section pills: one per section (3 in a row, 2 by 2 for four), multi-select; a section with subsections opens a menu of them (`AppPill`, teleported to the host window, follows its pill).


## Composables

**useCommentary.ts** - the reactive composable shell. Owns all Vue state (`groups`, `staticFilterGroups`, `loading`, etc.), the `load` watcher, and `ensureStaticFilterGroupsLoaded`. Exports the `CommentaryGroup` and `CommentaryLine` interfaces plus the re-exported constants from `commentaryConnectionTypes.ts`. Each panel holds its own list, windowed at every layer: a line change is ONE call (`getCommentaryWindow`) answering every group as metadata (book, type, line count), the start row Core picked (saved row, commentator, else the top) and that window with its text; the scroller then reads more with `getCommentaryRows`. The filter tree's groups come from `getCommentaryGroupDetails` only while it is open; the panel search is `commentarySearch` (Core, answers rows). Core finds the linked books, counts their lines in SQL and orders the groups; the page only shows them.

**commentaryConnectionTypes.ts** - all connection type knowledge: the DB→canonical mapping, Hebrew section labels, the reverse label→type lookup, the lazy-loaded ID table (`ensureConnectionTypeNamesLoaded`, `getConnectionTypeName`), and derived helpers (`getPrimaryConnectionType`). Nothing in the commentary feature should re-derive connection type logic outside this file.

The canonical connection types are:

```
SOURCE | MESORAH_HASHAS | TARGUM | COMMENTARY | OTHER | REFERENCE
```

DB names map to canonical types as follows:

| DB name | Canonical | Section label |
|---|---|---|
| `SOURCE` | `SOURCE` | מקושרים |
| `MESORAH_HASHAS` | `REFERENCE` | ציונים |
| `TARGUM` | `TARGUM` | תרגומים |
| `COMMENTARY` | `COMMENTARY` | מפרשים |
| `SUPER_COMMENTARY` | `COMMENTARY` | מפרשים |
| `PARSHANUT` | `COMMENTARY` | מפרשים |
| `MIDRASH` | `COMMENTARY` | מפרשים |
| `REFERENCE` | `REFERENCE` | ציונים |
| `EIN_MISHPAT` | `EIN_MISHPAT` | עין משפט |
| `MISHNAH_IN_TALMUD` | `REFERENCE` | ציונים |
| `OTHER` / unknown | `OTHER` | קשרים |

`SOURCE`, `TARGUM`, `COMMENTARY`, and `EIN_MISHPAT` are **static filter types** — checked by default in the filter panel. `OTHER` and `REFERENCE` are unchecked by default.

`EIN_MISHPAT` is its own canonical type (not merged into `REFERENCE`) because its links are forward-direction and must be kept in the forward query path. `SOURCE` is the only type skipped in the forward query — its forward links are unreliable, so it is fetched via a reverse lookup instead. `TARGUM` is an ordinary forward link and travels the same path as `COMMENTARY`.

**useSingleCommentary.ts** - the single mode's state, kept by the panel so it outlives its view (closed, detached, restored): the book shown (the panel's own commentator), its lines (`useLines`) and search (`useBookViewSearch`), and its place. It follows the panel's line (`panel.source.commentaryLineId`: click, sync mode, "follow the book", linked book) through the service's `resolveParallelPlace`; no match = it stays. While it is on, the commentators' list is not read.

**usePanelSearch.ts** - the panel's search as the search bars see it: the list's, or the whole commentary's in single mode.

**useCommentaryRender.ts** - manages content rendering for commentary lines: diacritics filtering, divine name censoring, search highlighting, and render caching to avoid re-running expensive DOM operations on every render cycle.

**useCommentaryScroll.ts** - where a commentary panel is and where it opens: sticky header tracking, the place it reports on every scroll, `startRow` (the row each loaded list's NEW scroller is created at - what the reader asked for, the same place, the pinned commentator, or the top), and navigation on a live scroller (`scrollToGroup`, `scrollToFlatIndex`). No restore step, no goals, no mask - see its header and `../SCROLL_AND_COMMENTARY_POSITIONING.md`.

**useCommentaryCopy.ts** - mirrors the book view copy logic for multi-line commentary selections. Provides the same three copy modes (block, source at end, source at start). Selection extraction uses `[data-line-id]` attributes on `.line` elements and counts stripped (diacritic-removed) character offsets, matching the same offset model used by the highlight storage layer.

**useCommentaryNavigation.ts** - next/prev section navigation for a commentary panel. One instance per panel (see `useCommentaryPanelSlot.ts`), so navigating reopens and re-pins only the panel whose header button was pressed.

**useCommentarySearch.ts** - the panel's substring search, run by the service over exactly the panel's lines (`linesSubstringSearch`: index narrowing + native confirm, else native scan; numbers only). Typing narrows: an extended query searches only the previous matches, waiting for an in-flight answer rather than discarding it.

**useCommentaryFilterSearch.ts** - the filter list's rows (book + section path), its search (query words across the full path, `SegmentSearchTree`) and the sections for the pills.

**useCommentaryHighlights.ts** - manages user highlights for all commentary books visible in either commentary panel (one shared instance over the union of every panel's groups). Loads highlights lazily per commentary bookId as groups become visible. Supports apply/clear with overlap rules, persisted to `user_settings.db`.

**useCommentaryNotes.ts** - manages user notes for all commentary books visible in either commentary panel (one shared instance over the union of every panel's groups). Lazy viewport-driven loading by commentary bookId, with create/update/delete mutations.

## Utilities

**commentaryNavigation.ts** - commentary section navigation helpers (next/prev section, TOC-aware).

**commentaryTreeTypes.ts** - TypeScript types for the commentary filter tree.


## Imports from parent book-view

When importing commentary components or composables from the parent `book-view/` folder, use relative imports:

```typescript
import CommentaryView from './commentary/CommentaryView.vue'
import { useCommentary } from './commentary/useCommentary'
```

Never import from the old flat paths — all commentary code is now in this subfolder.

## Data Structures

**`CommentaryGroup`** — one book's lines under one section:
```typescript
interface CommentaryGroup {
  bookId: number
  bookTitle: string
  path: string
  connectionTypes: string[]   // canonical names, e.g. ['COMMENTARY']
  lines: CommentaryLine[]
  category?: string           // e.g. 'ראשונים', 'אחרונים'
  sectionLabel?: string       // e.g. 'מפרשים' (from Core)
  subSectionLabel?: string    // e.g. 'ראשונים' (same as category for COMMENTARY groups)
}
```

**`CommentaryVisibilityItem`** — one row in the filter panel:
```typescript
interface CommentaryVisibilityItem {
  bookId: number
  sectionLabel: string       // e.g. 'מפרשים'
  subSectionLabel: string    // e.g. 'ראשונים', or ''
  bookTitle: string
  isChecked: boolean         // user toggle
  isSearchMatch: boolean // panel search match - navigation only, never filters (default true when no search active)
}
// isVisible = isChecked
```

**`CommentaryTreeState`** — live filter panel state:
```typescript
interface CommentaryTreeState {
  searchQuery: string
  tokens: string[]
  visibilityList: CommentaryVisibilityItem[]
}
```

`CommentaryTreeStatePersist` is the saved form, identical but without `isChecked`
on each item. That flag is a cache derived from the check-tree, which is saved
separately as `checkState` (see `uncheckedCommentaryBooks.ts`); restore hydrates
the tree and recomputes every flag from it.

## Data Flow

1. `useCommentary.load()` makes ONE call, `getCommentaryWindow` (Core `GetCommentaryWindow`, `SeforimDbCommentaryWindow.cs`), for the tapped line(s) or a section's line range, with the panel's commentator, check filter and scanned-daf title. SQLite counts each group's lines (GROUP BY: the forward link groups, the links pointing AT the lines (`incoming`), the catalogue's commentary verdict, the reverse lookup that finds the base texts (`SOURCE`)); Core adds each book's title, section and tree order, orders the groups - SOURCE -> TARGUM -> COMMENTARY (by section) -> EIN_MISHPAT -> OTHER (by section) -> REFERENCE - applies the panel's filter, and reads only the start window's rows. An extra library's book reads its `external_link` table the same way (counts per target title in SQL, windows by LIMIT/OFFSET). The page holds no catalog and none of the grouping rules.
   - `incoming` exists because Sefaria stores every non-dependant link in alphabetical order of the two English titles, so e.g. all Pilpula Charifta ↔ Rosh links are source=Pilpula, type `OTHER`, and a forward query from the Rosh never sees them. On databases with `link_suppressed_side` (schema 3) Core also drops the ends the data says to hide.
   - `catalogCommentaryBookIds` are the books the catalogue shelves two or more folders below the parent of this book's folder (`Rosh / Mefarshim / …`): links to or from those are shown as commentaries whatever the link type says; every other incoming link lands under `OTHER` (the "links" group). The related-books list adds the same books (`GetStaticFilterBooks`).
2. `ensureStaticFilterGroupsLoaded()` is called lazily when the filter panel first opens. It runs the same forward + reverse queries without line content to build the full book list for the filter tree. The result promise is cached per book at MODULE level (survives tab switches) — the link-table scans behind it cost seconds on heavily-linked books, and re-running them on every remount was a major part of the slow-tab-return bug.
3. `CommentaryFilterList.vue` + `useCommentaryFilterSearch.ts` list `visibilityList` flat under the section pills and filter it with token-based search (`@` commits a token, Enter navigates; results are a union across all tokens).
4. `CommentaryView.vue` filters `groups` through `visibilityList` (`isChecked`; the panel search only navigates) before rendering.
