# An edit's reply carries the change of every list the page holds (audit: service 2, 4, 5, 9; page 2, 5, 11)

Read: app `wip/undo-range` 20e678f36, FastDocView `wip/undo-range` d57a2713 (paths and functions below). VS Code and LibreOffice functions
are those the two audits cite; read again before the code, not for this page: VS Code textModel.ts `_doApplyEdits` / `_applyUndo`,
prefixSumComputer.ts `insertValues` / `setValue`, viewModelLines.ts `onModelLinesInserted`;
LibreOffice ftnidx.cxx `UpdateFootnote`, SwNumberTree `RemoveChild` / `SetLastValid` / `NotifyInvalidChildren`.
Second version, after ab6e89a190d1b720e's check (five points and the smaller ones taken in).

## Today
- `followContentChange` asks for all headings and all block lengths 500 ms after every change (`loadOutlineSoon`).
- A higher `NoteVersion` (any Enter above a note) has `useFastDocViewNotes.reload` read all note blocks, the Pages view all kinds.
- When the block count changes the Pages view reads lengths, sections and page breaks whole, before the Enter is drawn.
- After an Enter every later cached block is stale, whether or not a number in it moved.

## The one form (agreed with aeba5a3e1bb4a3243 for undo, aa7b4d5dec99de2cb for the page; aa46b4076a0d9b869 asked)
Reply of EVERY edit, undo and redo: `changes`, in order, each by the numbering the ones before it left:

