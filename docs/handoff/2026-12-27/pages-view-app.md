# The app side of the Pages view landing (branch wip/strip-landing-3), state 2026-12-27

What it is: Kitvei HaKodesh's part of the Pages view work (page strip, held Enter, caret and selection on pages), with app master
f4e3b507d merged in. It lands on app master together with FastDocView `wip/golden-read` and the scroller.

## Tips
- App on GitHub: cf607c4e6. On top, local only until pushed: 380cce1ca (/home/user/work/app-strip2, branch strip-landing-3).
- FastDocView afab9fc3 (wip/golden-read, master 3bd3d219 in it). On top, local only until pushed: ff0767e0, one commit, in the clone
  /home/user/work/app-strip2/KitveiHakodesh/FastDocView, branch before-page-filled. 380cce1ca pins ff0767e0: PUSH IT FIRST.
- vue-windowed-scroller 36a82d00 (scroller master is in it). Every other submodule: app master's pin.

## The open point: settled by 380cce1ca + ff0767e0, not reviewed, not run on Windows
- Fault (red on cf607c4e6): master's `readUntoldSelection` ran in `pageFilled` and counted on the replaced page still standing. The Pages
  view now draws into the standing page (pagedView.ts buildPage, `again`), so what the user selected in a changed block was gone.
- Red check: `run-linux-rig.mjs undo-redraw`, on cf607c4e6 59 passed, 5 failed, all in the Pages view: "a mouse drag along its line" and "up into the
  line above", each "the row is drawn again" and "..., the selection not told"; "two undos and a mouse drag to a paragraph the second undo changes".
- Fix, FastDocView: new option `onBeforePageFilled?: () => void`, called in pagedView.ts buildPage's `fill`, right after
  `if (!isWanted()) return` and before anything is taken out: `if (!isThumbnail) this.onBeforePageFilled()`. No layout change.
- Fix, app: PagedViewHost.vue and FastDocViewPagedView.vue pass `beforePageFilled` on; FastDocViewPage.vue gives it
  `editor?.readUntoldSelection`; the old call in useFastDocViewPagedEditing.ts `pageFilled` is deleted.
- With both: undo-redraw 64 passed, 0 failed; vue-tsc app 0 errors; the two useFastDocViewPagedEditing test files 20 passed.
- Known app that does so: VS Code, a press and each move of the mouse are the cursor's in the event itself (mouseHandler.ts; cited in master's
  comment at `readUntoldSelection`, not opened by me).

## What ran on cf607c4e6 (Linux, local)
| Check | Result |
| --- | --- |
| vue-tsc app and node; service host and page build | clean |
| vitest, whole | 2303 passed, 1 skipped (exit code not kept) |
| held-enter | 7 passed, 3 not checked (no Monaco here) |
| page-edge / view-switch / find-expression | 1 / 2 / 10 passed |
| file-editing | 29 passed, 1 not checked (the app's own window) |
| undo-redraw | 59 passed, 5 failed (above) |
| notebook | NOT finished (cut off by the usage limit); on the older aa49d771 it had 64 passed, 3 not checked |
Not run on 380cce1ca: whole vitest, notebook, held-enter, view-switch, page-edge, file-editing, find-expression, vue-tsc node.
Not run at all on either: the live test on Windows (notebook-live.yml), docx-package-save.yml.

## Next steps, in order
1. FastDocView wip/golden-read has moved on to 0e527117: cherry-pick ff0767e0 onto it (merges without conflict), push, pin the new tip in the app, then push
   the app (380cce1ca and that pin) to wip/strip-landing-3. (0e527117 over afab9fc3: checks, a script and notes only.)
2. Review both commits (each a few lines).
3. On that app tip: whole vitest, then the live runs on Linux listed above; then once the whole live test on Windows, held Enter beside Monaco in it.
4. Land in this order: scroller, FastDocView, app; pins on the submodules' masters.
5. Held Enter, open: in the continuous view about 60 asks for blocks during the hold against 1 in the Pages view (why: not looked into). In the Pages
   view the worst press was 120 and 129 ms in two busy local runs on 2f8acbb8, 28 in another; on cf607c4e6 94 (median 23, continuous view 15): compare on GitHub.
6. `facesLoaded` (FastDocView pagedMeasurer.ts) walks all fonts at each heightKey, about 1.5 ms a press on b8803b3d: was passed on, not checked whether done.

## Traps
- Clean text merges hide type errors: vue-tsc for app and node after every merge. Look at all pins before a merge commit.
- `run-linux-rig.mjs ... --only` that leaves out a scenario's first check fails with "holdRows of undefined": no notebook is open then.
- find-expression is sensitive to a loaded machine (3 failures while vitest ran beside it, none alone). One failure before master 144197e26, "not
  searched on after the edit", was never explained; it did not come back.
- The rig can end with exit 1 and ENOTEMPTY when it deletes its folder, with every check passed: read the PASS / FAIL lines.
- keepCaret (useFastDocViewEditor.ts): master's `dragPointer && keptSelection` line stands before our `keepVirtual`; keep that order.
- FastDocView `text-direction-time-base` (18822bce, local only) was for timing; never to land, may be lost.
