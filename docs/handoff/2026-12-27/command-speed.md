# Command speed, continuous view: handoff (2026-12-27)

Task: every small command of the continuous notebook view, its undo and redo, shown as fast as Monaco, on 50,000 paragraphs.
Stopped at the user's word in the middle of part D. Nothing is red that this work caused; what is red is named below.

## Tips (all pushed)
- App `wip/command-speed-3`: this commit. Holds `wip/strip-landing-3` cf607c4e6 (merge f22e9004). FastDocView afab9fc3.
- Scroller `wip/command-speed-3` acbbf90, on 36a82d00 (the Pages view's scroller).
- `wip/command-speed-2` (app 63fb90d6, scroller 3dde1cd) is the older line on master: replaced, do not land it.

## Results, Windows beside Monaco (run 52065956531, app 63fb90d6; sent by the coordinator), ms ours / Monaco
show marks 15.8 / 16.5 (was 110 / 20); heading picked 17.5 / 16.7 (was 51 / 18); bold on a word 27 / 17.7, undo 30.2 / 18.5, redo 25.2 / 18.5
(was 69, 53, 54); indent caret 27.5 / 22.2, undo 26.1 / 15.3; a letter: undo 23.4 / 21.3; over lines 28.7 / 24.8.
`wip/command-speed-3` has NOT run on Windows. Asked of the coordinator on f22e9004: command-speed-flow-start, undo-redraw.

## Done
1. The regression. A jump within about 250 ms of another fill was taken for a fling: 337 rows mounted instead of 67, every redraw went over them.
   Master's scroller has it until the Pages view's scroller lands (36a82d00 repairs it itself; only the tests are ours, dd952fd).
2. a5ef46e: the rows of a real fling go after 600 ms of standing still (385 -> 107). Our own choice, no source app has such rows. Does the job of
   the Layout branch's 61c2d10: one of the two stays (the coordinator tells that session).
3. A, f3cbe63 + 6c74ad2: a jump paints the rows it lands with, then grows by at most 8 rows a frame (longest frame 31 -> 20 ms, Linux).
4. B, 37d3560b: the edit's reply brings the changed blocks that are on the screen (`shownFirst` / `shownEnd` -> `drawn`), the second request is
   gone. FastDocViewOpenDocuments.Editing.cs DrawnSpan, useFastDocViewDocument.ts keepReply, useNotebookDocument.ts applyEdit. The Pages view
   tells no rows yet (after its landing: ours to do). The service's C# tests do not test the new field.
5. 200205e2: a heading's first jump has its own row in the test.

## Why the rest is needed
After a key Chromium brings the service's reply only once the next frame has begun (feature DeferRendererTasksAfterInput; measured on Linux with
it on and off; not switched off in the app, agreed). What waits for the service is shown in the second frame at best; Monaco draws in the first.

## D, begun: the page draws the format itself
- `fastDocViewFormatDrawing.ts`: `drawRunFormat(html, from, to, format)` -> the paragraph's HTML, or null = leave it to the reply. `isSameDrawing`
  compares with equal neighbours joined (Word cuts text into runs nobody sees, the service writes a span for each).
- NOT WIRED: only the test hooks in FastDocViewPage.vue call it.
- Scenario `format-drawing` (run-linux-rig.mjs; FORMAT_DRAWING_SEED, FORMAT_DRAWING_EDITS): with the last rules 6,527 of 11,500 random formats on four
  documents drawn by the page, none otherwise than the service. In notebook-live-plan.mjs; `--format-drawing` was not tried on run-hosted-rig.mjs.
- Left to the service: sizes and fonts (line heights over the paragraph), colour and highlight (light-dark colours: WordHtmlColor.Css, could be ported),
  change case, links, fields, breaks, list labels, paragraphs of several sizes or exact line spacing, a format that reaches the spaces ending a
  paragraph, raising or lowering in a paragraph that ends in spaces, taking a raise away.
- On the last commit the type check and the unit tests were not run.

## Next steps, in order
1. Type check, unit tests; read the Windows runs of f22e9004.
2. Wire D in useFastDocViewEditor.ts applyRunFormat / applyFormatEdit: draw at the key when nothing is queued and the places are known, keep the selection,
   take it back when the edit is refused; when the reply is `isSameDrawing`, change nothing in the page (no flicker). A test that counts the draws.
3. Paragraph formats (alignment, indent with data-tabs, direction) the same way, with their own random test.
4. Undo / redo in the first frame: NO kept HTML (a cache, needs the user's yes). The step keeps the CHANGE, as VS Code's SingleModelEditStackData,
   and D's code draws the inverse. Bring numbers to the coordinator first.
5. Held Enter in the continuous view asks for blocks about 60 times during a hold, the Pages view once (told by the coordinator): look what they are.
6. A heading's first jump (32-36 ms on Linux): decide after Windows numbers; look whether VS Code asks ahead in its outline or explorer.

## Red, not from this work
undo-redraw on Linux: 5 checks in the Pages view, all mouse drags right after an undo (4 fail at mousedown). The same 5 on cf607c4e6 untouched. Cause not looked into.

## Sources read (VS Code main dc8a5bd)
view.ts _scheduleRender, _onRenderScheduled; viewLayer.ts ViewLayerRenderer.render, _finishRendering; textModel.ts _applyUndoRedoEdits, _doApplyEdits;
editStack.ts SingleModelEditStackData; textModelTokens.ts DefaultBackgroundTokenizer. FastDocView: WordRunFormatting.ToCss, DocxBlockHtmlRenderer.RenderRun.
LibreOffice was not read: nothing here changes what a command does.

## Traps
- "20 ms" for heading picked held only while its blocks were in the page's cache (800 blocks).
- A wheel sends a scrollend at every notch: trimming there mounted 17,437 rows instead of 1,538.
- Scroller e2e: SCROLLER_BROWSER=/opt/pw-browsers/chromium. Its node_modules must be moved away for the app's type check (two copies of Vue).
- `--built` after a failed build runs the OLD page. Two --disable-features on one command line: only the last counts.
- Linux times are a guide only, and useless when two scenarios run side by side.