| Field | Meaning |
|---|---|
| first, oldLast, newLast | blocks [first, oldLast] are [first, newLast] now |
| changedBlocks | the ones really changed, pairs, when the count is kept |
| isWhole | any block may look otherwise (a style others are in, a section's properties) |
| renumbered / renumbersFrom | later blocks that read otherwise: pairs; none = empty; "from here on" = the number. Both absent = not told |
| lists | for the changed blocks only - `changedBlocks` when told, else [first, newLast]: lengths, headings (offset, level, text), note references (offset, kind), page breaks. No sections: a changed w:sectPr tells isWhole (`SameSections`), otherwise their first blocks only shift |

And `listsFrom`, `listsVersion` (the lists' version before and after the reply), `parts` (names of other parts changed).

## Service
- Library: `UndoOrRedoToldLocked` already gives the range, the reach and IsWhole from a splice's own bytes. It reads the block count,
  the range and the open fields BEFORE the step is applied. An edit does the same in two halves: the before-values ahead of its splice, and the
  removed and inserted runs handed over by the splice itself before it joins the typing step (`LastApplied` has no removed run, `NextUndo` is the joined step).
- `ListsOf(first, last)`: the record tree's items of those blocks, found by descent: O(log n + blocks in the range).
- Version: one counter in the document, up by one with every change of the block records (so sections and page breaks count), by an edit made while there are no block records too, and when the index
  gets complete (one whole read then; none after a save that carried the version over, unless an edit came before the completion). `listsFrom` and `listsVersion` are read under the lock the edit runs under.
- A save: SaveEdits opens the file again under a new documentId, 2 s after each pause. What the page holds is keyed (documentId, version). When
  `AdoptEditHistory` takes the history over (the same body), the new document goes on with the old one's version and the save's reply says so: the page
  keeps its lists under the new id. An autosave then costs no list. It accepts in two ways (`AdoptHistory`): a body in memory byte for byte; else by the
  file's length and write time, the steps taken in once the index is complete. In the second case the version is carried over too, but no whole read of the
  new copy is answered under it until its index is complete (`Lists` says "not yet"; the page keeps what it has and asks again on completion). No history
  kept (`HistoryKept` false): a new version, one whole read.
- Several undo steps in one call: each change's lists are read once, when it is closed: a later step that does not join it, or the end. The
  step that closes it is applied by then and may stand before it (an Enter above): the lists are read at the range shifted by that step's
  newLast - oldLast, and told in the closed change's own numbering. Past 16 changes `Add` joins them into one wide range: a whole read is right there.
- Two steps in place far apart are one change with two `changedBlocks`: lists for the two blocks, not for those between.
- Bound: more than 4,096 blocks to list: `lists` left out, the page reads whole once (a paste of that size).
- `Lists(documentId)`: one call for all of it with its version, under one lock. In place of headings + weights + note blocks + kinds + page breaks
  at open and on a mismatch. An answer carries its version, so an edit whose reply comes later is not counted twice.

## Page
- One holder of the lists per shared copy, not per view (`fastDocViewLists.ts`, beside fastDocViewSharedOpens.ts), in the FILE's numbering: lengths Int32Array, headings, note blocks + kinds, page breaks, sections.
  A reply with `listsFrom` === held: the new range's entries take the old range's place, later numbers += newLast - oldLast.
  `listsVersion` <= held: the lists skip it (VS Code viewModelLines.ts returns when versionId <= _validModelVersionId); the block cache still follows
  its `changes`. Anything else: a whole read.
- While a whole read is out, replies are kept. It lands at v: those <= v are dropped, the rest put in in order; read again only when the first one left
  has `listsFrom` != v. An answer older than what is held is dropped. So one read at a time, and held-down Enter cannot start one per key.
- Cost on 50,000 blocks: one copy of a 200 KB typed array and one addition per later heading / note. Not O(1), no request, no text. VS Code
  copies arrays of the same kind (prefixSumComputer.ts insertValues, onModelLinesInserted: slice + concat). To be measured beside Monaco's Enter, not assumed.
- Blocks drawn here and not in the file yet: `rowWeights` = the lists with the pending draws put on top (an Enter splits the block's length in two),
  so the scroll bar keeps its weights through an Enter instead of losing them until the next read.
- Later cached blocks go stale only where `renumbered` / `renumbersFrom` says; absent: all, as today.
- Notes: the blocks shift, the notes' text stays cached; stale are the notes standing in the changed range (their text may have changed), and
  the later ones of a kind whose count of numbered references changed. The text cache is keyed by note number: after a whole read all texts are stale (as
  `refreshNoteBlocks` does now), and replies the lists skipped do not shift them.
- `loadOutlineSoon` and `reload` on a note change go. `NoteVersion` stays for hosts that get no `changes`.

## Differences from the sources, and why
| VS Code / LibreOffice | Ours | Why |
|---|---|---|
| Model and view share a process: the event is enough | the reply carries the values, with a version | the lists are in the service; a reply can cross a whole read |
| SwNumberTree tells the later items under the same parent, with all under them (`NotifyInvalidChildren`) | after a list item's change: `renumbersFrom`, to the end | the records keep a folded list state per anchor, not each block's list. Safe, more work: an Enter in a 3-item list reads the rows on screen after it on every key; what the Pages view lays out again for it is not measured: a case of the live test, and pairs if it is felt |
| documentSymbolsOutline.ts makes the outline whole again, late | headings spliced | the service knows the range's headings already |

## Order
1. Alone, now (`wip/edit-lists-1`): `outlineKept` on typing: no headings, no lengths. Goes away with step 3.
2. `wip/undo-range`: the range, for undo and redo. After page breaks.
3. Library: change told for every edit + `ListsOf` + version. Service: reply + `Lists`.
4. Page: the holder, lengths and headings; then notes. The Pages view's own reads are aa7b4d5dec99de2cb's.

## Tests
- Library, random edits / undo / redo / saves on a document with lists, notes, headings, sections, page breaks: the held lists patched by every reply
  equal the whole read; every block outside what is told draws as before (`DocxUndoRangeTest.Followed` extended to edits).
- Page: a reply after, before and crossing a whole read; a lost reply -> one whole read; pending draws.
- Also: a whole read answered before an edit and landing after its reply; held-down Enter during the open read (one read); edit, save, edit (none);
  two in-place undos far apart (none); two steps undone in one call, the second an Enter above the first; save by length and time, edit before the
  index is complete, then completion (one).
- Live, 50,000 paragraphs: an Enter in the middle and its undo make 0 whole-list requests (counters: af5aa9332191dcd83, ad2b915d76bc90a09).

## Open
- Does any host other than ours read `NoteVersion`? Not checked.
- An edit that takes the path without block records (`HasBlockRecords` false) tells isWhole until the index is complete.
