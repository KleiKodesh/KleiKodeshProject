**Verdict: do not build yet.** Most of the source table is right. The "never reads the saved file again" claim is false, and replay from K can lose saved typing. Fix C1-C4 and the direct file readers first.

I opened everything below myself: VS Code main, LibreOffice (LO) 519be9d0, FastDocView 1682e49f, app 35db44517. The SeekableDeflate files came from a copy in the scratchpad; I did not compare it with the pinned commit. Nothing was run or changed.

## The two special questions

**1. Does the document never read the saved file again? No.**

Pictures, embedded fonts, headers, notes and the relationship maps go through the package stream, so they follow a path switch. Each one first checks "has the file changed", though, so that check must move to the base. These read the file by name and are missing from the design's list:
- **Read-ahead for find.** `DocxInflatedView` copies the path at OpenView (DocxEntryInflation.cs:31-36), and `BeginReadAhead` opens it itself (used at FindReplace.cs:255). After a save it would read the NEW file at the OLD offsets, giving errors or wrong bytes. Changing the stream's path does not help.
- **Save As / "my version"** (`SaveEditsAsCopy`). It copies the other parts from FilePath, while the styles and notes to write are worked out against the base. It must read the base.
- **Others by name:**
  - `ThrowIfOverwriteUnsafe` and `DocxOverwriteReferences`
  - `KeepOriginal`
  - `SaveRebasedIndexLocked`
  - `IsZipPackage`
  - `AttachJournal`'s relationships
  - `DocxPackageSave.Save` (needs a separate source and target)

**2. Is replay from K right after two saves? Only in the simple case.** Body offsets are right when the replay starts at the K that matches the file. It goes wrong on undo steps (C2) and on ids (C3).

## (a) Citations that are wrong or say less than claimed

1. **VS `doWriteFileAtomic`:** the temp file is deleted only when the rename fails. If writing the temp fails (disk full), it stays. The normal, non-atomic save writes in place.
2. **LO `CheckFileDate`:**
   - It asks only if there is an interaction handler; without one it overwrites.
   - It compares to the second.
   - It runs only for the same location, and only when the check is needed.
3. **LO `osl::File::replace`:** used only if `IsFileMovable`. Otherwise it makes a backup and writes in place. If the restore also fails, the backup is kept.
4. **LO "closed meanwhile: not checked":** the answer is in sfxbasemodel.cxx. `close` throws CloseVetoException while `m_bSaving`. With ownership handed over, `SfxSaveGuard`'s destructor closes the document after the save.
5. **LO autosave:** it also skips a document that is unmodified, or that became dirty less than one interval ago.
6. **"Undo back to what was saved = clean, as VS":** VS does this only if nothing was typed during the save. Using the snapshot's id is our own, better rule. Say so.
7. **Fallback swap sweep:** the danger is understated. `File.Move` keeps the old write time. After a crash, an original last written over an hour ago is swept by `DeleteLeftoverTempFiles` at the **next save in that folder**, not "an hour later".
8. **"Changed outside: stays open and readable":** not today. Reads throw, and `WordWindowedDocumentSet.Use` then closes a copy that has no edits, so its undo is lost.
9. **"Journal flush outside the lock":** not on .NET Framework, where `FlushesBesideAppends` is false.
10. **"Note settings are references to strings":** no such string is held. `MirrorNotePropertiesInSettingsLocked` reads the last section's XML through the live reader, so that read must move into step 1.

## (b) Left out, and matters

- **Shared checkpoints.** A separate file handle and view are not enough. `DeflateWindowStore.CopyWindow` keeps its last group in two fields with no lock. With two threads, one can copy the other's group, which means **silently wrong bytes in the saved file**. It needs a lock or its own copy.
- **Snapshot buffers.**
  - `DocxAddedBuffer` is safe: it only grows, into a new array.
  - A third kind is missing: `DocxHeldTextBuffer`, over the undo file. It enters the live tree by undo after a save on today's route. "Array and length" does not cover it. Its file must be held (`Use`) until the save ends, because `Release` can dispose or shorten it.
