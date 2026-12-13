# Every window alike (desktop app)

The page draws every window: the main one, extra app windows, widget and commentary windows
(one page, one renderer). New features must work in all of them:

- Component/composable code uses the window it is drawn in: `const hostWindow = useHostWindow()`
  (`vue-frontend/src/composables/detachedWindow/hostWindow.ts`), then `useEventListener(hostWindow, ...)`,
  `hostWindow.document`, `hostWindow.getSelection()` - never the global `window` / `document`.
- Menus and dialogs: `<Teleport :to="hostWindow.document.body">`, never `to="body"`.
- Helpers use the element's `ownerDocument` / `defaultView`; app-wide actions `activeHostWindow()` /
  `allHostWindows()`. A frame's `postMessage` reaches its own parent window.
- New window types go through the same page and `FluentChromeTabs.ScreenDocking` (dock, tile, never overlap).
- The page's own window (the main window, `AppViewer.IsPageHost`) never shows in the desktop app: the form is
  hidden, and the page draws every visible window. It is hidden ONLY AFTER its WebView2 exists
  (`Program.Docking.cs` MakePageHost, `AppViewer.CoreInitialized`): the WebView2 control hands its visibility to
  the page when it is created, so a host hidden before that gave the page `visibilityState` `hidden` - no
  `requestAnimationFrame`, every Vue `<Transition>` stalled, PDF pages never finished drawing. Never hide the host
  earlier. The page host still never has FOCUS: focus, clipboard, wake lock and selection must use the window the
  UI is drawn in (`useHostWindow()` / `activeHostWindow()`), not the global `window`. Timers run unthrottled
  (browser flags in `AppViewer.cs`). A reload of the page makes it close its windows and reopen them: the host
  survives it (`PageReloading`, `WatchPageReloads`). Test the Release build 30 s after launch (dev and a fresh
  start hide these problems). `logs/pdf-open.log` (`PdfOpenLog`, `hostDiagLog`) shows what a stuck open is waiting
  on and, after startup, `page window: visibilityState ..., frame after N ms`.

# Dropdowns follow their button (user, 2026-12-13)

A dropdown or popup opened by a button stays attached to that button: when the window resizes or
the layout moves, it moves with it (live position, e.g. VueUse `useElementBounding` +
`useWindowSize` on the host window), never a position measured once at open.

# Checking the frontend

- Type check: `npm run type-check` in `vue-frontend` (or `npm run build`, which is `vue-tsc --build && vite build`).
  NEVER a bare `npx vue-tsc --noEmit`: the root `tsconfig.json` has no files (references only), so it checks
  nothing and reports success. A "type check clean" that did not come from one of those two commands is not a check.
- Type check ONLY in the QA step right before a commit (or when the user asks) - never after each small change.

# Notebook editor (FastDocView editing) - DOGMA (user, 2026-12-13)

- Match VS Code in EVERYTHING (buffer, piece tree, undo, find, rendering, viewport, decorations, clipboard...),
  always verified against VS Code's ACTUAL source (github microsoft/vscode), never from memory. Every editor
  brief names the VS Code files to read; every report cites them. Nothing overrides this.
- The ONLY two differences: (1) our docx block/paragraph index instead of VS Code's line index;
  (2) it is a rich-text editor like MS Word, not a code editor.
- Edits are local: never rescan/redraw/re-read the whole document. Windowed all the way down.
- Notebooks + the editor stay DEV-ONLY (`import.meta.env.DEV` gates) until the user says to release them.
- Never a Divine Name in test, sample or demo text.
- Roadmap: walk MS Word's ribbon tab by tab, every feature, Home first (clipboard, font, paragraph, styles,
  editing), then Layout (page setup is everyday = now), Insert, Design, References, Review, View.
  Everyday authoring first; print, word count, TOC, links, comments, track changes later.
- In progress: piece tree edit layer (FastDocView branch `piece-tree`, `docs/PIECE-TREE-DESIGN.md`);
  removes the in-memory body copy and the 8 MB edit limit.
- Open footnote items (2026-12-13): CI step in FastDocView `docx-package-save.yml` (Word opens saved footnotes
  without repair) not yet confirmed; QA minors to fix: find/replace over part of a custom mark's text,
  unanchored `customMarkFollows` regex, `useFastDocViewFindReplace.ts` ~178 should use `blockNoteReferences`;
  find/Replace All got slower (879 ms / 1.78 s) - measure whether the mark check caused it.
