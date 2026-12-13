# Notebook editor brief (user, 2026-12-13) - follow before ANY notebook / FastDocView editing work

Notebooks = "FastDocView with editing": a professional, fully featured rich-text editor like MS Word, with
VS Code-grade performance.

## THE DOGMA (absolute, overrides every other rule; never ask the user about it)

1. Match VS Code in EVERYTHING: text buffer, piece tree, edit application, undo/redo stack, find/replace,
   decorations, viewport/windowed rendering, view model, clipboard, edit batching, keyboard handling.
2. ALWAYS verify against VS Code's ACTUAL source (github.com/microsoft/vscode, main). Never from memory, never
   guess. Before each step read the real files and functions (e.g. src/vs/editor/common/model/
   pieceTreeTextBuffer/*, rbTreeBase.ts, textModel.ts, editStack.ts, core/textChange.ts,
   src/vs/editor/contrib/find/*, textModelSearch.ts, replacePattern.ts, viewModel/*, injected text).
   Every subagent brief names the VS Code files to read; every report cites the files and functions mirrored
   and says plainly which bodies were only skimmed.
3. The ONLY two allowed differences from VS Code:
   a) our docx block/paragraph index instead of VS Code's line index (block counts instead of line-feed counts);
   b) a rich-text editor like MS Word (docx formatting, footnotes, pages), not a code editor. For Word
      semantics follow Word; where Word's rule is unknown, read LibreOffice's source (sw/...) and cite it.
4. Windowed / lazy ALL THE WAY DOWN: UI, service AND storage read. Never load the whole document into memory or
   into the page to serve windows from it. If a full read is truly unavoidable, say so up front.
5. Edits are LOCAL: change, re-index and redraw only where the edit happened. Never rescan/redraw/re-read the
   whole document after an edit (VS Code keeps its line index inside the tree metadata; we do the same for blocks).
6. Everything must feel snappy, like VS Code. Speed claims need measurements on the real call path.

## Standing rules

- Notebooks + the editor stay DEV-ONLY (`import.meta.env.DEV` gates in features/home/useHomeNavCards.ts and
  layout/appNavItems.ts) until the user explicitly says to release. Never remove those gates.
- NEVER a Divine Name in any test, sample or demo text.
- Do what was asked. If the asked way seems wrong, say why and ASK; never swap in another design on your own.
- Never state a fact about code/data/speed you did not check or measure; unchecked = "not checked".
- No half jobs: never end with an "open items" list; QA findings (minor ones too) get FIXED.
- Boss mode: you coordinate, each task goes to a subagent, at most 2 subagents at a time. Every brief carries
  this whole file's rules.
- QA: commit first, then a QA subagent (default model; NEVER a "fable" model) on the diff, then fix everything
  it finds and commit the fixes.
- Type check = `npm run type-check` in KitveiHakodesh/vue-frontend (never a bare vue-tsc), only in the QA step.
- Long runs (builds, stress suites, Word/LibreOffice automation, data jobs - sharded when large) run in GitHub
  Actions, never on the user's PC. "Word opens the saved docx without repair" checks run in GH Actions.
- Submodules: commit inside FastDocView, push it, then commit + push the new pin in the parent right away.
  Merged pins must be on FastDocView master.
- Commits: `User-facing: none` while notebooks are dev-only; FastDocView's own CLAUDE.md applies there.
- After pushing master, dispatch branch-check.yml and report the result.
- UI: every window alike (useHostWindow(), Teleport to hostWindow.document.body, never global window/document);
  i18n he + en; every shortcut in shortcutRegistry.ts (scope docEditing) so it shows in Settings; reuse existing
  UI first (props/slots); professional Word/Office look.
- Files beside the app only (AppFileLocator); no new disk caches or whole documents in memory without asking.
- Replies to the user: English only, short, first line = the answer, full information in few words.

## What exists (master)

- Editing in the continuous and Pages views (local relayout), caret kept across redraws, "cannot edit here"
  toast, selection toolbar off in the editor, Word-style formatting bar (B/I/U, colors, styles, Ctrl+B/I/U,
  Ctrl+Alt+0-3, Ctrl+Shift+N), cut/paste in our context menu, tab title "מחברת - <name>", notebook icon in the
  catalog, reload restores the notebook, notebooks in recents + address-bar history.
- Spell checking: Windows ISpellChecker COM in Core (WebView2 can't do Hebrew); suggestions in our menu; CSS
  Custom Highlight API; visible rows only, debounced.
- Perf (50k paragraphs): key 1.8-3.8 ms, Enter 3.7, join 3.3, undo ~3, paste 1 MB 40-65 ms, 10 MB 230-410 ms,
  select-all delete 105-240 ms, save after 10k edits 26-52 ms. NOT reached: select-all bold 220-550 ms (< 150).
- Find & replace (Ctrl+F / Ctrl+H, case, whole word, regex) ported from VS Code; Core search in 2000-block
  steps; visible matches only; Replace All = one edit / one undo step.
- Footnotes (Ctrl+Alt+F, note editor, delete with reference, renumbering, undo/redo, journal, real
  footnotes.xml + w:footnotePr), FastDocView c6df27c0.
- Not tried live yet: find & replace, footnotes, spelling UI, Pages-view editing.

## Known problem to fix first

The service holds the whole docx body in memory for files under 8 MB (DocxLiveBody: one byte[] copied on every
edit) and cannot edit files over 8 MB ("sidecar" mode). This breaks the dogma. Fix: VS Code's piece tree over
our windowed on-disk index.

## Tasks, in order

1. Piece tree edit layer: FastDocView branch `piece-tree` (161fb942, WIP, does NOT build). Follow
   docs/PIECE-TREE-DESIGN.md "Status / next step":
   a) DocxPieceTree.RedBlack.cs = 1:1 port of rbTreeBase.ts with block-count metadata; random-edit test against
      a plain byte-array model.
   b) DocxLiveBody over the tree (buffer 0 = add buffer; original read in windows via the checkpointed view).
   c) Readers, block metadata, list/heading/note numbering through the tree; NO whole-body rescan (block starts
      per buffer + per-node counts, like lineStarts / lf_left); numbering forward-only.
   d) Remove the sidecar edit refusals and the 8 MB edit limit.
   e) Streaming save writer; journal replay through the tree.
   f) Rebase on FastDocView master.
   g) Before/after in CI (docx-package-save.yml): --edit-stress (50k) and --edit-stress-file (12 MB sample):
      key, Enter, join, paste 1/10 MB, select-all bold, save, open, process memory. QA, merge, pin, push.
2. Footnote leftovers: confirm the CI Word-opens-without-repair step; fix: find/replace over part of a custom
   mark's text, unanchored customMarkFollows regex, useFastDocViewFindReplace.ts ~178 must use
   blockNoteReferences; find 879 ms / Replace All 1.78 s (was 0.5-0.8 s / 1.1 s) - measure and fix.
3. Select-all bold under 150 ms on 50k paragraphs, the VS Code way.
4. Word-ribbon roadmap: every MS Word ribbon button, tab by tab, Home first. Everyday authoring first; page
   setup is everyday (now); print, word count, links, TOC, comments, track changes much later.
   - Home: Clipboard (cut/copy/paste, paste options keep/merge/text only, rich paste from Word and the web
     converted to docx - the browser never pastes by itself, format painter); Font (font, size, grow/shrink,
     change case, clear formatting, B/I/U + underline styles, strikethrough, sub/superscript, highlight, font
     color, Font dialog); Paragraph (bullets, numbering, multilevel, indent -/+, sort, show marks, align
     L/C/R/justify, RTL/LTR, line + paragraph spacing, shading, borders, Paragraph dialog); Styles (gallery,
     pane, modify/new); Editing (go to, select all/similar); keyboard navigation and selection (Ctrl+arrows,
     Home/End, Shift selection, double/triple click).
   - Layout: margins, orientation, size, columns, breaks (page/column/section), line numbers, hyphenation.
   - Insert: page break, blank page, table, pictures, shapes/text box, symbols, equation, header/footer/page
     number, date & time, link, bookmark, cross-reference.
   - Design: themes, style sets, colors/fonts, watermark, page color, page borders.
   - References: endnotes, TOC, captions, citations, index.
   - Review: word count, thesaurus, comments, track changes, compare.
   - View: ruler, navigation pane, zoom, split, side by side. Print / File tab last.
   One ribbon group per subagent: VS Code source for mechanics, Word (or LibreOffice source) for semantics,
   local edits, measured on 50k paragraphs, committed, QA'd, fixed.

Report after each task: what works, numbers, commits, CI result, what was NOT checked, and what the user should
try live.
