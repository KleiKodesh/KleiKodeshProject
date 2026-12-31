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
   b) a rich-text editor like MS Word (docx formatting, footnotes, pages), not a code editor. What is
      in the file follows Word; everything else follows LibreOffice's source (sw/...), read and cited (dogma 11).
4. Windowed / lazy ALL THE WAY DOWN: UI, service AND storage read. Never load the whole document into memory or
   into the page to serve windows from it. If a full read is truly unavoidable, say so up front.
5. Edits are LOCAL: change, re-index and redraw only where the edit happened. Never rescan/redraw/re-read the
   whole document after an edit (VS Code keeps its line index inside the tree metadata; we do the same for blocks).
6. Everything must feel snappy, like VS Code. Speed claims need measurements on the real call path.
   Any felt slowness is a breaking bug, never a "known limit" (user, 2026-12-16).
   It does not have to be exactly as fast as Monaco: close enough is fine (user, 2026-12-31).
7. "Like VS Code" means analyzing its source in depth (user, 2026-12-17): the whole call path from the key press to the
   paint, each VS Code function next to ours, every difference named with its reason. A glance and "I understand" is not it.
8. No hacks (user, 2026-12-17): good, solid code. Where the result is not up to par, research more. When VS Code's source has no
   solution, look for it in LibreOffice's source the same way (file and function read, not remembered).
9. CANON (user, 2026-12-20): ALWAYS check the source code - VS Code's, and LibreOffice's whenever relevant (pages, layout,
   what formatting and document commands do, anything VS Code has no answer for) - BEFORE any design or code change, never after it and never
   from memory. Read the real files in full (not skimmed) along the whole path the change touches, and write the
   side-by-side table (their function next to ours, each difference with its reason) into the NOTES.md of the area
   changed. A change, a subagent brief or a report without that reading is not done. On the path the change touches
   nothing is skimmed; skimming (named as such, dogma 2) is only for code off that path.
10. CANON (user, 2026-12-20), part of difference 3b: docx fidelity with MS Word, BOTH ways, for every FastDocView / notebook (booknotes) editing
   feature. (a) What we write shows the same in MS Word: only standard OOXML (ECMA-376, Word's behaviour per [MS-OI29500]),
   schema element order kept, every part / attribute / child we did not edit copied unchanged (inside an edited part, elements we did not edit kept as written); Word opens it without
   repair. (b) What Word writes we read in full, show by LibreOffice's rules (dogma 11), and keep on save everything Word wrote, including the parts we do not show or support. Each feature: a CI check against the
   ECMA-376 schema, a read-back of the saved values (LibreOffice headless), harness tests on docx files saved by Word, and
   the "Word opens without repair" check in real MS Word. Word runs in GitHub Actions (windows runner, installed by the
   Office Deployment Tool, not activated: no license is needed to drive it by COM; see docx-package-save.yml), so every
   feature IS checked in Word; "not checked in Word" only for a step that truly could not run. A LibreOffice read-back is not proof of Word fidelity; where they differ, Word wins (3b).
   Applies to existing features too: auditing them is a queued task (handoff, task 9).
11. CANON (user, 2026-12-23): DATA AS MS WORD, EVERYTHING ELSE AS LIBREOFFICE. The user edits the same document in Word and
    in our app, back and forth, and feels no real difference. That is a rule about data: what Word wrote is kept, what we
    write is what Word writes and expects, in the .docx itself (track changes included; dogma 10 is how it is checked).
    Everything else (what a formatting or document command does, layout, lists, tables, views) goes by LibreOffice's actual code, read and
    cited. VS Code / Monaco stays the model for instant windowed rendering, editing and speed (dogma 1, 4-6).

12. CANON (user, 2026-12-23): THE SOURCE CHECK IS DONE TWICE. The author reads LibreOffice's / VS Code's source before designing;
    then someone else (the coordinator or a QA reviewer) opens the cited functions and compares, BEFORE the design is accepted
    or code is built on it. An author's "read" is not proof. They also look for what
    was not cited: a rule with no citation, or a function on the path left out, is a finding. Differences are fixed or named; the rest is
    "not verified" and not built on until it is.
13. CANON (user, 2026-12-23): A SMALL CHANGE COSTS A SMALL CHANGE. An action's work follows what changed plus what is on
    screen, never the document's size (whole-document commands and the first open: see there): keep and shift, never drop
    and read again; the service tells exactly which blocks a change reaches (list, note and field numbers, the neighbour).
    A breach found in existing code is fixed, never copied. Rules and proof: root CLAUDE.md, "A small change costs a small
    change".
14. CANON (user, 2026-12-23): "BUG" IS A CLAIM. Before anyone, the coordinator included, calls editor behaviour a bug, gives
    someone the fix or accepts one, they read the source that decides it: LibreOffice for what a command does to the document
    and for layout, VS Code for editing, rendering and speed, real Word for what is saved. If that source does the same, it is
    not a bug and stays. The line every task, report and QA review needs, and what is not covered: root CLAUDE.md, "Two sources
    of truth".

## Standing rules

- Notebooks + the editor stay DEV-ONLY (`import.meta.env.DEV` gates in features/home/useHomeNavCards.ts and
  layout/appNavItems.ts) until the user explicitly says to release. Never remove those gates.
- Editing is for .docx ONLY, for good (user, 2026-12-15): never build or suggest editing of any other file type
  (.doc, .odt, .rtf, .txt...). Those show the regular fast doc view toolbar, never the editing ribbon. Their edit
  toggle still shows: it offers to convert the file to .docx, the user picks where to save it, and is warned that
  the conversion may lose some formatting. For the meantime the conversion runs through the MS Word API, and its
  progress is shown to the user just like the PDF conversion progress (reuse that UI). The new .docx opens in the same tab,
  ready to edit; the original is never changed.
- A .docx has a read / edit toggle, remembered per file: by the tab (tab switch, session restore) and by the "remember last
  position" setting. AutoSave is a switch in the ribbon, off by default; with it off unsaved edits get every protection the
  PDF page gives (close, quit and reload prompts, recovery after a crash).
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
- Icons: use MS Office icons for now, ahead of existing app icons (user, 2026-12-13).
- Files beside the app only (AppFileLocator); no new disk caches or whole documents in memory without asking.
- Replies to the user: English only, short, first line = the answer, full information in few words.

## Autonomy and live testing (user, 2026-12-13)

- Develop CONTINUOUSLY without the user's input: finish a task, report briefly, start the next one in the
  queue below. Do not stop to ask for approval of ordinary steps (commit, push master, CI runs, next task).
  Ask only where this brief says to ask (a design that departs from the dogma or from what was asked).
- Test LIVE yourself in GitHub Actions, never hand testing to the user. First task before anything else:
  a workflow (windows-latest) that builds the Core/service and the vue-frontend, starts the service and the
  page, opens a notebook in editing mode and drives it with Playwright: typing, Enter, Backspace, paste,
  undo/redo, formatting, find & replace, footnotes, spelling, Pages view - in both views. It asserts the
  result (text in the page AND in the saved docx, Word opening it without repair) and measures keydown-to-paint,
  Pages relayout, spelling cost, pipe round trip. It prints key results and the page console into the log and
  uploads screenshots/traces as artifacts. Every new feature adds its own live test there, and is "done" only
  when that test passes in CI.

- Never get stuck on one feature or check. If something can't be done or tested in CI (e.g. spelling needs a
  Hebrew dictionary the runner may lack - spelling is low priority), note it in one line in the report and
  move on to what CAN be done. Come back to it later only if it becomes possible.

