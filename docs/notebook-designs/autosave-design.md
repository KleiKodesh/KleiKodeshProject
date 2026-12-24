# An autosave that never holds up a key (verdict rows 24, 25; service row 3) - version 3

## Changed in version 3 (where it differs from the text below, this section holds)

| | Change | Why | Test, red first |
|---|---|---|---|
| D1 | The record of an undo past a save (`HeldNote`) also carries notes that are **not** in `live.Notes`: a note nobody edited, whose reference the undo brings back, has its text only in the base. Its text is read from the base's notes part, and only for references standing in the blocks the undo changed (`NoteReferencesInBlocks`) | After save, undo, crash, the replay starts on the saved file, where the save may have left that note out | a note of the opened file, never edited: its paragraph deleted, saved, undone, crash: text there |
| D2 | "Nothing unsaved" = the last *swapped* record names mark K and **no edit, undo or redo record stands after K**. Not "the last record is *swapped*": edits made while the file was written stand between K and *swapped*. The same question at a clean close, before journal and base are deleted: asked of the journal, not of a flag | Else row 11 deletes what was typed during the write | an edit in step 2, swap, end, Word saves the file: the edit is rescued |
| D3 | The new version reads journals of version 3 (they hold no mark: replayed from the header, as today). Any other number: the journal is **kept** beside with its originals and told; the version that can read it takes it up again while the document is the same. The second half is done already, on wip/save-aside | An app update after a crash deleted the unsaved edits | a version 3 journal written by today's code, replayed by the new |
| D4 | Before anything cuts a journal (`KeepFound`, a rewrite for a new base, `Discard` of one with records), it is set aside whole; deleted at the next good save. A record that does not apply after K: first try **base + the whole journal**; if all of it applies, that is "my version", saved as a separate file as a rescue does now. Only if that fails too: the records that did apply, and the user is told that some did not, with the whole journal kept | Cutting is the one step that cannot be taken back | a record after K made not to apply: the separate file has every edit; made not to apply on both: the journal is still there, byte for byte |
| D5 | **No copy before each record.** Today `ReplayRecordsLocked` calls `_live.Snapshot()` (piece list, both undo stacks, notes, styles) before every record (Editing.cs:195): records x pieces. New: none is taken. When record n fails: a new live body over the file, records 1 to n-1 replayed again, stop. The journal is on the disk and was read from it already; it can be read twice | A replay is then proportional to the records; a failed one twice that. No N to choose | 20,000 records: pieces copied during the replay counted = 0; a failure halfway: the same body as today's |
| D6 | **Normal save**: the parts are the base's plus ours, written whole over the user's file; nothing is asked of the user's file but its stamp. **"Keep mine"**: which parts, relationships, content types, styles and list ids must be added is worked out against the **user's file** at that moment (`FileHasPart` and `StylesPartWithAddedStylesLocked` take the package they ask as a parameter, so none can ask the wrong one) | Asked of the base, a part Word added meanwhile is added twice, or one Word took out is missing | Word's file gained a notes part, then keep mine; and lost its styles part, then keep mine: both open, every reference resolves |
| D7 | Journal write errors: *mark* or *saved* cannot be written or flushed: **no swap**, temp file deleted, the save fails and is told. *swapped* cannot be written: the save **has** succeeded and says so; the journal is marked broken in memory, no more edits are appended after the gap, and the next idle moment writes a new journal for the saved file (row 9's order). If that fails too, the page is told that a crash would lose edits. Until then, the next opening finds the stamp in *saved* (row 6) | An error after the swap told as "not saved" makes the page save again and again, or take the file for changed outside | the journal's stream made to fail at each of the three |
| Page layouts | Neither loaded nor saved while a copy is edited: they are stored under a file's stamp, and the body in memory is no file's. Loaded at an opening without a journal; saved at a clean close with nothing unsaved, under the stamp the last swap left | The open point of version 2 | edit, save, close, open: the layout is the saved file's; crash instead: none is taken |
| Snapshot | `live.Notes` and the styles tables become **immutable** (`ImmutableDictionary`; a change makes a new one, O(log n)). A snapshot takes one reference to each | The "copying the edited notes' references" row of the table "Under the lock" is gone; the piece list is what stays | a snapshot with 100,000 edited notes: time printed beside one with none |
| Memory | When idle, each change buffer that is **full** is written to the undo history's file and a `DocxHeldTextBuffer` takes its place in the tree: same number, same offsets, so no piece and no undo step changes. The block starts and ends stay in memory. The buffer still being typed into is never moved. A running save holds the old array until it ends (the snapshot has the reference). The file lies beside the app with the journal, is never needed after a crash (the journal has the text), and goes at close | A big paste no longer stays in memory. The base copy on the disk stays | a 50 MB paste, idle: held bytes in memory under one buffer; undo, redo, save and find equal to before |

Not checked: whether `System.Collections.Immutable` is already referenced for net48; what an idle write of a big paste takes.

Step 0 is replaced by what stands on wip/save-aside: files beside a document are named by a checksum of its name (`~fdv<16 hex>.fdvold` / `.fdvnew`), `File.Replace` is always given the
name for the original, and the new file is kept when nothing stands under the document's name. Step 2 takes D1-D5 and D7, step 3 D6 and the tables, step 4 the page layouts, and the
memory part is a step of its own between 5 and 6.

Version 2 answers autosave-review.md: the table "The review, point by point" is at the end. Design only, nothing built, nothing measured. Read: FastDocView `wip/keep-original` 1682e49f, app `wip/keep-original` 35db44517,
LibreOffice core 519be9d0 (all five files compared byte for byte with that commit),
VS Code main as of 2026-12-23. "Not checked" = not checked.

## The answer

1. The open document stays open, with its id. After the first save it no longer reads the user's file but the copy of the
   original that keep-original already makes beside the journal, held open so that nobody can delete it. Unedited text, undo and pictures go on from there: no new index, no body compare.
2. A save copies the list of pieces under the lock, writes outside it, and takes the lock twice more, briefly. The file is swapped outside the lock.
3. **The page holds keys too, and the audit rows do not say so**: `save()` is `enqueue(saveNow)`, the same queue the edits go through
   (useNotebookDocument.ts:708). A fast service alone is not enough; step 5 takes the save out of that queue.
4. The journal needs one new record kind, byte 52, in three forms: *mark* (at the snapshot), *saved* (before the swap), *swapped* (after it).
   FormatVersion = the next free number when it lands (placeholder; the coordinator sets it).

## What the sources do

LibreOffice (or VS Code / Word) does:

| Question | VS Code | LibreOffice |
|---|---|---|
| What is written | A snapshot: the list of pieces, text read from the buffers as it is written. `pieceTreeBase.ts PieceTreeSnapshot` (constructor, `read`); `textFileEditorModel.ts doSaveSequential` passes `createSnapshot()` | The live document, whole. `docsh.cxx SwDocShell::Save` (`SwWait`, `SwWriter::Write`) |
| Editing meanwhile | Goes on | No step for it seen in `SwDocShell::Save`: it writes with a wait cursor and the view locked |
| After the write | `handleSaveSuccess`: takes the new file stat; clears "dirty" only if `versionId === this.versionId`. No reload | `objstor.cxx DoSave_Impl` -> `DoSaveCompleted`: the new medium takes the old one's place, `SetModified(false)`. `docsh.cxx SaveCompleted`: modified flag only. No reload |
| **Unedited parts while the file is replaced** | Does not arise: the text is in memory | `objstor.cxx DisconnectStorage_Impl`: the document's storage is attached to a **backup copy of the original** (`GetBackup_Impl`, `attachToURL(aBackupURL)`), "owned by the document not by the medium". `DoSaveCompleted` then moves it to the new file. The backup's stream is held open meanwhile |
| Temporary file and swap | `fileService.ts writeFile`: atomic only when asked or enforced; `diskFileSystemProvider.ts doWriteFileAtomic`: temp file, rename over, temp deleted only when the rename fails (a failed write leaves it) | `docfile.cxx TransactedTransferForFS_Impl`: `osl::File::replace`, only if `IsFileMovable`; else, or if that fails, a backup (`DoInternalBackup_Impl`), the file written over in place, `UseBackupToRestore_Impl` on failure |
| Changed outside | The write carries the last mtime and etag (`doSaveSequential`); with a conflict or error (`handleSaveError`: dirty again, `inErrorMode` / `inConflictMode`), autosave stops until the user saves (`save()`) | `docfile.cxx CheckFileDate`: compares to the second; asks, but only with an interaction handler - without one it overwrites |
| A second save | `doSave`: same version running -> that save; another version -> queued after it (`saveSequentializer`) | `autorecovery.cxx implts_saveDocs`: a document in use for saving is postponed |
| Closed meanwhile | `doSaveSequential`: disposed -> not written ("we risk saving contents to disk that are stale") | `sfxbasemodel.cxx close`: `CloseVetoException` while `m_bSaving`; asked with ownership handed over, `~SfxSaveGuard` closes the document once the save is done |
| When it starts | Off by default on the desktop (`filesConfigurationService.ts DEFAULT_AUTO_SAVE_MODE`). On: 1 s after the last change, each change starts it again (`editorAutoSave.ts scheduleAutoSave`) | Every 10 minutes (`Recovery.xcs TimeIntervall`), then at the first 10 s without any input (`MIN_TIME_FOR_USER_IDLE`, `implts_timerExpired`); not while the mouse is captured, not for a document unmodified since the last save (`wasModifiedSinceLastSave`), later for one that became dirty only lately (`getModifiedStateDuration`). Writes a recovery file; the user's own file only with `UserAutoSaveEnabled` (off by default; `implts_saveOneDoc`) |

We take: VS Code's snapshot, version compare and one-save-at-a-time; LibreOffice's "the document reads a backup copy of the original".
Difference from LibreOffice: we stay on the copy after the save instead of moving to the new file. Moving means giving every piece and
undo step a new place, and writing out old text only undo needs (today's `DocxLiveBody.Carry`). Staying costs one file on the disk while the document is edited.

## The rule everything follows

**Document = base + changes.** Base = the file as opened, later its kept copy (same bytes, so the same zip places, checkpoints and index).
Every save writes base + all changes since the opening. The saved file is output only; the open document never reads it.

- Notes, styles, pasted lists and new parts (`live.Notes`, `StylesToSave`, `_addedLists`, `_notePropertiesEdited`) stay held as today before a
  first save. The next save makes the parts from the base again, so nothing is added twice and note ids stay as they are.
- **Styles have two maps**: as in the base (what a normal save compares with) and as last saved (what "keep mine" compares with, because it writes over
  the user's file). Today's `_stylesInFile` is one map; `MarkSaved` moves only the second (DocxLiveBody.cs:279). With one map, a style made here, saved,
  then changed would still count as new, and `WithStyles` skips a new style whose id the file already has (Editing.cs:1347): the second change is lost, unsaid.
  A style edit saved and then undone is "changed against last saved", so keep mine writes the old definition back.
- Undo across a save: the tree and the stacks are not touched. Nothing is carried or adopted, for any size.

**Who reads what** (each read by name says which file it means; the package stream alone is not enough):

| Reader | Reads |
|---|---|
| The package stream and every view over it (pictures, fonts, headers, notes); its "changed?" check too | base |
| Read-ahead of find: `DocxInflatedView` keeps the path it was made with (DocxInflatedView.cs:16, 30) | base: the path is asked from the stream when the read-ahead begins, and the read-ahead running at step 1 is ended first |
| `ReadPackagePart`, `FileHasPart` (NotesSave.cs:77, 175), `StylesPartWithAddedStylesLocked` (Editing.cs:1295) | base on a normal save and in Save As; the user's file only in "keep mine" |
| `SaveEditsAsCopy` (Editing.cs:3041-3108): the other parts of the copy | base: the copy is then whole even when the user's file changed or is gone, and needs no conflict check |
| `DocxPackageSave.Save` | two paths: the parts it copies from the base, the file it checks and replaces = the user's |
| `ThrowIfOverwriteUnsafe` and its `DocxOverwriteReferences.Conflict` (Editing.cs:3027) | **the user's file**: it asks whether our references resolve in the file as it is now. Only its "before" side is the base's |
| `IsZipPackage` | base |
| `KeepOriginal` | the user's file, only before the first save |
| `AttachJournal`'s relationships (Editing.cs:88) | the file as opened = the base; done once, before any save. No change |
| `SaveRebasedIndexLocked` (IndexAfterSave.cs:33-37) | **the saved file, on purpose** (it indexes what was just written); only for run edits without a piece tree, which keep today's save. No change |

**The base is held open** by a handle of its own that shares reading but not deleting, from step 0 until the document closes. `KeepOriginal` may no
longer drop the copy when `HasEdits` turns false (OriginalCopy.cs `OriginalWanted`, `IsStillWanted`): once the document reads from it, it stays until closing.

## One save, step by step

| # | Lock? | What | Proportional to |
|---|---|---|---|
| 0 | no | The kept original is there and held open; if not, made now (`KeepOriginal`, existing) | the file, once per opening |
| 1 | **document** | Snapshot (below); journal record *mark*; the undo step on top closed; the package stream goes over to the base (path only) | pieces + edited notes and styles (references); no text |
| 2 | no | Parts made from the base; the package written to `~fdv*.tmp` beside the document, flushed to the disk | the document (as LibreOffice) |
| 3 | **document** | Journal record *saved* (the new file's length and time, the mark it belongs to) | constant |
| 4 | no document lock; **the file's gate** | Journal flushed to the disk; the file's stamp checked; `File.Replace` | constant (disk work) |
| 5 | **document**, the file's gate | Record *swapped*; new stamp taken; saved id = the snapshot's id; the reply's "has edits" read | constant |

Step 1 also covers the application's own per-document lock (`WordWindowedDocumentSet.Use`): the save must run steps 0, 2 and 4 outside `Use`,
as the journal flush does (FastDocViewOpenDocuments.Editing.cs:887-905). On .NET Framework the journal flush is under the document's lock
(`FlushesBesideAppends` false): there step 4's flush holds the lock for one disk flush. The application runs on .NET, not on it.

**One gate per file** (the application has `_startGates` by path already, only for *start*). Save holds it in steps 1 and 4-5, *start* and *close* for all they do.
Close and start first end a running save: it is marked given up, sees that when it takes the gate for step 4, and does not swap. So a second window's *start* can
never attach the journal to the old file with a swap still to come. One save at a time per file: a second one waits (VS Code `saveSequentializer`).
The gate is not held in step 2, so closing never waits for a whole write (LibreOffice vetoes the close instead; VS Code's page waits, and so does ours, above this).

**The mark** holds what a replay cannot work out for itself:
- "the undo step on top is closed": else typing "abc", snapshot, "d", undo, crash replays as one step "abcd" and the undo takes all of it. In the open document
  the step stays closed too when the save fails (VS Code `doSave`: `pushStackElement`, before the write and whatever becomes of it);
- the id counters: `_noteIdCeiling` of both kinds, `_pastedBulletNumId`, and the next list number. A replay from the mark on the saved file would give other ids
  (`NextNoteIdLocked`, Editing.cs:1106: above what the part, the references and the history hold - the history is gone), one digit more or less, and every
  later record made of byte offsets would land beside its place. A replay sets the counters to the mark's.

It is written at step 1, not 3: edits made during the write are recorded after it. It stays in the journal whatever happens to the save.

**The snapshot holds** the piece list (`tree.Snapshot()`), each buffer's array and length, the change id on top of the undo stack, the mark's
number, the changed styles / notes / lists (references to strings), where the last section's block starts and ends. Never the text.
- `DocxAddedBuffer` only grows (`Append`), and growing makes a new array, so bytes in the snapshot do not move. Test it, do not assume it.
- `DocxHeldTextBuffer` (old text in the undo file, DocxCarriedHistory.cs; in the tree after an undo past today's kind of save): the snapshot takes its own `Use` of the
  file and gives it back when the write ends, else `Release` may cut the file under the write.
- `DocxPieceTreeStream` refuses to read after an edit: a snapshot stream of its own is needed, with its **own file handle and inflation view** over the base.
  Not enough by itself: the checkpoints are shared, and `DeflateWindowStore.CopyWindow` (SeekableDeflate) keeps its last unpacked group in two fields without a lock:
  the save could copy another group's bytes, **silently wrong text in the saved file**. Fix there: the group and its number in one object, read once into a local, set in
  one write. No lock, no wait; at worst a group is unpacked twice. It does not bite today: the read-ahead of find takes the windows on the reading thread, not in its tasks (DocxInflatedView.cs `HeadOf`, called before `Task.Run`).
- Nothing in step 2 may change the document: `NotesPartsForSaveLocked` calls `live.Keep` (NotesSave.cs:53). Not needed on this route: a dropped note is still in the base.
- Run-edit overlays (`_edits`, no piece tree): the application calls no `ApplyEdit` (searched Core/FastDocView). They keep today's save.

**Under the lock, and growing** - moved out, or said:

| Work | Where it goes |
|---|---|
| Notes in use (`NoteReferences` lists every note after each edit) | out: the ids are read from the body's bytes as step 2 writes them, so the notes parts are written after the body. The base's own list is taken once, when editing starts, before the records change in place |
| Comparing changed styles (`StylesToSave`) | out: the snapshot takes the two maps' entries for changed styles, step 2 compares |
| The last section's XML (note settings edited) | out: read from the snapshot stream |
| `tree.Snapshot()`: one entry a piece; copying the edited notes' references | stays (VS Code `PieceTreeSnapshot`'s constructor lists every piece too). Its time is printed by step 3's test on 1, 1,000 and 100,000 pieces; over 1 ms at 100,000 = not accepted as it is |

No file is written, compressed or flushed under the lock, except the appends in steps 1, 3 and 5 (as every edit does). Milliseconds: not measured.

## What can happen meanwhile

| Event | Result |
|---|---|
| Edit, undo, redo | Runs at once. The top id differs from the snapshot's, so the document stays "not saved" after step 5 and the next autosave takes it |
| Undo back to exactly what was saved | Clean: compared with the snapshot's id. Our own rule: VS Code does so only when nothing was typed during the save (`updateSavedVersionId` in the unchanged branch) |
| Another save | Same id: joins the running one. Other id: one save queued after it |
| Close, last view leaving, application closing | The page waits for the running save, saves again if needed, then closes. If the service's copy is closed all the same: the gate, above - no swap, temp file deleted, the journal has the edits |
| Changed outside before step 4 | The stamp check refuses the save. The document stays open and readable once it reads the base. Not so today: every read throws, and `WordWindowedDocumentSet.Use` closes a copy without edits (its undo goes too), so before the first save this stays as it is. The page asks. "Keep mine" stays today's route (parts of the file as it is now, then opened again) |
| Changed outside between the check and the swap | Overwritten. The same gap as today |
| Word holds the file | `File.Replace` fails with the sharing error, edits kept, tried again after 3 s (today). New: try to open the file for writing before step 2, so a book is not written every 3 s for nothing. VS Code stops saving by itself after any error; we go on only for this one, because Word letting go is not told to us. Any other error stops autosave until the user saves |
| Disk full in step 2 | Save fails and is told; everything as before it |
| Original cannot be copied (disk full) | Today's save and reopen for that save. So `Carry` / `AdoptEditHistory` stay for now |

During the swap the "changed outside" check is off (the fallback has a moment with no file at that name). Safe: reads are from the base, and the save makes its own check.

**Windows.** Our own handles: none on the document after step 1, so nothing of ours is in the way. Others: only the sharing error above.
To prove on Windows, not from memory: the temp file keeps its size and write time through `File.Replace` and through the two-move fallback
(step 3 records them before the swap). If the time differs after the swap, a second record with the real one is written.

**A danger in today's code, fixed in step 0:** the fallback `Swap` moves the original to `~fdv*.tmp`, which keeps its old write time. A crash between its two moves leaves no
file under the document's name, and the **next save of any document in that folder** deletes the original (`DeleteLeftoverTempFiles`: older than an hour). Only where
`File.Replace` is not supported (FAT, exFAT, some network drives).

## A crash at every step

Journal: one file from opening to closing, header = the opened file's stamp, records only added. K = the *mark* a *saved* record names.

**Opening, in this order**: (1) a document missing under its name is put back from its set-aside file, before anything asks whether it exists or makes an empty one;
(2) the file's stamp is looked up in the journal: the header, then the *saved* records, the last one first; (3) found: replay from there; (4) not found: rescue.
Today the application rescues before it attaches (FastDocViewOpenDocuments.Editing.cs:585), and a rescue knows only the kept original's stamp (OriginalCopy.cs `RescueEdits`):
after swap + crash it would take our own save for a foreign one, write a "(my version)" copy and delete journal and base.

Every row is a test, first seen **red with its guard taken out**.

| # | Crash, or order of events | On the disk | Next opening | Guard to take out |
|---|---|---|---|---|
| 1 | In 0-2 | Old file + whole journal | Header fits: all records replayed, marks only close the step and set the counters. Temp file swept later | - (as today) |
| 2 | "abc", snapshot, "d", undo; the save fails or crashes before its swap | the same | "abc" is there | the step closed by the mark |
| 3 | After 3, before the swap | The same + a *saved* that fits no file | As row 1 | looking up by stamp, not taking the last *saved* |
| 4 | In `File.Replace` | Old or new file | Row 3 or 6 | - |
| 5 | In the fallback's two moves; in between another document of the folder is saved, or the page asks for the notebook | No file under the name | Put back; no empty notebook made in its place | the set-aside name; the put-back before `Locate` |
| 6 | After the swap, before or after 5 | New file + journal | The stamp fits a *saved*: only records after K. No "(my version)" file | the look-up before the rescue |
| 7 | Save 1 done; save 2 crashes between its 3 and its swap | File of save 1, two *saved* records | The first fits: everything after K1 | counters, as row 8 |
| 8 | The last note (id 9) deleted, save 1, a note made (id 10), snapshot 2, the swap fails, the note undone, crash | File of save 1 | The same body as before the crash, byte for byte | the counters in the mark |
| 9 | Replay from K, then a crash before or after each of: new base copied, journal rewritten, old base deleted; then Word saves the file | | In this order there is always a journal with its base: rescue gives everything | the order (today `KeepOriginal` deletes the old originals before it copies) |
| 10 | A record after K that does not apply | New file + journal | The ones before it kept. Never `Discard`: the journal is then the file's own with 0 records after K; and what did not apply is told | the count from K: `KeepFound(0)` discards (DocxEditJournal.cs:493) |
| 11 | All saved, process ended, then Word changes the file | Word's file, last record *swapped* | Nothing unsaved: journal and base deleted, no copy made | the *swapped* record |
| 12 | Unsaved edits after a save, crash, Word changes the file | Word's file + journal + base | Rescue: base + all records = everything, also what was saved in between | - |
| 13 | Swap done, crash before *swapped*, Word changes the file | as 12 | A copy nobody needed; nothing lost | - (accepted) |
| 14 | Notes deleted with their paragraphs, saved, undone, crash | File without the notes | References and texts are back, one undo step | the notes' records (lands now, before this plan) |
| 15 | Base missing or damaged at the next opening | File + journal | Rows 1, 3, 6-8 need only the file. Rescue says the edits cannot be made again, as today; journal kept, not deleted | - |
| 16 | Power cut | | As the row it fell in; the journal was flushed before the swap | the flush |

- After a replay from K: the new base is copied **first** (its name carries the file's time, so both can lie side by side), then the journal is written anew for the
  saved file (new name, renamed over the old), then the old base is deleted.
- A clean close with nothing unsaved deletes journal and base.
- An undo of something older than K is recorded as the body change it makes (`MarkJournalStart` at the snapshot; `UndoRedoRecord`, existing).
- An older version of the application reading the new journal says "changed outside" (`ReadExisting`): it does not replay it.
- If you do not want a format change: a second journal file written at the swap. Then the swap must be under the lock, or each edit goes to two files. Not advised.

## What the page is told (row 24)

Same document id; reply `{ saved, hasEdits }`. No new summary, so headings, weights, notes, fonts and drawn blocks are not asked for again. For the
"keep mine" and disk-full routes a new id still comes, and `adoptSaved` stays for them. Row 24's branch (index completing during the save) is not needed
on the normal route: editing starts only on a finished index (`AttachJournal` refuses before).
- The save's reply can arrive after a later edit's reply. The page counts edits sent; it marks "saved" only if none was sent since the save was (VS Code's version compare).
- Saves are not in the edit queue, one at a time; `detach`, `drop`, `saveHeld`, `leave`, `remove`, `revertToFile` wait for the running one, as they wait for `journalWritten()` now.
- The journal flush no longer has to wait for a save (`isSaving`).

## When autosave starts

Today: 2 s after the last edit; the user's own files only with AutoSave on. No change proposed now. Once a save holds up nothing, a longer wait is about disk
and processor work, not keys, so the audit's quick fix (1) is not needed for keys. After step 6 measures it, the choice is yours:
keep 2 s (near VS Code's 1 s), or wait for 10 s without input (LibreOffice). Until step 5 lands, a longer wait would still make today's pauses rarer.

## Costs, said plainly

- Disk: one copy of the file beside the journal while it is edited (keep-original makes it already), now until the document closes, not until the save.
- Memory: typed and pasted text stays in the change buffers until closing, as in VS Code. Today a save lets it go, and puts undo text over 1 MB in a file. A very large paste therefore stays in memory longer (step 6 measures it).
- The journal grows until closing instead of starting anew at each save.
- For both: no limit until step 6 has measured it (decided).
- The next opening of a big saved file builds its index anew. Today that happens at every save. It could be written at closing; not in this plan.

## Steps, each lands alone (after wip/keep-original)

All tests get a mode of their own that makes its documents (small, and over 8 MB so the body is read from the file).

0. **Set-aside file safe**: another name for the fallback's file, never swept; put back when the document is missing, also before the notebook's empty file is made. With it, by itself: the notes of an undo past a save in the journal (row 14). Both on wip/save-aside, not waiting for this design.
1. **Read from the kept copy**: `WordDocumentFileStream` reads one path and watches another (it has both already; make them changeable), every reader in "Who reads what" says which it means, the base held open, `DeflateWindowStore` safe for two readers. Tests: two threads over one store, thousands of windows, every byte compared (red first); a find with its read-ahead across the change of path; the base cannot be deleted while open (Windows). Test: move over, replace the file by other bytes, read every block, note and picture and undo everything: equal to before.
2. **Journal record + replay from K** (format number from you). The mark with counters, the look-up before the rescue, the order of row 9. Test: each row of the crash table, by a child process that ends itself at the step, then opening again; each seen red with its guard out.
3. **The save in three parts** in the library; `SaveEdits` stays for "keep mine" and disk full. Tests:
   - write stream held open: edit, undo and block read return while it is held (order proved by the hold, not by a clock); time under the lock printed;
   - the saved file read back equals the body at the snapshot, byte for byte; the open document equals it plus the later edits;
   - random edits / undo / saves with notes, styles, lists: after each save a fresh open equals the document; two saves in a row without an edit give equal parts;
   - a style made, saved, changed, "keep mine" over a file changed outside: the second change is in it; a style edit saved, undone, "keep mine": the old one is in it;
   - file changed outside, held by another handle, closed, started from a second window, each during the write. On Windows.
4. **Application service**: runs 0, 2, 4 outside `Use`; the gate per file for save, start and close; same id; new reply. The page takes both replies. Test: a block read through `Use` returns while the write is held; no `Open` during a save.
5. **Page**: save out of the edit queue, edits counted, list reads gone. Test: save reply held: Enter's request goes out at once; replies in the wrong order leave it "not saved"; closing waits.
6. **Measure**, one notebook-live run on the large document: longest frame and key time while saving, against Monaco in the same run; memory and journal size after a very large paste and several saves. Then the timing decision.

Word check: one saved file with notes, styles and lists after two saves in one session opens in real Word without repair (join it to another probe).

## The review, point by point

Checked by me in FastDocView 1682e49f, the app's 35db44517, LibreOffice 519be9d0, VS Code main (2026-12-23). "Right" = I read the place and it says so.

| Point | Right? | What changes |
|---|---|---|
| Read-ahead of find reads by its own path | right (DocxInflatedView.cs:16, 30) | the reader table; step 1's test |
| Save As must read the base | right (Editing.cs:3041-3108) | the same; it gets simpler |
| `ThrowIfOverwriteUnsafe`, `DocxOverwriteReferences` to the base | **not right**: they ask whether our references resolve in the file as it is NOW (Editing.cs:3027); on the base the question is always yes, and keep mine would write broken references | they stay on the user's file |
| `SaveRebasedIndexLocked` to the base | **not right**: runs after the swap, to index the saved file (IndexAfterSave.cs:33-37), and only for run edits | none |
| `AttachJournal`'s relationships | half: by name, but it runs once, before any save, when the file is the base (Editing.cs:80-88) | none |
| `KeepOriginal`, `IsZipPackage`, `DocxPackageSave.Save` | right | the reader table |
| a1-a7 (what VS Code and LibreOffice do) | right; a4 read in sfxbasemodel.cxx, a5's calls seen, their thresholds not followed | the source table; "undo to saved = clean" said to be ours |
| a8 changed outside: not readable today | right (WordWindowedDocumentSet.cs:117-121) | said; true only once the base is read |
| a9 .NET Framework flushes under the lock | right (DocxEditJournal.cs:359) | said; the application is on .NET |
| a10 note settings are read through the live reader | right (NotesSave.cs:329) | read from the snapshot, outside the lock |
| `CopyWindow` without a lock | right (DeflateWindowStore.cs:92-98 at the pin, ac8f4528) | fixed in SeekableDeflate, step 1 |
| `DocxHeldTextBuffer` | right | the snapshot holds its file |
| `live.Keep` in the unlocked part | right (NotesSave.cs:53) | not called on this route |
| Failed save: say why we go on | right | said: only for "held by another program" |
| Close / start / save not atomic | right | one gate per file |
| Base deleted under us; `KeepOriginal` drops it when clean | right | held open; kept until closing |
| Keep mine after a save loses a style change | right (Editing.cs:1347, DocxLiveBody.cs:106, 279) | two maps; two tests |
| c1 rescue before attach | right (app Editing.cs:585) | opening order; row 6 |
| c2 the closed step | right (DocxLiveBody.cs `Pushed` asks `_savedId`, which a replay does not know) | the mark at step 1; row 2 |
| c3 ids after K | right (Editing.cs:1106-1125, 713-732). Today's route is not hit by it as far as I can see: older steps are undone only after all newer ones, so no offset is written over a differing id. Read, not run | counters in the mark; rows 7, 8 |
| c4 empty notebook in the original's place | right (app NotebookFiles.cs:60) | done in the app's wip/save-aside; row 5 |
| c5 new base before the old is deleted | right (OriginalCopy.cs: `DeleteOriginals` before the copy) | the order; row 9 |
| c6 `KeepFound(0)` discards | right (DocxEditJournal.cs:493) | counted from K; row 10 |
| c7 false rescue | right | *swapped*; clean close deletes; row 11 (13 remains, harmless) |
| c8 missing row | right | row 7 |
| c9 the note case, several notes | right: seen red on master (the texts of both notes in a deleted range empty after replay and save) | fixed on wip/save-aside; row 14 |
| d work under the lock | right | the table "Under the lock"; two of five stay, measured |
| Page layout stored under the saved file's stamp (its "not checked") | not checked by me either | to look at in step 4 |

## Decided

1. Byte 52; FormatVersion set by the coordinator when it lands.
2. Kept copy, journal and typed text live until closing; no limit until step 6.
3. Step 0 now, by itself.
4. The coordinator tells a8360e308a6465be4 about `Reset`. New for the same work: `KeepOriginal`'s delete-before-copy and its `HasEdits` condition (above), and `RescueEdits` on a document
   missing under its name (`now.Exists` false) must put it back first.
