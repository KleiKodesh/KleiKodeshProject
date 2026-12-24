# Footnote and endnote settings per section (design, third version, 2026-12-23: the second was VERIFIED; new since then: section 7, decisions in "Open", two corrections marked [v3])

Rule (user, 2026-12-23): DATA as MS Word, everything else as LibreOffice's code. LO sources at 519be9d0. DIFFERS = named, with its reason.
[W1] = real Word 16.0.17932, run 51418753039 (FastDocView, script scripts/word-note-sections.ps1, sources test-data/word-notes/make-note-sections-docx.py):
numbers read from the PDFs it printed, XML from the files it saved. [W2] = the same Word, run 51421557817 (-Part more).
Code so far: the first piece (section 2 for the whole document) written on the shared step, not yet run. No section break is made, deleted or moved.

## 1. The number shown (data: Word)
| Case | Word [W1] | LibreOffice | Ours today | Ours after |
|---|---|---|---|---|
| continuous | start + all earlier notes of the kind in the document; start is an offset (start 3 after 4 notes: 7) | document sequence, offset + number (ftnidx.cxx UpdateFootnote, nSectNo = m_nFootnoteOffset + nFootnoteNo) | same as Word | unchanged |
| continuous after restarting sections | counts the restarting sections' notes too (11, 12 after 10) | a section with its own sequence is left out of the document count (UpdateFootnote: ChkNumber(...).first) | as Word | unchanged. DIFFERS from LO: Word's data |
| eachSect | 1, 2, ... in each section; w:numStart 5 in the same w:sectPr is IGNORED by Word 2024 (.docx, .doc, .rtf, footnotes and endnotes) [W1, W2]; Word 2019 counted from it (PDF in the repository, 12 Nov: start 2 printed b, c) | import maps it to FTNNUM_CHAPTER, which restarts at outline level 1 headings, not at sections (UpdateFootnote, GetAttrOutlineLevel() == 1): not the same thing, not used here | start + earlier in the section (as Word 2019) | reading unchanged (Open 1); we never WRITE a start there, as Word refuses it |
| eachPage | from 1 on each page, w:numStart 4 IGNORED; counts all footnotes on the page: a section that begins lower on the same page goes on (3, 4 after the 13, 14 of the section above) | FTNNUM_PAGE: SwPageFrame::UpdateFootnoteNum (ftnfrm.cxx) from 1, no offset, every footnote of the page except those of text sections with a number sequence of their own (IsOwnFootnoteNum) [v3]; DIFFERS: Word counts all | from the start; per section run in the Pages view | the start as for eachSect; counted over the whole page, whatever the section. The flow view has no pages: counted like each section, as now (docs/UNSUPPORTED-FEATURES.md) |
| bare w:sectPr | decimal / lowerRoman, 1, continuous; settings.xml's numFmt, numStart, numRestart ignored, and dropped by Word at its next save | settings.xml not used for numbering either (SettingsTable.cxx: only EdnProps_pos) | same as Word | unchanged |
| custom mark | not measured in these runs | no number (GetNumStr() not empty) | no number | unchanged |
| hebrew1 | 1-392, then again from 1 (393 = alef); tet-vav / tet-zayin at 15 / 16 (420 notes in one section) | - | cycle of 392 | unchanged by hand comparison of [W2] (390, 399, 499, 783, 1000, 5784, 16381; hebrew2 69, 89, 390, 399, 500, 783); a harness test compares every label |
| reference in a tracked deletion, insertion or deleted row | COUNTED in every view: All Markup 1 2 3 4 5, No Markup 1 3 5, Original 1 2 4 5 [W2] | two numbers: GetNumber counts it, GetNumberRLHidden does not (IsFootnoteDeleted); GetViewNumStr takes the hidden one when the layout hides redlines | always counted | unchanged. DIFFERS from LO: the number is data, and the user compares with Word |

LO's per-section model, the one the command follows: SwFormatFootnoteEndAtTextEnd on a section, FTNEND_ATTXTEND_OWNNUMSEQ (own sequence, offset + 1:
ftnidx.cxx SwUpdFootnoteEndNtAtEnd::GetNumber) or OWNNUMANDFMT (own format too: atrftn.cxx GetViewNumStr). The innermost such section wins (FindSectNdWithEndAttr).
DIFFERS: Word sections do not nest, so ours is the one section holding the note's block; prefix and suffix have no place in Word's data.
LO's docx import does not use that model: all w:sectPr values go into the one document setting, the last read wins (DomainMapper.cxx LN_CT_NumFmt_val, numStart /
numRestart); its export writes one setting everywhere. So docx per section is Word's data only, and a read-back in LO cannot confirm it.