- **`NotesPartsForSaveLocked`** calls `live.Keep`, which changes `_notes`. It must not run in the unlocked step.
- **Failed save.** VS marks the file dirty, enters error or conflict mode, and stops automatic saves until an explicit save. Ours retries every 3 s while the file is busy. That may be fine, but give the reason.
- **Close during save.**
  - VS waits; LO vetoes.
  - Our "closed → no swap" check is not atomic with the swap. A second window's `start` can close the copy and attach the journal to the old file, and then the first save swaps the file under it.
  - Save, start and close need one gate per file.
- **Base copy gone.** LO holds the backup's stream open. We release our handle between reads and allow deletion. If the copy is deleted, a big document's unedited text cannot be read and the copy cannot be remade. Hold an open handle that does not share delete, and add a table row.
- **`KeepOriginal` keeps the copy only while `HasEdits`.** Undoing back to clean, or a flush after a clean save, removes it while the document still reads from it.
- **"Keep mine" after an earlier save.**
  - `_stylesInFile` would describe the base. A style made here, saved, then changed again still counts as new. `WithStyles` skips it because the id already exists, so **the second change is lost silently**.
  - A style edit that was saved and then undone stays in the file.
  - Keep two maps: base and last saved.

## (c) Holes in the crash table

1. **Rescue runs before attach.**
   - Order: swap, crash, reopen. `start` calls `RescueEdits` before `AttachJournal`. The file differs from the stamp, so it writes a "(my version)" copy and deletes the journal and base.
   - Lost: the edits after K are missing from the document; they exist only in the copy. Test the Saved records first.
2. **The undo step closed at the snapshot is not in the journal (worst).**
   - Order: type "abc", snapshot (step closed), type "d" (recorded as "continues the step"), undo (live removes only "d"), then the save fails or a crash comes before the swap.
   - Lost: replay joins "abcd" and the undo removes all of it, so **"abc" is lost**.
   - Write a mark in the journal at step 1, and keep it even if the save fails. The step 3 record comes too late, after records made during the write.
3. **Ids after K.** Records do not carry the note id they were given. `_pastedBulletNumId` has the same problem.
   - Order: delete the last note (id 9), save 1, insert a note (live gives 10, replay gives 9, one byte shorter), snapshot 2, its swap fails, undo the insert (recorded as a body change with offsets), crash.
   - Lost: replay from K1 removes the wrong length. Either the XML is damaged, or `KeepFound` cuts every later edit.
   - Put the note and list id counters in the mark, and set them on replay.
4. **Fallback crash with no file under the name (notebooks).**
   - The page finds no file and shows an empty page. The first edit calls `Locate(Create)`, which writes an **empty notebook under that name**. The put-back is then blocked.
   - The put-back must run before the file is looked for.
5. **After replay from K.**
   - Order: journal rewritten, old base deleted, crash before the new copy is made, Word saves the file.
   - Lost: the edits, because there is no base. Make the new copy before deleting the old one.
6. **A record after K that does not apply.** `KeepFound(0)` means Discard, which deletes the journal and base. The count must include K's offset.
7. **False rescue.**
   - Order: everything saved, process killed, Word edits the file.
   - Result: a needless "my version" copy. Add a "swap done" record, and delete the journal and base on a clean close with nothing unsaved.
8. **Missing row: crash after save 2's step 3, before its swap.** The file matches the first Saved record, so everything after K1 is replayed. That is right only once 2 and 3 are fixed.
9. **Note deleted, saved, then undone.** The undo is recorded as a body change with no note text, and the saved file lacks the note. The result is a mark without its note. The fix must also cover a deleted range holding many notes.

## (d) Under the lock, and grows with the document

- `tree.Snapshot()`: grows with the number of pieces.
- `NoteReferences`: after each edit the new index has no list, so it walks and lists **every note**, plus the sets in `NotesPartsForSave`. Take the opened list once at open, because it is filled late from records that are changed in place.
- Copying `live.Notes`, and `StylesToSave`, which compares the whole XML of each changed style: grow with the edits.
- The last section's XML, inflated from the base, when note settings were edited.
- Step 3's append and step 5 are constant. Running steps 0, 2 and 4 outside `Use` matches the pattern already in the app.

## Not checked

- How `File.Replace` treats file times on Windows.
- VS Code's `async.ts` sequencer internals.
- The printed value of LO's 10-minute interval.
- Whether the opened note list is always filled before the first edit.
- Whether a page layout made from unsaved edits can be stored under the saved file's stamp (`PagedLayoutPath`). It looks possible; I did not trace the caller.

I have nothing to push. This session can be archived.