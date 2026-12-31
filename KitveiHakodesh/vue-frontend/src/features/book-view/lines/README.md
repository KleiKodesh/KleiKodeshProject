# lines

The book view's main text: a `WindowedScroller` (the vue-windowed-scroller package, submodule `KitveiHakodesh/vue-windowed-scroller`) mounting a sliding window of real line rows. Handles line rendering, selection, and persistence.

## Components

**BookViewLinesBase.vue** - the lines view itself, for any book: it knows no tab and saves nothing (book, title, zoom, font size and clean-text flags are props, `bookViewLinesProps.ts`). Wrapped twice: `BookViewLinesContent.vue` (the main text) and `commentary/SingleCommentaryText.vue` (a commentary panel's single mode). What both need goes here, never copied; no "am I in a panel" checks. Rendered through `WindowedScroller.vue` (vue-windowed-scroller): the scroller asks for each range of lines (`ensureLines`) before mounting it, so no row is ever a placeholder, and it is created AT the saved line (`initialIndex`, read once at creation) — never opened at the top and moved. Any change to how lines are rendered or selected belongs here.

**BookViewLinesContent.vue** - the book view's main text: `BookViewLinesBase` on the tab's book, with the tab's zoom, font and clean text, the click that picks a line for the commentary panels, and the position save (`useBookViewLinesSave`).

**BookViewAnnotationMenuRow.vue** - the highlight colours, unfolded under the context menu's icon row by its marker icon. Uses `HIGHLIGHT_COLORS_LIST` from `bookViewAnnotationColors.ts`. Color swatches and an eraser to clear highlights.

**BookViewNoteBubble.vue** - editable note bubble anchored to a note marker in the scroller. Positioned relative to the marker's DOMRect with smart viewport-edge flip.

**BookViewScrollbarTocTooltip.vue** - the current book-and-TOC-path label shown beside the pointer while it hovers the scrollbar track. Title leads on its own line, path beneath it in secondary colour; the title stands alone when no TOC entry covers the line. Height is observed via `useElementSize` with an explicit `{ box: 'border-box' }`, not measured once on mount — the component is not remounted per update, and the box resizes as a drag swaps in paths that wrap differently. The explicit border box matters twice over: it is the full painted height the centring wants, and it avoids the seed-vs-observed jump (`useElementSize` seeds from `offsetHeight`, then switches to the requested box on the first ResizeObserver fire) that would otherwise drop the label by half its chrome one frame in. Same trap as `useBookViewToolbarOverflow`. A plain Teleported label with `pointer-events: none`, clamped to the viewport and hung off the scrollbar's inner edge so it reads into the page.

**BookViewAbbrevTooltip.vue** - compact tooltip showing dictionary expansions for a selected abbreviation. All senses on one wrapped line, divider-separated; positioned above the selection with viewport flip. Keyed by lookup id so each new selection remounts and re-measures.

## Composables

**useBookViewLinesTable.ts** - the book's lines, fetched ON DEMAND and kept only near the reader. `ensureLines(start, end)` resolves once a range has its text (missing lines fetched at least 200 and at most 2000 per request) — the WindowedScroller asks for every range before mounting it, so no row is ever rendered without content. Text outside the latest window plus a 1000-line margin and the retained ranges (mounted rows, pinned rows, the selection) is released (ids stay; `onTextEvicted` tells the per-line caches). `readLines(start, end)` reads a range for copy/export (select-all, export to Word) without keeping it. Nothing downloads the book in the background: the in-book search runs in the service (`useBookViewSearch` → `linesSubstringSearch`, numbers only).

**useBookViewLineRenderer.ts** - line content rendering with diacritics filtering, divine name censoring, and search highlighting. Caches rendered HTML per line to avoid re-running expensive transformations on every render cycle.

**seifLabel.ts** - the seif labels (leaves of the "Seifim" structure, in a book that does not print them): real text beside the `.line`, never in it, so they are selected and copied (issue #441) while highlights, notes, links and bookmarks still count the line's own text. Code that reads a whole row or the raw selection as the book's words goes through its helpers. Every other alt-TOC label stays drawn by CSS, with no text.

**useBookViewLineCopyMenu.ts** - context menu for copying selected lines with optional source attribution. Provides three copy modes: block copy (selected HTML as-is), copy with source appended inline as "(Book Title, TOC Path)", and copy with source prepended as an `<h2>` block. The source is built from `getActiveTocEntry()` and `getTocPath()` for the selection's first line, falling back to the view's `currentTocPath` for the live scroll position.

**useParagraphLinksMenu.ts** - the context menu's "commentaries on this paragraph", "links", "open the source" and "more commentaries" rows. The last two are for a commentary: its source at the linked line, and the source's other commentaries on the same TOC section (a daf's side), read when that submenu opens.

**useBookViewLineLink.ts** - the "העתק קישור לקטע זה" context menu action. Builds the deep link (`buildLineLink` in `@/utils/appDeepLink`, the one place the
scheme and URL shape are defined: `kitveihakodeshapp://book/<bookId>?index=<lineIndex>`) — deliberately shaped like the `otzaria://open/book/<bookId>?index=<lineIndex>` links `HostLink.cs` already parses, with `index` meaning a 0-based positional line index in both — for the selected text (`buildPassageLink`: `?index=&from=[&endIndex=]&to=`, see `linkPassage.ts`), or with nothing selected for the line the user pressed to open the menu (recorded on pointerdown, since both right-click and long-press begin with one) and copies it to the clipboard with a toast. The installer registers the app as the scheme's handler. `HostLink.cs` still parses the previous `seforimapp://` spelling so links already copied keep opening.

**linkPassage.ts** - the exact text a link names. A link counts characters in the line's SOURCE text, so it means the same letters whatever the clean-text and censor settings show; this file carries positions between the source and the shown text by aligning the two (`sourcePosition`, `shownRange`), reads the selection's ends (`selectionTextEnds`) and wraps the text a link opened (`markPassage`) so it can be lit briefly (`flashPassage`), once (`claimPassageLanding`).

**useBookViewScrollbarTocTooltip.ts** - shows the book title and a TOC path while the pointer hovers the scroller's drawn scrollbar (`WindowedScrollerBar.vue`). On the thumb or an arrow it is the CURRENT path — "where am I?"; elsewhere on the track it is the path of the line a drag to that point would land on — "where would this take me?" — so the bar reads like an index. `getActiveTocEntry`/`getTocPath` turn a line index into the displayed path; the alternate TOC's label for the same line joins it. Title and path stay separate fields so the label can weight them, and so the title alone can answer when no TOC entry covers the line. `refreshScrollbarTocTooltip()` is called from the scroller's `@scroll` so a thumb drag — when the path changes fastest and the pointer is not moving — keeps the label current. Positioned off the bar element's own rect (side from its resolved `direction`), so it follows the RTL bar to the physical left. The bar itself reveals in hidden-scrollbars mode and keeps itself revealed while the pointer rests on it.

**useBookViewAbbrevTooltip.ts** - shows the abbreviation tooltip when the user selects a single complete word shaped like a Hebrew abbreviation (gershayim in the middle — רשב"א — or geresh at the end — מת'). Normalizes ״/׳/curly quotes to ASCII (the dictionary stores abbreviations with ASCII quotes only), strips nikud and surrounding punctuation, and rejects partial-word or multi-word selections. Attached prefix letters are handled via stripped candidates (מהשי"ת → השי"ת → שי"ת). Looks up via `dictAbbrevSenses` (dictionary DB only, never the seforim DB): exact headword matches for all candidates first, then `%candidate%` LIKE fallbacks. Produces display-ready sense labels (translations only — the term itself is not repeated). Dismissed when the selection collapses or the scroller scrolls.

**useBookViewAnnotations.ts** - orchestrator that encapsulates all annotation state: highlights, notes, note bubble overlay, and selection-to-line-offset conversion. Exposes `onHighlight`, `onClearHighlight`, `onAddNote`, `onMarkerClick` handlers. Most annotation entry points go through here rather than the sub-composables directly.

**useBookViewHighlights.ts** - manages user highlights for the currently open book. Loads highlights on mount, handles apply/clear with overlap rules, persists to `user_settings.db` via `userSettingsDb.ts`. Called internally by useBookViewAnnotations.

**useBookViewNotes.ts** - manages user notes for the currently open book. Lazy viewport-driven loading, create/update/delete mutations with immediate in-memory map updates. Called internally by useBookViewAnnotations.

**useBookViewLinesNavigation.ts** - programmatic scroll navigation. `scrollToLine(index, {occurrence, force, skipIfVisible, direction})` is the one scroller every jump goes through (TOC click, section nav, search match, commentary jump); `scrollToLineId(id, fallbackIndex, options)` resolves a line id to its index over the same core. A jump is `WindowedScroller.scrollToIndex`: the target's lines are fetched, the window is mounted around them, and the scroll is set from the row's real position — exact, no retry. Owns `SCROLL_LANDING_GAP_PX`, the sliver a landing leaves above its target.

**useBookViewLinesSave.ts** - the main text's position save (per tab + book, and the book's last-read record), with everything saved beside it: zoom, clean text, fonts, the commentary panels, the TOC panel, the version.

**useBookViewLinesScroll.ts** - where the lines view stands, and what runs once its scroller's first window is on screen. The place: the first visible row's index and the pixel offset into it, read from the DOM (`savablePosition`). There is no restore step: the saved line (or a requested one) is the row the `WindowedScroller` is CREATED at (`initialIndex` / `initialOffsetPx`), and `BookViewPage` creates this pane only once the saved position has been read. On the scroller's `opened` event this composable releases the save hold and runs what needs the rows in the DOM: focus, the caret, scrolling an FTS mark into view, the deep-link flash.

## Utilities

**bookViewAnnotationColors.ts** — highlight color palette matching Zayit's HighlightColors object. Exports `HIGHLIGHT_COLORS` (named map) and `HIGHLIGHT_COLORS_LIST` (ordered array). Colors are Material Design: yellow, green, blue, pink, orange.

## Imports

Import from this subfolder:

```typescript
import BookViewLinesContent from './lines/BookViewLinesContent.vue'
import { useLines } from './lines/useBookViewLinesTable'
import { useBookViewLineRenderer } from './lines/useBookViewLineRenderer'
import { useBookViewLineCopyMenu } from './lines/useBookViewLineCopyMenu'
```
