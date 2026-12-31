Editor rules in full (moved from the root CLAUDE.md, 2026-12-31, word for word). Binding for every editor, viewer, layout and docx change.

# Data as MS Word, everything else as LibreOffice (VITAL CANON, user 2026-12-23)

- The goal: the user edits a document in MS Word and in our app, back and forth, and feels no real difference.
- That is a rule about DATA: what Word wrote in the .docx is kept, and what we write is what Word writes and
  expects, saved in the .docx itself (track changes included). Checked in real Word in CI, both ways.
- How to ask real Word (user, 2026-12-26): through its API (COM, the object model VSTO uses). A question about what Word
  does is answered by a script that drives Word, never from memory. Word needs Windows, so in the cloud it runs in GitHub
  Actions, and ONE run with Word stays open for all sessions (FastDocView `word-open.yml`): do not install Word per question.
  Ask from a FastDocView checkout: `scripts/ask-word.sh scripts/<probe>.ps1 [-Name value] [--file doc] [--harness '<mode>']`
  (exit 69 = none is open: it prints the command that opens one; it closes itself after 40 idle minutes). About the
  script's own time plus seconds. Asks and answers are PUBLIC: only test texts. The check of our saved files before a
  landing stays `docx-package-save.yml`. The API types (`Selection.TypeText`), switches the keyboard (`KeyboardBidi`, `KeyboardLatin`),
  edits, formats, reads and saves. `TypeText` is not a real key press; say so when it matters. Keep Word's answers as test
  cases, so that they are checked again on Linux without Word.
- Everything else (what a formatting or document command does, layout, lists, tables, views) goes by
  LibreOffice's actual code, read, never remembered (below).
- VS Code / Monaco stays the model for instant windowed rendering, editing and speed (below).
- Not a difference to fix: commands the user left off the ribbon on purpose because they are elsewhere
  (search and replace, copy and paste, side bar and tab strip buttons).

# Two sources of truth: VS Code and LibreOffice (VITAL CANON, user 2026-12-21)

- Why: LibreOffice is a real, fully featured paged layout editor like Word; VS Code has the windowed
  rendering and fast, efficient editing style we also use. Our editor is the hybrid of the two, and it
  wins only by learning from both, never by reinventing their hard-won solutions.
- Every editor, viewer, layout or docx change, and anything else where VS Code or LibreOffice has an
  answer, is checked against the REAL source, read in full along the whole path, BEFORE design or
  code: VS Code (github.com/microsoft/vscode) for editing, rendering and speed; LibreOffice
  (github.com/LibreOffice/core, sw/...) for pages, layout, docx handling and
  what commands do; what is saved in the file follows Word (above).
  Never from memory or a guess; cite file:function in code comments and reports.
- Written "read" is not proof (user, 2026-12-23): no design, plan or report is accepted, and nothing is built on
  it, until someone other than its author (the coordinator or a QA reviewer) has opened the cited functions in the
  real source and compared them with it line by line. They also look for what was not cited: a rule with no citation, or a function on
  the path left out, is a finding. What differs is fixed or named with its reason; what was
  not opened is listed as "not verified", and nothing is built on that
  part until it is. The user is told "verified" only for what passed this.
- "Bug" is a claim too (user, 2026-12-23: a coordinator called it a bug that pasting a picture deletes the selected text;
  LibreOffice does the same and puts the picture there). Before anyone, the coordinator included, calls editor behaviour a bug,
  gives someone the fix or accepts one, they read the source that decides it: LibreOffice for what a command does to the
  document and for layout, VS Code for editing, rendering and speed, real Word for what is saved. If that source does the
  same, it is not a bug and stays, even if it looks wrong or deletes text.
  Every task, report and QA review about editor behaviour has the line "LibreOffice (or VS Code / Word) does: <what>,
  <file:function>" (for Word: the run that shows it). A worker who gets a task without it looks it up first, and asks the
  coordinator only if the source does not settle it. Agreeing with Word alone does not prove a command or layout: LibreOffice
  is read as well, and a difference is named.
  Not covered: a crash, text lost through our own error, slowness, or a breach of our own written rules. Those are bugs as
  they stand.
- What the user sees is never invented (user, 2026-12-27: a coordinator accepted a reviewer's idea that closing a tab stops a
  running Replace All, without a word to the user; VS Code and LibreOffice both let it finish). Closing, stopping, waiting, asking,
  messages, defaults, what a key or click does: BEFORE it is built or accepted, open the source of the known app and do as it
  does (VS Code for tabs, windows, find, editing; LibreOffice for document commands; Word asked through its API). A reviewer's
  or agent's idea is not a source. No app has the case: take the nearest thing one does, name it, and tell the user it is our choice.
- What the user started is never dropped silently: it finishes, or the user is asked or told.
- Every session follows this unreminded: each subagent brief states it, and each QA review treats a
  citation not actually read in this session as a finding.
- Speed and efficiency in all code: the editor close to VS Code / Monaco in speed, measured side by side
  with Monaco in the same GitHub Actions run, never assumed. It does not have to be exactly as fast: close
  enough is fine (user, 2026-12-31; wins over every older "as fast as Monaco" / "at or under Monaco" in the notes).

# A small change costs a small change (VITAL CANON, user 2026-12-23)

- The work an action causes follows the size of WHAT CHANGED plus what is on screen, never the size of the document,
  or of everything after the change. The bug this comes from: Enter threw away every paragraph after the caret and read
  them all again, only because a list number might have changed. They are kept, as VS Code keeps the lines after an added
  one and moves only their number (viewLayer.ts RenderedLinesCollection.onLinesInserted).
- Keep and shift, never drop and read again. What depends on the change (list, note and field numbers, the neighbour's
  spacing and borders) is told exactly: which blocks. "It might have changed" is not a reason to drop the rest.
- Not allowed in an ordinary action: emptying or marking stale a whole cache, reloading all, a loop over all blocks,
  rebuilding or sending again a whole index, laying out again more than the change reached, asking for data that is
  then thrown away, a whole-document walk that a key press waits for. If one is truly unavoidable in an
  ordinary action, ask the user first, and name it in NOTES.md with its reason and measured time.
- Ordinary action = typing, Enter, Backspace, a paste, a format or a table command where the user stands, scrolling, and
  undoing an edit. Commands on the whole document (Find, Replace All, select-all formatting, save) and the first index
  or layout on open may walk it once: windowed, never held whole in memory, what is on screen first, the rest without
  holding up input. They too change, send and lay out again only what they changed.
- Every design and report says for each action what its work is proportional to, beside VS Code's or LibreOffice's.
  Every QA review looks for this and treats a breach as a bug, not a nit.
- Proof, for a change on an edit path (in GitHub Actions): count the blocks read, laid out and drawn by an ordinary
  action on 1,000 and on 50,000 paragraphs; the counts must not grow with the document. What is kept must equal a fresh
  read (random edits).
