# Replace All by expressions: state, 2026-12-26 (nothing pushed)
(The first sections are the state at the handoff: the 2 s limit, `tooSlow` and what is listed there as left are gone since; the last sections hold now.)
Tips, branch replace-all-1: FastDocView (fdv-replace) 06bf686b; app (app-replace) f6808c170, pinned to it. Both build as far as listed under Tests.

Done
- "words": DocxScriptExpression.Translate gives a Landmark (text every match holds, not at the start); DocxTextFind.cs Searcher looks for it first, tries only places that reach it.
  Cause: .NET interprets expressions in the AOT service; V8 makes machine code (irregexp source NOT opened; its speed was measured).
- HIGH: useVsCodeFind.ts replaceAllPlain sends offset 0 of the first match's block (start.offset in the selection's first block), so list and Replace All read the same text.
- MEDIUM: cases pageOnly (`\p{Script=Hebrew}`) and lineEnd (`\n`) in e2e-hosted/replace-speed-cases.mjs. NOT run yet, so not timed.
- LOWS: findReplace.leftOut new texts; new findReplace.tooSlow ("This expression takes too long to search.") in VsCodeFindBar.vue; 3,075,000 matches 19.2 s in NOTES.
- Limits: 3 s a step and 30 s a Replace All are gone; only MatchLimit, 2 s one match (DocxTextFind.cs). A find step ends inside its batch (FindReplace.cs FindPlain, Break).
- Stop: Escape or closing the bar -> useVsCodeFind.ts stopReplace -> fastDocViewStopReplace -> FastDocViewOpenDocuments.CancelOpen (Cancellable) -> DocxParagraphReplacePlain.Stop, refused "Stopped", nothing changed.

Measured (local, loaded machine, one thread, 15.75 M characters of the sample book, one run each; old / new ms)
- `([א-ת]*)שבת([א-ת]*)` 4501 / 192; `(\w+)שבת` 5257 / 135; `(\w+)` 1909 / 2029; `(\w+) (\w+)` 4017 / 2735; `ש(בת)` 110 / 117; V8 for words 186-262.
- `(.*)שבת(.*)דשבת`: old refused as too slow; new 4218; V8 65214 (longest line 1027 ms).
- Random patterns: 112,316 result lines the same old and new; that comparison ENDED EARLY on a pattern over 2 s (both sides at the same place).
- The GitHub speed run beside Monaco has not been run on these tips.

Tests, on the trees committed as these tips
- FastDocView net10 --find-replace: all passed (landmark on random expressions, stop, steps, endless). net48 library builds.
- vitest: vsCodeFind*, useVsCodeFind, fastDocViewRefusals 66 passed; after it only `toReversed` -> `[...].reverse()` in one test, not run again. vue-tsc clean but for the missing zmanim module.
- Service: compiled against stubs only (expected stub errors). Not built for real; no test of its StopId route.
- NOT finished: --undo-range, --sidecar-edits (they passed on the earlier tip e9b77350).

Left
1. Those two modes; branch check; only_find_expression; only_replace_speed with replace_cases all (first time for pageOnly, lineEnd).
2. A live check that Escape stops a long Replace All (only mocks so far); a service check like FastDocViewCancelOpenCheck.
3. QA review of both commits. 4. The two decisions below.

Beside Monaco / LibreOffice
- 2 s of one match: Monaco has none (textModelSearch.ts Searcher.next, findModel.ts _largeReplaceAll), so an expression slower than that works there and is refused here. LibreOffice has one per find
  call: textsearch.cxx RESrchPrepare, setTimeLimit(23*1000), no match, not told. DECIDE: could go too if a find can be stopped like a Replace All.
- Stop: Monaco's Replace All is one synchronous String.replace; no stop in it. Page-only route: V8, as Monaco; cost of handing the texts over not measured.
- Lock: typing waits for the search here; in Monaco too (same synchronous call).
Search without the lock (read, not done): matching runs on copied bytes and needs none; ReadRawBatch/ReadFindBatch, ReplaceRun.Matched/KeepUpTo and Splice do.
  ReplaceRun keeps _tree.Version and Splice checks it: make it a resumable session, lock per step, no whole document in memory. About 120-180 lines in FindReplace.cs, 30 in service and page.
  DECIDE: start over or stop when the text changed meanwhile. The page's edit queue (useNotebookDocument enqueue) must let typing in between steps.
