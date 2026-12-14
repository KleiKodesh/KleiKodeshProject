# Notebook editor - handoff from the cloud session to the local laptop (2026-12-14)

Read KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md first; its DOGMA and rules stand. Key rules, restated:
- Match VS Code in everything; read its ACTUAL source (github.com/microsoft/vscode main), never from memory;
  cite files/functions. Only two differences: docx block index instead of lines; a rich-text Word-like editor
  (Word semantics; unknown -> LibreOffice source sw/..., cited).
- Windowed / lazy ALL THE WAY DOWN (UI, service, storage read); edits local; no caches or whole documents in
  memory without asking. Claim only what was checked or measured; unchecked = "not checked".
- Never a Divine Name in any test/sample text. DEV gates stay. useHostWindow, i18n he+en, shortcuts in
  shortcutRegistry.ts. MS Office icons.
- Long runs (builds, stress suites, Word/LibreOffice automation, data jobs - sharded when large) in GitHub
  Actions, never on the PC.
- QA subagent (default model, never "fable") on each diff; fix every finding. At most 2 subagents at a time.
- Commit lines: `User-facing: none` while notebooks are dev-only. For a change users notice:
  `User-facing: new|improved|fixed - <Area>: <sentence>` + `User-facing-he: <Hebrew>`, Area from
  .github/scripts/release-glossary.txt.
- Local main folder: commit own files only (`git commit -o <paths>`) on master, beside others' uncommitted
  edits (own hunks only: patch + `git apply --cached`). For the submodule pin use
  `git add KitveiHakodesh/FastDocView` + `git diff --cached` (NOT -o: it reads the worktree).
- Submodules: every FastDocView commit is pushed to its master, then the new pin is committed + pushed in the
  parent right away; pins move only forward (`git merge-base --is-ancestor old new`). After every pull and before
  a local build run `git submodule status`; fast-forward a clean `+` folder behind its pin
  (`git -C <path> merge --ff-only <pin>`); never move one backward or touch one with uncommitted changes.
- This notebook work pushes master (the user asked for it in the brief), then dispatches branch-check.yml and
  reports its result.
- Work continuously: finish a task, report briefly, start the next one without waiting. Never get stuck: a step
  that fails or can't be done gets one line in the report, is fixed or re-run (name the workflow/inputs), and
  work goes on. No half jobs; no "open items" endings.
- End each report with one line: what is pushed / unpushed and the CI state (the local form of the archive line).

## State at handoff

master b49034b32, FastDocView pinned at f9275887 (FastDocView master tip). Everything is pushed; no WIP branches.

Done (CI-verified unless noted):
- Task 0 live-test workflow (notebook-live) and ~12 QA rounds of notebook fixes.
- Task 1 piece tree merged into FastDocView master (d1f31d51): windowed edits, >8 MB files editable, journal,
  atomic save. 50k paragraphs CI: key ~1.2 ms, join ~0.7 ms.
- Task 2 footnote leftovers (Word opens saved footnotes without repair; custom marks in find/replace).
- Task 3 select-all bold: local A/B median 129 -> 43 ms; CI 60-103 ms (goal < 150).
- Tahoma line height (old .doc harness failure) fixed; fonts-on fidelity run passed.

## Open work, in order

1. Pages: every key local after Enter (keysViaModel == 0). notebook-live asserts it, so master's live test is
   red until fixed. Last: 3a20d9b9d 0/3, d622be241 1/3; b49034b32 runs 49294997937 / 49295002922 /
   49295008919 were still running at handoff - read them first ("] FAIL", "RESULT pages.afterEnter.keysViaModel",
   "fast scrolling"). If one fails, read its edit-trail lines before "pages after Enter": the "key via the model"
   reason ("lost typing" = a redraw path replaced the copy, e.g. the typing-layout relayout or the kept page filled
   again in place, not yet covered by adoptTypedCopy; "after a mark" / "not drawn" alike). Keep a try only if
   3/3 pass incl. the caret-position check. Mirror VS Code viewLayer.ts (_finishRenderingInvalidLines,
   onLinesChanged keeps the line DOM). branch-check has not run on 3a20d9b9d..b49034b32.
2. Task 4, Home > Clipboard group (committed: FastDocView dae3f0d5 + f9275887, parent 9179bfff + 059bcb584):
   - Read notebook-live runs 49291325705 / 49291329493 / 49291333342 (new clipboard live checks) and fix failures.
   - QA subagent on parent 059bcb584 and FastDocView f9275887 (and dae3f0d5); fix every finding.
   - Rich paste is slow: 1 MB 482 ms, 10 MB 2.7 s (plain 162 / 387 ms). Format each new paragraph in one pass
     (FormatPastedLocked in DocxWindowedDocument.Editing.cs), and find why paste (plain too) logs a "whole rescan"
     - that breaks the local-edits rule.
   - Not checked: Word opens the saved file (the live check skips without Word on the runner - make it run in
     docx-package-save), the painter's copy point for a selection (LibreOffice: last character; we take the
     first), pasting our own copy as rich HTML, the Pages view. Word's paste-option definitions were from memory.
3. Then the rest of task 4 (Word ribbon), one group per subagent: Home Font, Paragraph, Styles, Editing,
   keyboard navigation; then Layout, Insert, Design, References, Review, View - per the brief's roadmap.
