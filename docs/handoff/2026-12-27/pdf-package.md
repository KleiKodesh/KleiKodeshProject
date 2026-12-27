# PDF package: nothing the user made in a PDF may be lost (paused 2026-12-27, ~09:50 Jerusalem)

Goal: whatever was made in a PDF (marks, notes, contents entries, page edits, the organizer's pages) is saved, asked about or told
of; never dropped silently. Checked by live scenarios, on Linux while working and on Windows before landing.

## Branches (all pushed; "checked" = on that tip unless said)
- `wip/pdf-nothing-lost-1`: 87aa244c5, plus this file. The package. FROZEN but for repairs; lands after a Windows run and a review of
  its last two code commits (5e9afa526, 87aa244c5), which nobody but their author has read.
- `wip/pdf-nothing-lost-2`: 2a8be30f9, made from 3e70a1486 (so WITHOUT the last two commits of -1: merge -1 into it first; usePdfSave.ts
  will conflict lightly). Further list work: contents rename / comment / description still open count as unsaved (`pdfOpenInputs.ts`); a
  failed blur is always told. Only its own new checks, vitest and the type check ran; the full pdf-unsaved did not.
- `wip/library-banner-row-1`: 2179ce25e. The "no library" banner in a row of its own; master f4e3b507d merged in. Lands after -1.
- `wip/library-banner-row-1-trial`: 68fd5d790. That plus -1 at 3e70a1486, a trial, not for landing: 34 checks pass, 2 red (below).
- `wip/pdf-leave-asks-live`: 19bec7b2c. Only for the Windows run of the Ctrl+T check (green, run 52074911710). Not to land; done with.
- `wip/linux-live-2` 5db6c0c0d (landed on master) and `wip/pdf-save-keeps-1` eb3fa8a92 (contained in -1): done with.
- f1940598b (the organizer's own X) was being put on master by itself: when it is there, merge master into -1, keep -1's newer files.

## Done, and how it was checked (87aa244c5)
Linux: pdf-unsaved 39 of 39; file-editing 29 green, 1 not checked; vitest exit code 0 (2277); type check clean.
Windows: NOT run on this tip. Last run there on 3e70a1486 (run 52069751007): 29 pass, 6 fail, 1 hang; all 7 explained below.
C# of this branch: compiled on Linux before the last master merge, and the organizer's X proven red, then green, on Windows (255dea0b9).
- One queue for all that builds from the document or writes its file (`utils/inTurn.ts`); "Don't save" drops what waits (`giveUp`).
- Each page has a number of its own (`pageIds`) that stays through saves and page edits.
- A save that ends while something was made keeps the document, unsaved; a file that cannot be read again after a save, too.

### The Windows failures of run 52069751007
- 5 "note box / text box never appears" + "a drawing is still unsaved...: timed out waiting for it being built": the F6 check's fault. It set the
  page to 320x240 over Playwright's connection and took it back over another CDP session, which does nothing (reproduced with
  `viewport: null` on Linux). Now one connection does both (`inSizes`), and the check is last. Cure not seen on Windows yet.
- Hang "the organizer closed while it writes": the check calls `popup.close()` itself on a dirty organizer; the browser then asks "leave?"
  and both windows stand still. No user path to it found (X: AppViewerPopup.cs FormClosing; the app's own close: openDetachedWindow.ts,
  guarded). `useAskBeforeClose.ts` no longer lets the browser ask inside the app. Red on Linux before, green now; Windows not run.

### The reviewer's findings on 3e70a1486 (each red first, unless said)
1. Delete, save, crop, Undo lost the page: cured. Undo reopens the file only while the document the delete made is shown and the file was
   not written since (`pagesWritten`); else the pages are built into the document as it is. Later edits stay, the bar stays. Our choice, to be told to the user:
   in PDF.js any page edit needs a selection, which ends the bar (#selectPage -> #dismissUndo); here crop, pictures and OCR need none.
2. OCR over a save with other pages was one page off: cured, it stops at the write and reads on at the new places (usePdfOcrTextLayer.test.ts).
3. An edit already built opened after "Don't save": cured (`isGivenUp` goes with every piece of work).
4. "Don't save" did not wait for the organizer's write: cured (`writeWhole`).
5. "Save failed" told when given up, and an unhandled rejection: cured, no check of its own.
6. `nextPageIds` left set while a superseded opening waits: cured, no check of its own.
7. `pageCarrier` is one pass (5,000 pages x 100 undo steps in a test). The contents list after Undo was worse than reported: a chapter came
   back in two, one half leading nowhere. Cured by `pdfOutlineMerge.ts`, for cut and paste too.

## Next steps, in order
1. Review 5e9afa526 and 87aa244c5; run pdf-unsaved + file-editing on Windows and the branch check on -1's tip; land -1.
2. Merge -1 into -2; full pdf-unsaved on Linux; go on with the list, each check red first, each in its own commit:
   - Small ones of the save branch's review: (7) a draft left behind after Save As: looks cured by the usePdfDraft change, to be checked;
     (9) PdfReaderPage `savedAsPath` is never cleared (save as B, then C, back to B); (10) the file given back what it held is one byte longer
     after an appended save (usePdfSave `heldBefore`), and a signed range is not looked at.
   - The list of 13 (read on 412b21916). Done: 1 organizer's changes lost at a viewer save; 2 open note box / typed text not unsaved; 3 other
     open inputs (on -2); 4 OCR thrown away at a save; 5 Ctrl+S and Save As during a save; 10 failed blur (on -2); 13 "done" told over a failure. Left:
   - 6: compress: "put the originals back" / "keep" that fails for a file is only logged: PdfCompressDialog.vue:34, usePdfCompress.ts:131,139.
   - 7: PdfReaderView.vue "Saving bookmarks failed": only logged.
   - 8: PdfReaderView.vue `compressFolder`: an error reading the folder is only logged.
   - 9: usePdfOutlineEdit.ts:274, PdfReaderToc.vue:208: contents from page headers fails: only logged, the group vanishes.
   - 11: organizerFiles.ts:33,62,81: any error of the picker is taken for Cancel (the browser allows it only seconds after a click).
   - 12: PdfOrganizerView.vue `run`: `if (busy) return` drops a file picked to insert while a save began.
   Not read in full when the list was made: search, comments panel, toolbar, area OCR, thumbnails' keyboard, the C# side.
3. Banner branch: on the trial two reds: "a note made while pages are deleted stays" (the note box does not open), and in a 320x240 window the
   question is squeezed by the banner's row and the wait strip. Then land after -1.
4. The design below. Not checked: whether widgets' and commentary windows hold unsaved text.

## Open design question: edits that outlive their page (text only so far, nothing built)
A PDF's unsaved edits live in its page: whatever takes the page away must ask first. In VS Code the model outlives its editor
(textFileEditorModelManager.ts). Proposal to work out: keep the edits like the recovery draft (`usePdfDraft`, the update section) and put them
back when the page returns, so that leaving a tab asks nothing. To settle: page edits (a whole new document: no draft today), the
organizer's list, memory (no whole documents held without asking the user), and storage beside the app only.

## The Linux rig
From `KitveiHakodesh/vue-frontend`: `node e2e-hosted/run-linux-rig.mjs pdf-unsaved [--only '<regex>'] [--built]` (also `file-editing`).
Without `--built` it builds page and service again: needed after any change in `src` and after a stash or branch switch. About 90 s for all of pdf-unsaved.
Red proof: `git stash push -- src`, run without `--built`, `git stash pop`. Log: `CSharpBackend/KitveiHakodeshService.LinuxDevHost/bin/logs/`.
It stands in for the host's file calls; what only WebView2 does (popups in a view of their own, one thread for both windows) needs Windows.

## Sources read (file: function)
- PDF.js web: pdf_thumbnail_viewer.js #undo, #dismissUndo, #selectPage, #copyPages, #deletePages; app.js _downloadOrSave; freetext.js commit; draw.js endDrawing.
- PDF.js worker (our fork's build): extractPages, #buildOutline, #filterOutlineItems, #makeOutline, saveDocument / resetNewTemporaryRef.
- VS Code: async.ts TaskSequentializer; textFileEditorModel.ts doSave, handleSaveSuccess; editorGroupView.ts handleCloseConfirmation;
  auxiliaryWindowService.ts vetoSilently; lifecycleMainService.ts registerWindow; workingCopyBackupTracker.ts withProgressAndCancellation.
- LibreOffice: sfxbasemodel.cxx SfxOwnFramesLocker; objserv.cxx SfxObjectShell::ExecFile_Impl.

## Traps
- Two builds of one document at once give one number to two objects (resetNewTemporaryRef): everything goes through `inTurn`; what runs in a turn must not wait for another.
- `pdf.open` answers 'shown' also when a later opening took over; `openInPlace` tells them apart ('superseded').
- A new list of contents is put right after the document is shown (`outline.arrange`), as an edit: the document is unsaved then anyway.
- vitest: look at the exit code and "Errors", not only at "passed".
- Test files small (a 30 MB one got the Linux machine killed). After a killed run with a stash: rebuild, the built page is the old code.
- One more connection to a popup answers its "leave?" by itself; two answers end the run (`inOrganizer`).
- Commits: title ends with `[skip ci]`, body with the User-facing lines, no AI lines. GitHub Actions runs only through the coordinator.