Opened: findModel.ts _largeReplaceAll, _findMatches; textModelSearch.ts _doFindMatchesLineByLine, _doFindMatchesMultiline, Searcher.next; textsearch.cxx RESrchPrepare; findtxt.cxx lcl_CleanStr.

## Decided by the coordinator (2026-12-26), from the user's words: "does Monaco have this limit? if not, why should we?"
- The 2 s of one match goes too, for Find and Replace All. .NET's Regex cannot be cancelled inside a match, only timed out, so: at a time-out look whether a stop was asked,
  otherwise try the same match again with twice the time, without an upper end. Both must then be stoppable (Escape, closing the bar, a new expression typed); a find that is
  still going must not hold up the next one. `findReplace.tooSlow` and what else only served the limit is deleted. If you find a better way in .NET's source, propose it.
- The lock stays held during a Replace All: Monaco's is one synchronous call and typing waits there as well. No resumable session is built.
- At a merge of notebook-live.yml with `wip/ci-speed`: take ci-speed's file; add to SCENARIOS in e2e-hosted/notebook-live-plan.mjs `'find-expression': { rig: '--find-expression', minutes: 12 }`
  and carry `replace_cases` / `--cases` and the 40-minute limit. The coordinator says when to merge.
- `wip/text-direction` also changes DocxWindowedDocument.FindReplace.cs (its Replace All splits text by direction) and lands on FastDocView master before this; journal version 13 is yours then.

## State after the first piece of the next session (2026-12-27)
- The 2 s limit is gone (FastDocView NOTES.md, "How a match without an end is stopped"): a match is looked for again for twice as long until a stop is asked, and who asked
  does not wait for it. A find step ends for whatever is queued behind it (useNotebookDocument.ts endFindStep). OPEN, fixed next (branch `wip/find-steps`, both repos): a step ended that way
  begins its paragraph anew, so a slow match is never found while the document is asked for something else at least as often as the match takes (scrolling; two windows each at a
  slow find end each other's steps). `FindTooSlow` and `tooSlow` are deleted; the bar says "Searching..." after 1 s.
- Passed here: --undo-range, --sidecar-edits, --find-replace; net48 builds; vitest useVsCodeFind, notebooks, refusals; type-check; the service built for real
  (EnableWindowsTargeting) and `--fastdocview-stop-selftest` run on Linux. In GitHub on 33c732c8e: branch check, find-expression.
- Not run: the two new live checks of find-expression-scenario.mjs (a match without an end).
- Replace All beside Monaco, run 52013261308, ms shown (ours / Monaco): plain 400-485 / 591-661, keepCase 432-506 / 526-543, regex 433-504 / 575-598, groups 478-513 / 539-564,
  words 534-550 / 764-772. SLOWER: pageOnly 3487-3828 / 858-888, lineEnd 2779-3240 / 581-627. Undo and redo are faster in every case.

## A, the matcher and replaceEach (2026-12-27)
- `\p{...}`: vsCodeFind.ts propertiesOf asks the page's engine which characters it is and sends them with the expression; the service reads it (case "property" of the speed test).
  "pageOnly" is now an expression that stays the page's: a group inside a repeated part.
- A slow match: place by place, one long look at a time in a search. Changes at known places: one pass when one block in eight or more is changed.
- A race fixed (FastDocView e1396564): a stopped thread gave a pooled array back twice. FastDocView 506c8ca3 and 3b3f701b have it: not to be landed.
- Next, its own piece: line ends in the service (B), with the coordinator's five conditions; the speed cases for `\n+` and for a match over a paragraph's end.
- Proven in the log of run 52013261308 (lineEnd, round 3): after the edit the page's route fetches the whole text again, about 62 steps of 430 KB, while the pages are drawn.

## Ready to land without line ends (2026-12-27)
- QA review of the whole diff: nine findings, all fixed, with tests for those that can be tested. Master merged in both repositories.
- Replace All beside Monaco, run 52019751176, ms shown (ours / Monaco): plain 440-527 / 561-605, keepCase 428-477 / 523-537, regex 430-480 / 579-588, groups 475-519 / 539-603,
  words 493-584 / 747-784, property 500-566 / 862-1189. The page's own route, still slower: pageOnly 2724-3464 / 553-602, lineEnd 2791-3119 / 575-590.
- Next: B, line ends in the service.
- A replace always finishes (VS Code, LibreOffice): closing the bar, the tab or the app waits for it, and asks after a second. What the user notices, each with its source: vue-frontend/src/features/fast-doc-view/NOTES.md, "Replace and Replace All".