## 2. What is written (data: Word [W1])
| Change | Word writes | Ours today | Ours after |
|---|---|---|---|
| a value in one section | that w:sectPr's footnotePr / endnotePr | the same | the same |
| settings.xml's numFmt, numStart, numRestart, pos of footnotes | always the FIRST section's: written when section 1 is among the changed ones (whole document, or a selection over sections 1-2), untouched for section 2, 2-3 or the last one; whole document hebrew1 and then section 2 decimal: stays hebrew1 [W1, W2] | the LAST section's, copied at every save | the first section's, set in the same step when section 1 changes; MirrorNotePropertiesInSettingsLocked goes |
| which children | only values that are not the default, order pos, numFmt, numStart, numRestart; the endnotes' "decimal" IS written (their default is lowerRoman) | numFmt always | as Word; all defaults = no element (set back to the defaults: Word removes it [W2]) |
| whole document | every w:sectPr, and settings.xml as above, before its w:footnote list | every w:sectPr | as Word, in the one step |
| a selection over several sections, from anywhere in one to anywhere in another | every section it touches; a caret: its section [W2] | no such choice | as Word |
| footnote position (beneathText) | the section's w:sectPr | same | same |
| endnote position | settings.xml w:endnotePr w:pos ONLY, whichever section it was set from; it holds for the whole document. A w:pos in a w:sectPr is kept but has no effect (sectEnd there alone: printed at the document's end) | read from and written to the sections | read from and written to settings.xml; a stray w:pos in a section stays as it is |
| start with eachSect / eachPage | refused: "must start at 1 if numbering is not continuous", in either order [W2] | accepted | start becomes 1 and is not written |
| start 0 | allowed (0 to 16383; 16384 refused) | refused (from 1) | allowed |
| endnotes each page | refused | refused | unchanged |
LO: endnotes at the section's end also come only from settings.xml (SettingsTable.cxx LN_CT_EdnProps_pos, m_bEndnoteIsCollectAtSectionEnd; PropertyMap.cxx applies it to
all sections). Its export writes sectEnd from the first section, and into footnotePr too (WriteFootnoteEndnotePr): not copied, Word's data decides.