## What exists (master)

- Editing in the continuous and Pages views (local relayout), caret kept across redraws, "cannot edit here"
  toast, selection toolbar off in the editor, Word-style formatting bar (B/I/U, colors, styles, Ctrl+B/I/U,
  Ctrl+Alt+0-3, Ctrl+Shift+N), cut/paste in our context menu, tab title "מחברת - <name>", notebook icon in the
  catalog, reload restores the notebook, notebooks in recents + address-bar history.
- Spell checking: Windows ISpellChecker COM in Core (WebView2 can't do Hebrew); suggestions in our menu; CSS
  Custom Highlight API; visible rows only, debounced.
- Perf (50k paragraphs): key 1.8-3.8 ms, Enter 3.7, join 3.3, undo ~3, paste 1 MB 40-65 ms, 10 MB 230-410 ms,
  select-all delete 105-240 ms, save after 10k edits 26-52 ms. NOT reached: select-all bold 220-550 ms (< 150).
- Find & replace (Ctrl+F / Ctrl+H) is VS Code's exactly, its syntax and results (user 2026-12-16): vsCodeFind.ts (port of
  its search and replacePattern), useVsCodeFind.ts (findModel), VsCodeFindBar.vue. The page matches with JavaScript RegExp;
  the service hands over texts in bounded steps (fastDocViewFindTexts) and makes one edit, one undo step (replaceEach).
  A line = a paragraph. Passed over: matches across a note mark or between a paragraph and a table. An expression that can
  cross lines holds the whole text while it matches. The app's own syntax (useFastDocViewFindReplace.ts) stays only for a
  notebook opened from a search result.
- Footnotes (Ctrl+Alt+F, typed where they stand, delete with reference, renumbering, undo/redo, journal, real
  footnotes.xml + w:footnotePr), FastDocView c6df27c0.
- Not tried live yet: find & replace, footnotes, spelling UI, Pages-view editing.

## Known problem to fix first

The service holds the whole docx body in memory for files under 8 MB (DocxLiveBody: one byte[] copied on every
edit) and cannot edit files over 8 MB ("sidecar" mode). This breaks the dogma. Fix: VS Code's piece tree over
our windowed on-disk index.

## Tasks, in order

0. The live-test workflow above; run it on master and try find & replace, footnotes, spelling and Pages-view
   editing in it - fix what fails.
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
   setup is everyday (now); print, word count, links, TOC, comments much later; track changes now (user, 2026-12-23).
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

Report after each task: what works, numbers, commits, CI result (incl. the live test), what was NOT checked.
Then continue with the next task without waiting.