## 3. The pane (behaviour: LibreOffice's dialog docfnote.cxx; Word where LO has no such choice)
- Restart other than continuous: "Start at" shows 1 and is disabled (SwEndNoteOptionPage::NumCountHdl). As LO, and what Word enforces.
- "Apply to: whole document / this section": shown when the document has 2 or more sections. LO has no such choice in this dialog (its per-section page is
  uiregionsw.cxx SwSectionFootnoteEndTabPage: read by the source checker, not by me; there a restarting section MAY begin at another number, in Word's data it may not). Opens on "this section" with that section's values; a selection over several
  sections: those sections, opening with the values of the section where the selection starts.
- The endnote position is always the whole document's: "this section" does not change that.
- OK with nothing changed writes nothing (LO SetFootnoteInfo / SetEndNoteInfo: return when equal). Footnotes and endnotes changed by one OK are TWO undo steps, as LO
  (one per kind, no group around the dialog) and as ours today.

## 4. Redraw (behaviour LO, speed VS Code)
- LO: per page, a note is set again only when its number differs (UpdateFootnoteNum: nNum != nOldNum). For every other numbering UpdateAllFootnote sets every note
  again without comparing (docftn.cxx: from SetFootnoteInfo only when the new numbering is not per page [v3], from SetEndNoteInfo when the start changes), and a new format does so too (bExtra). SetNumber then redraws only
  the reference's paragraph and the note (InvalidateNumberInLayout). A new footnote position removes and lays out all footnotes (AllRemoveFootnotes: body not read).
- Ours: labels before and after are compared for the notes of the changed sections. DIFFERS, for speed (windowed drawing: a book has thousands of notes, only the shown
  ones are drawn). A section's change never moves another section's numbers (Word counts by document position, table 1), except numbering per page in another
  section: a longer label can move a line to the next page. So per-page numbers are given after layout, on every page laid out again.
  The blocks whose labels differ are told as ChangedBlocks (at most 4096 ranges, else the whole), for the edit, undo and redo; the page redraws only those, shown ones
  first, and lists the notes again. One pass over the sections' note references (index records, no text read, no cache).
- Fields showing a note's number: LO updates them all at once (SetFootnoteInfo -> UpdateRefFields). Ours: NOTEREF is computed when its block is drawn, but the index
  does not know yet which blocks hold one. The fields worker plans records of REF / PAGEREF / NOTEREF by block and bookmark (wip/fields); one method of ours, "blocks whose
  NOTEREF names a bookmark on a changed note", will use them. Until then: only the blocks drawn now that hold one are drawn again, the others when shown. Never the whole document.
- More than 4096 ranges: told as "all labels": shown blocks are drawn again, the rest when shown; laid-out pages are kept and shifted, never dropped.
- Work per action (canon "a small change costs a small change"): a changed value = one pass over the note references of the changed sections, drawing only those whose label
  differs and are shown; a footnote's place = no labels, the pages with footnotes of those sections, shown first; an endnote put in or deleted with endnotes at the section's
  end = the sections after it (prefix sum), pages only until the page starts agree again; typing in a block = nothing here.
- Pages view: needs paged-view changes (not mine to edit yet): eachPage from 1 across sections on one page; "below text" and endnotes at the section's end are not drawn today. For "below text" LO is
  no model (DomainMapper.cxx LN_CT_FtnProps_pos: ignored; its own "end of document" is something else): only Word.

## 5. Tracked deletions
Word counts every auto-numbered reference in every view (table 1), so the formula stays, no view passes another count, and the index needs no flags for numbers.

## 6. Step, undo, journal
Shared step of wip/part-steps: the sections' splices (local index path, as today) + SetSetting for settings.xml, one undo step, also across a save. The edit is journaled by its
own paragraph code with the target sections as block numbers. An older app cannot read the new code; so FormatVersion rises (Open 2).

## 7. Pages view (later: after Layout has landed; paged-view is not touched before)
a. Endnotes at a section's end.
- Data: only settings.xml's w:endnotePr w:pos decides, for every section at once (Word [W1]; LO the same: PropertyMap.cxx:803 takes it from the one
  setting GetEndnoteIsCollectAtSectionEnd; DIFFERS: ApplySectionProperties runs only for CONTINUOUS sections, :1758, so LO gives none after a next-page break; Word does, and decides). A w:pos in a w:sectPr decides nothing.
- Place: Word prints them right after the section's text, above the page's footnotes [W1]. LO: the notes stay in the section's own frame (sectfrm.cxx CalcEndAtEndFlag,
  CollectEndnotes / lcl_FindEndnote: in the columns of the section and its follows), under its text (ftnfrm.cxx GetVarSpace: the bottom of the last content is the deadline).
  Measured in Word (run 51424113247): a section in two columns has its endnotes in its own two columns, balanced (4-6 left, 7-9 right), also with a continuous break
  after it, the next section's text below them; a section without endnotes has nothing; 60 endnotes go on over the pages, above each page's footnotes. As LO's columns.
- Ours today: pagedEndnotes.ts withEndnotes puts all of them after the last body block. Ours after: each section's endnotes are rows right after its last block and belong to
  its section (its columns). Row <-> block by a prefix sum over the sections (memory by sections, not notes); body blocks keep their own numbers for editing, caret and
  selection. The service gives the number of endnotes per section; the notes' text is still read a window at a time. One separator line per section that has endnotes.
- docEnd stays as now.
b. Footnotes under columns. LO findfrm.cxx SwFrame::FindFootnoteBossFrame: the notes go to the PAGE when the text section's columns are balanced and footnotes are not
  collected at the section's end (the setting this needs is on for a .docx: DomainMapper.cxx:146, found by the checker); otherwise to the COLUMN holding the reference, in its
  width. A single column goes to the page. The import makes columns unbalanced for the last section, before a break that starts a page, and with noColumnBalance
  (PropertyMap.cxx:905, :1938). Ours: across the page always; after: as LO.
  A reference in a table is taken from the table's place. Columns on the page style (no text section could be made, PropertyMap.cxx ~1929): always the column. A document of one
  section in columns is the last section, so unbalanced: the column.
c. Per-page numbers over two sections of one page (table 1), and "below text" (Word only).

## Open
1. DECIDED (coordinator): a restarting section with a start other than 1 is still read from its start; named in NOTES.md (Word cannot write it, its versions differ).
2. DECIDED: the journal's number rises; the coordinator gives it at landing.
3. NOTEREF redraw: with the fields worker.
