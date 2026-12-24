# Section breaks (design, fourth version, 2026-12-24: Word's cells filled in)

The file's structure as Word writes it and our gaps: KitveiHakodesh/docs/SECTIONS-MILESTONE.md sections 1 and 2, app wip/sections. Section 3 below is the same text as there.

## 3. Rules: LibreOffice's code, what Word writes, ours

Paths are under sw/source of LibreOffice 519be9d0; `DCOM` = core/doc/DocumentContentOperationsManager.cxx. Which one decides:
- **[cmd]** what a command does, and layout: LibreOffice's code decides. Word's column is only there to name the difference.
- **[data]** what the file means and how it is written: Word decides (case names in brackets; runs: insert-* 51458179129, delete-* 51458193770, all others 51458209844).
  LibreOffice's import code is cited there only as information; it guesses about the file, so it settles nothing.

The two models. LibreOffice keeps a page break's setup on the FIRST paragraph AFTER it (RES_PAGEDESC, a page style); a continuous
section is a text section (SwSectionNode) lying INSIDE a page style's pages. The .docx keeps a section's setup in the LAST paragraph
of the section. So "the paragraph after the break holds page style X" is, in the file, "the section that starts there has X's
w:sectPr, which stands at that section's end".

### 3.1 Insert a next page / even page / odd page break

| Step | Decides | LibreOffice | Word | Ours |
|---|---|---|---|---|
| Where refused | cmd | the dialog's page break is off in frames, headers, footers and footnotes (ui/chrdlg/break.cxx:191 `CheckEnable`); after a folded heading (uibase/wrtsh/wrtsh1.cxx:190 `lcl_IsAllowed`) | not probed | refused in headers, footers, notes, text boxes |
| A selection | cmd | deleted first, unless in a table (wrtsh1.cxx:1015 `InsertPageBreak`) | NOT deleted: the break goes in at the selection's start [insert-over-selection] | as LibreOffice, same undo step |
| At the caret | cmd | the paragraph is split (`SplitNode`, DCOM:3469); at its start an empty paragraph stays before | the same [insert-start, insert-inside, insert-end, insert-document-start, insert-document-end]; both parts keep style, spacing and direction, and the empty one before a heading stays a heading [insert-heading-start, insert-heading-inside, insert-rtl]: an empty paragraph before at a paragraph's start, an empty one after at its end | as LibreOffice; the part before the caret holds the new w:sectPr |
| List number of the part before | cmd | taken off when that part is empty (core/docnode/ndtbl.cxx:4545 `ClearLineNumAttrs`) | it keeps its w:numPr but is not counted: labels 1., (1.), 2., 3. [insert-list-start]; with text before the caret it counts [insert-list-inside] | as LibreOffice |
| In a table | cmd | nothing is split; the page style goes on the OUTERMOST table, so the break comes before the whole table (DCOM:1426 `lcl_InsAttr`, the FindTableNode loops) | the table is split before the caret's row; between the two tables a new empty paragraph holds the w:sectPr [insert-in-table]. Before a table's first cell: such a paragraph before the table [insert-before-table]; in the paragraph after it: as anywhere [insert-after-table] | as LibreOffice, no extra line: the paragraph already before the outermost table takes the w:sectPr; a new empty one only at the document's start, after another table, or when the paragraph before already ends a section |
| Setup after the break | cmd | the page style picked in the dialog; none picked: only a page break | the current setup on both sides; notes, line numbers, w:vAlign, w:bidi and w:titlePg too [insert-with-notes, insert-rtl, insert-with-headers] | DIFFERS: no list of page styles in a .docx, so the setup stays the same on both sides |
| Page numbers | cmd | go on, unless a number is given (`SwFormatPageDesc::SetNumOffset`) | start AGAIN: w:pgNumType with its w:start is on both sides [insert-with-headers] | go on, as LibreOffice: w:start stays with the section before only, w:fmt on both sides. DIFFERS from Word |
| Which w:sectPr is where | data | - | the part before keeps the old w:type (evenPage stays), the part after gets the new kind's (oddPage) [insert-middle-section]; next page is written without w:type [insert-twice] | the new w:sectPr (before the break) is a copy of the current one, w:type included; the current one, now after the break, gets the new kind's w:type |
| Header / footer references | data | - | on the w:sectPr before the break; the one after has none [insert-with-headers, insert-with-headers-continuous] | they go with the w:sectPr before the break; the one after has none and inherits the same ones |
| Even / odd | data | - | w:type evenPage / oddPage [insert-start, insert-end] | the same |
| Undo | cmd | one group (`StartUndo(UI_INSERT_PAGE_BREAK)`) | - | one step |

### 3.2 Insert a continuous break [cmd]

Word: as 3.1 with w:type continuous on the part after [insert-inside-continuous, insert-with-headers-continuous].
No LibreOffice command found. Its Insert Section with only a caret makes a new EMPTY section (core/docnode/ndsect.cxx:147
`InsertSwSection`, the branch without a mark), not one that reaches on.
Ours: 3.1 with w:type continuous. DIFFERS, reason: a .docx section always reaches to the next break.

### 3.3 Delete a break [cmd]

LibreOffice, every way: the text AFTER the break takes the setup from BEFORE it. Word: the opposite, seen in:
- Delete at the end of the section before [delete-key-2, delete-key-3]: the later section's setup and w:type stay; the references of the section before
  move onto it (it had none of its own).
- A selection over the break [delete-selection-over]: the same.
- Backspace at a section's start never deletes the break: Word steps over it and deletes what is before. With text there one character goes
  [delete-backspace-in-text-2, -3]; an empty paragraph goes and its w:sectPr moves to the paragraph before it [delete-backspace-2, -3, delete-headers-*].
  Ours: LibreOffice's Backspace (below), so there the break goes. DIFFERS from Word.
- Not made in Word: a deletion where the later section has headers of its own (the delete-headers-* cases use Backspace, so their breaks stayed).
Decided (coordinator, 2026-12-23): LibreOffice's result, written as normal Word data. The user is told; the choice sits in ONE
function, so that Word's result can be picked instead.

Two ways to delete, kept apart:
- **The break's own command** (uibase/docvw/PageBreakWin.cxx:340): page style and break come off the first paragraph after; NO text
  is joined. Ours: the w:sectPr goes out of its paragraph; the paragraph goes too when it is empty and is not the document's only one.
  DIFFERS there: in LibreOffice an empty paragraph would stay; in ours it is mostly there only to hold the break.
- **A key or a selection** (uibase/wrtsh/delete.cxx:139 `DelLeft`, :288 `DelRight` -> core/edit/eddel.cxx:136 `Delete` -> :36 `DeleteSel`
  -> DCOM:2407 `DeleteAndJoin` -> :4562 `DeleteAndJoinImpl` -> core/doc/docedt.cxx:360 `sw_JoinText`): the two paragraphs are joined.
  - Normal join: the paragraph before stays, the one after goes with its page style.
  - `bJoinPrev` (docedt.cxx:329 `sw_GetJoinFlags`: the selection starts at a paragraph's start and does not end at the last
    paragraph's end): the last paragraph stays, its RES_BREAK / RES_PAGEDESC are reset and the first one's put on it.
  - Either way the result has the setup of the paragraph where the selection STARTS. Ours: the same join, as our editor has it.
- **What Backspace does first** at a paragraph's start (uibase/docvw/edtwin.cxx, KEY_BACKSPACE, 2048 on): it takes off the indent
  (`TryRemoveIndent`), or the list level or number; only a later press joins, and so deletes the break. Ours: the editor's own Backspace
  order stays in front of the break rule; what it lacks of LibreOffice's goes to its owner, not into this work.
- **Next to a table**, keys: Backspace in the paragraph after a table, or in the first cell of a table that starts a section, does nothing
  (`DelLeft`: the caret would enter or leave the table). Delete at
  the end of the paragraph before a table does nothing, but an EMPTY paragraph there goes (`DelRight` -> `DelFullPara`, DCOM:2211), and a
  page style it holds is put on the table, over the table's own. So:
  - its section has other paragraphs before it: it holds no page style, the table keeps its own, the break stays. Ours: the w:sectPr
    moves to the paragraph before; if a table stands there, the empty paragraph stays (a .docx section cannot end in a table).
  - it is its section's only paragraph: its page style replaces the table's, so the break between them goes and its setup wins. Ours: 3.3.
- **Tables put in or deleted whole** at a section's start: the break stays (core/docnode/ndtbl.cxx: inserting moves it from the paragraph to
  the table, 466 on; `DelTable` moves it to the paragraph after, 2146 on). In ours nothing has to move. DIFFERS: when another table follows
  the deleted one, `DelTable` moves nothing and the break is lost; ours keeps it (nothing asked for its deletion).

**What is written.** Sections S0 | S1 | ... | Sn | rest. The deletion starts in S0 and takes the breaks up to Sn's start (n = 1 for one break).
1. S0's w:sectPr takes the place of Sn's, with S0's w:type (that is how S0 starts). S0..Sn-1's own places go with their paragraphs.
   If Sn is the document's last section, its place is the w:sectPr at the end of w:body, which has no paragraph: only that element is
   replaced. A body without one gets it, as the page setup command does now (`SetPageSetupLocked`).
2. Sections right after Sn that lay on Sn's pages go along. Which those are: the headers design's rule 5b (type continuous, the same orientation
   as the one before, no header / footer reference of its own). In each, the page's own elements (w:pgSz, w:pgMar, w:pgBorders, w:paperSrc)
   that are equal to old Sn's take S0's; its columns, numbering and anything set differently stay. Its own w:titlePg stays too: in
   LibreOffice the first page belongs to the page style, so to S0; in the file it is that section's own data, as in the headers design.
3. For each of the six header / footer kinds: the first later section that did not go along and shows that kind, and has no reference
   of its own, is compared: the part it showed before the command against the part it would show now. Different: it gets a reference
   of its own to the part it showed before (the same r:id, no copy). Those after it inherit from it. As it compares what was shown with
   what would be shown, it does not matter through how many deleted sections the part had come down.
   "Shown" is judged by the state BEFORE the command (headers design, 5c): first only where that section's w:titlePg is on, even only with
   the document's "different odd and even" on; with either off, what those pages showed is the section's default. The command changes
   neither flag of a section that did not go along; the document's odd / even flag never changes. S0's w:titlePg comes with its w:sectPr.
   This is ONE function shared with the headers work (their 5b), agreed with them before either side builds it.
4. The later sections' own w:type stays.

LibreOffice has no step 3: there each page style holds its own headers. The step makes the file show what LibreOffice would show.

**Continuous.** In LibreOffice a key joins one paragraph and the text section stays round the rest (core/docnode/node.cxx:1872 `CanJoinNext`
steps over section nodes); Remove Section (ndsect.cxx:511 `DelSectionFormat`) keeps the text, which then has the page style's setup around it.
Ours: 1 to 4 above, so the text takes S0's setup, columns included. DIFFERS, reason: a .docx has no surrounding setup below S0's;
with S0 in columns, LibreOffice's result would need a new break where one was deleted.

### 3.4 Deletes that touch a section's edge [cmd]

- Text only, up to the paragraph's end but without its mark: the paragraph stays, empty if need be, and so does the break.
- A selection that takes the mark of a section's last paragraph (from its start to the start of the next one): the break is deleted, 3.3. In
  LibreOffice too: `bJoinPrev` puts the first paragraph's page style, here none, on the next section's first paragraph.
- The same where that paragraph is the section's ONLY one: LibreOffice then puts this section's page style on the next paragraph. Ours:
  3.3 with S0 = this section. Its setup wins over the next one's.
- Joins, typing and Enter inside a section keep its w:sectPr on its last paragraph (there today).

### 3.5 With track changes on [cmd]

Word [data]: a new break is `<w:rPr><w:ins/></w:rPr>` in the pPr that holds the w:sectPr, no mark on the w:sectPr itself [tracked-insert, tracked-insert-start].
A change of setup is `<w:sectPrChange>`, last child of the new w:sectPr, holding the old one [tracked-setup]. Not made: a tracked deletion of the break
itself; [tracked-delete] used Backspace, which marked the paragraph mark before it (`<w:rPr><w:del/></w:rPr>`) and left the break.

LibreOffice: a delete is only marked (DCOM:4415 `DeleteAndJoinWithRedlineImpl`): no join; the page style stays until accepted.
Ours for now: the break commands are disabled while tracking is on, and the disabled command says why (string he + en). Keys and
selections over a break are refused with the same text. To be agreed with the track changes work.

### 3.6 Page setup: "This section", "This point forward", "Whole document"

[cmd] LibreOffice changes the page style, so all its pages; "from here" is a page break with another style (uibase/shells/textsh1.cxx:398
`InsertBreak`). [data] Word, in a document of one section:
- "This point forward" [apply-setup-1]: a next page break at the caret; only the part after has the new margin.
- Selected text [apply-setup-3]: a next page break before and after it; the part after the selection has the old setup.
- Whole document [apply-setup-4]: the one w:sectPr changed, no break.
- Whether "point forward" also changes later sections: not made (no case had any).
Ours: this section = its w:sectPr and those of the sections on its pages (3.3, 2). This point forward = 3.1, then this section.
Whole document = every w:sectPr. One undo step each. Later sections stay as they are: LibreOffice's new page style ends at the next page style.
LibreOffice's model for "this page only" and for a selection: Insert Landscape Page (uibase/shells/textsh1.cxx:957
`FN_INSERT_LANDSCAPE_PAGE`): a break after the selection with the old style, then one before it with the landscape style, one undo step.
Ours for "Selected text" the same way; the landscape command itself is the plan's last phase.

### 3.7 Columns for a selection

[cmd] LibreOffice (ui/frmdlg/column.cxx:260 `OkHdl`): Apply to Selection acts only with more than one column and makes a text section round the
selection (uibase/dialog/regionsw.cxx:40 `InsertRegionDialog` -> `InsertSwSection`): the first and last paragraphs are split where the
selection cuts them; refused where it overlaps other sections partly (ndsect.cxx:378 `IsInsRegionAvailable`). Undo joins the split
paragraphs again (core/undo/unsect.cxx:129).
Ours: a continuous break before and after the selection, split and refused as LibreOffice; no break where the selection starts or ends
at a section's edge. [data] Word writes the same:
- Three sections, the second and third continuous, w:cols w:num="2" on the second only [apply-columns-3].
- A paragraph cut by the selection is split [apply-columns-part-of-paragraph]; w:titlePg is on all three, references on the first only
  [apply-columns-with-headers].
- DIFFERS: where the selection starts at a paragraph's start, Word leaves an empty paragraph holding the w:sectPr; ours puts it in the paragraph before.
- "This point forward" [apply-columns-1]: one continuous break. Whole document [apply-columns-4], and columns set on a selection by the object model
  [columns-selection-object]: no break.
How columns are filled is layout, so LibreOffice decides (core/layout/wsfrm.cxx:3919 `SwLayoutFrame::FormatWidthCols`): a section's columns
get the least height at which everything fits, found by trying heights between the last one that was too small and the last one that fitted;
not over what the page has left. With "don't balance" it takes the page's rest and only gives back what is empty in every column.
What switches balancing off when a .docx is read (writerfilter/dmapper/PropertyMap.cxx): w:noColumnBalance, or the document's last section
(:904), and every section followed by one that starts a page (:1936, "effectively page-breaks"). Ours (`sectionColumns`, pagedGeometry.ts) has
the first two and lacks the third: told to the Pages view's owner. An insert or a delete of a break so also changes how the columns before
it are filled: the section BEFORE the break is laid out again too.

### 3.8 Paste of text holding a break

[cmd] LibreOffice (DCOM:5207 `CopyImplImpl`, its end): page styles inside the copied range come along on their paragraphs; the break that the
destination's first paragraph had goes back on the first pasted one. A copy from the document's first page drops the first copied
paragraph's page style and break when the source has none visible there (about DCOM:5617).
From another document LibreOffice brings the page style with its headers and footers, unless one of that name is there already
(core/attr/swatrset.cxx, the RES_PAGEDESC part -> core/doc/docfmt.cxx:1446 `SwDoc::CopyPageDesc` -> `CopyHeader` / `CopyFooter`).
[data] Word:
- The pasted w:sectPr ends the part before the paste's rest, with the source's margins [paste-with-break, paste-break-only].
- Its w:type is not the source's: the source section had none (next page), the pasted one is continuous, as the section it was pasted into
  [paste-with-break]. So a w:type stays with the start it belongs to.
- Headers in the same document: the pasted w:sectPr gets references to NEW copies of the parts it showed; the section after keeps its own
  [paste-with-headers].
- From another document: header and footer parts come along; the section after, with none of its own, then shows them too [paste-to-other-document].
Ours: the w:sectPr inside the pasted range comes along, and its text keeps its setup; w:type as Word writes it. Within one document it gets references to the
same parts it showed (no copies: DIFFERS from Word, the pages look the same until one is edited; to be decided with the headers work), and step 3 of 3.3 runs for the
sections after. From another document the parts come along, as in LibreOffice and Word (corrected: this said they are left out); step 3
runs there too, so what stood there keeps its own headers, as in LibreOffice. DIFFERS from Word.

### 3.9 Writing [data]

Element order: CT_SectPr's, as our order tables have it. A w:sectPr stands in the last paragraph of its section, in a paragraph of its own
where the section ends in a table; none inside a table (Word: [insert-in-table, insert-before-table]).

More that Word writes [data]:
- The first section keeps a w:type of its own (oddPage) [section-start-kinds].
- Line numbering from 4 is w:lnNumType w:start="3": one less than shown [section-line-numbers].
- Endnotes held back in a section: w:noEndnote; endnotes at section ends: w:endnotePr w:pos sectEnd in settings.xml [section-endnotes-at-end].
- Chapter numbers: w:pgNumType w:chapStyle="1" [section-chapter-numbers]. Page borders on one section only: w:pgBorders w:offsetFrom="page" [section-borders].

### 3.10 Read for information, and not read

Read, settles nothing (LibreOffice's import and export): writerfilter/dmapper/PropertyMap.cxx 440-2185, DomainMapper.cxx 4845-4900 (a
paragraph holding only a w:sectPr is dropped, with exceptions, so in LibreOffice a key there joins with the paragraph before it; ours
joins with the empty one first), the section writers of filter/ww8.
Checked by the source checker (a8f9091259507c138, 2026-12-23): 3.1 to 3.4 hold, with its points 1 to 4 written in above. Word's cells and our
engine were not part of that. Its soffice run of the deletes is still queued.
Undo of a delete puts both paragraphs' attributes back, page style included (core/undo/undel.cxx `SwUndoDelete::UndoImpl`).
Not read: table splits with a page style (ndtbl.cxx), the layout of even / odd blank pages (core/layout), block and multiple selections.
[MS-OI29500]: host not reachable.

### 3.11 A list paragraph that ends a section [data for the count, layout for the line]

Word: run 51504212731, case names in brackets; the labels are those of the items after it ("one", the paragraph, "three", "four"), read from Word's
own list strings and from its PDF. LibreOffice: 24.2.7 on the same files, labels and places read from its PDF. Code: writerfilter/dmapper/DomainMapper.cxx
`lcl_utext` (bRemove, bNoNumbering). Ours: wip/section-mark-number.

| What the paragraph holds besides the w:sectPr | Word | LibreOffice | Ours before | Ours now |
|---|---|---|---|---|
| nothing [empty-mode-11, -12, -14, -15, empty-continuous-mode-11 to -15, empty-by-style, empty-spacing] | 1. - 2. 3. | the same | 1. 2. 3. 4. | as both |
| nothing, on another level [empty-level-2, empty-level-1-between-level-2] | "sub" is 1.; "sub" goes on with 2. | the same | the level is counted, or starts again | as both |
| a run without text, an empty w:t, a bookmark [empty-run, empty-text, bookmark] | 1. - 2. 3. | the same | 1. 2. 3. 4. | as both |
| only its mark is a tracked insertion or deletion [inserted-mark, deleted-mark] | 1. - 2. 3. | the same | not run | as both |
| text, a space, a tab, a soft hyphen, a picture (in line or anchored) [text, space, tab, soft-hyphen, picture-inline, picture-anchored] | 1. 2. 3. 4. | the same | counted | counted |
| a field, shown, empty or an index entry [field-shown, field-empty, field-hidden-entry] | 1. 2. 3. 4. | the same | counted | counted |
| hidden text, tracked text (put in or deleted) [hidden-text, inserted-text, deleted-text] | 1. 2. 3. 4. | the same | counted | counted |
| a column break [column-break] | 1. 2. 3. 4. | the same (`!bIsColumnBreak`, on purpose) | counted | counted |
| **a line break only** [line-break] | 1. 2. 3. 4. | **1. - 2. 3.** | counted | counted: OPEN, for the user |
| **a page break only** [page-break] | 1. 2. 3. 4. (the "2." itself is not printed) | **1. - 2. 3.** | counted | counted: OPEN, for the user |
| nothing, and its mark is hidden [hidden-mark] | "three" 1., "four" 3. | 1. - 2. 3. | not counted here | as LibreOffice; Word's is an oddity, not built on |
| the same empty paragraph without a w:sectPr [empty-paragraph-no-section] | 1. 2. 3. 4. | the same | counted | counted |

The label is not drawn at the uncounted paragraph in either, also where the paragraph takes a line.

**The two that differ: what in LibreOffice makes them so.**
- *Line break only: dropping the break is meant, losing the number is not mentioned.* `lcl_text`, character 0x0a: in the last paragraph of a section the break is
  put aside (`deferBreak(LINE_BREAK)`). `lcl_utext`, at the paragraph's end: "Clear "last" one linebreak at end of section". Nothing is left in the
  paragraph, so bRemove holds and its numbering goes with it. From commit 19bca24486, tdf#126287 (2022): with a line break, a paragraph end and a section end
  at the very bottom of a page, Word ignores the line break, so as not to make an empty page. Test there: tdf126287.docx in ooxmlexport17.cxx. e00479404a,
  tdf#161318 (2024), took breaks with w:clear out of it. Neither message speaks of numbers.
- *Page break only: falls out of the removal.* Character 0x0c: `deferBreak(PAGE_BREAK)`. At the paragraph's end it is used only when the document has
  w:splitPgBreakAndParaMark; otherwise it stays aside, so the paragraph counts as unchanged, bRemove holds, and `lcl_startParagraphGroup` puts the break on
  the next paragraph. No comment, bug number or test about it found in that function.
- The numbering is taken off with the comment "tdf#97417 delete numbering of the paragraph, it will be deleted anyway, and the numbering would be copied to the
  next paragraph": it guards the removal, it is no rule about lists.
- What to ask the user: as Word (as it is today), or as LibreOffice. In a file made by Word the reader sees Word's numbers only with the first.

**Does it take a line?**

| Place | Word | LibreOffice | Ours |
|---|---|---|---|
| after another paragraph [empty-*, also with spacing 24 pt and a 36 pt mark] | no | no (removed) | **yes, 13.8 pt**, its spacing too ([empty-spacing] 89.4 pt) |
| first in the document [first-in-document] | yes | yes (`bSingleParagraph`: kept, numbering off) | yes |
| alone in its section [only-in-its-section] | yes | yes, the same | yes, the same |
| right after a table [after-table] | yes | **no** (nothing in bRemove asks for a table) | yes, as Word |

Ours: the Pages view on Word's own files, local Chromium, master's paged-view (places read from the page). So everything after such a paragraph stands one line too low,
and a full page can push it onto a page of its own. Also in ours, [page-break]: "three" starts page 2 one line down (85.8 pt); Word and LibreOffice at the top (72).
Fix, not built (paged-view is not to be touched yet): the paragraph takes no height when it holds nothing, the block before it is a paragraph, and that one is in the same
section. The service knows all three when it draws the block, so it can say so on the block (a class), and paged-view only gives that class no height; after a table,
at the document's start and alone in its section it keeps its line. After a table is Word against LibreOffice: Word's proposed, as it is today. Corpus: the probe's
empty-mode-15, empty-spacing, first-in-document, only-in-its-section, after-table and page-break .docx, beside paged-view/playwright/layout-corpus.txt.
Known already in NOTES.md for a centred page (`holdsNothingShown`): there the paragraph does not count.

**Edits in ours.**
- First letter typed in such a paragraph: it is an item from then on, gets its label, and the items after it go up by one. Last letter deleted: back. A letter
  between those changes no number. Undo and redo the same. LibreOffice's own typing has no such rule: after the import the paragraph is gone, so there is nothing to type in.
- Replace All that empties such paragraphs: the same, numbers after them move.
- These go through the splice path, not the fast path for typing, so the list states at the index's anchors follow; the body is not scanned again.
- NOT DONE, app: the page is not told that the numbers after changed. `renumbersLists` in useNotebookDocument.ts is set only for list, indent and note actions, so items
  already drawn keep their old numbers until they are drawn again (read in the code, not run). Needs `RenumbersFrom` on the answer to a direct edit too, as undo has it.

.doc and .rtf count by code of their own (DocBinaryBlockScanner `OnParagraphEnd`, RtfRandomAccessIndexBuilder `ParagraphEnd`) and are changed the same way.
Word's own .doc and .rtf of the same cases, drawn by us: Word's labels in every case. LibreOffice on those files (mark-lo2): the same for the empty paragraph,
except [first-in-document] in .rtf, which it counts; what Word shows when it opens its .rtf again was not probed.

## Engine (FastDocView: step 1 on wip/sections)

- New files: DocxSectionBreakEditor.cs (the block texts), DocxWindowedDocument.SectionBreaks.cs (the commands). Edits: `DocxInsertSectionBreak(block,
  offset, kind)`, `DocxDeleteSectionBreak(section)`. A key or a selection over a break goes through the paragraph join we have, which today
  refuses there (DocxParagraphEditor.cs:481, 497), and then writes steps 1 to 3.
- One function decides whose setup stays: `DocxSectionBreakEditor.SetupAfterDelete(before, after)`, also for accept / reject of tracked changes. One shared function `KeepShownReferences(before, after)` for step 3.
- Undo: the shared step (wip/part-steps, `StepLocked`): the splices in one step; undone and redone together.
- Index: section records are already carried in the block record tree (`DocxBlockRecordTree.SectionRecord`), but `BlocksStayLocalLocked` and
  `TryIndexSpliceLocked` give up (whole rescan) when the number of w:sectPr in a splice changes. Change: records of the new blocks are put in, of the old
  ones taken out; a new record's inherited stories come from the record before it, and later records change only as far as step 2 and 3 reach.
  Note numbers restarting per section are made again (`sectionMoved`), as now.
  A record also holds what the scanner took from the section BEFORE (DocxBodyBlockScanner.cs `SectionLayout`, `SectionStories`): the start kind of a continuous
  section after another orientation, of nextColumn, and the inherited stories. So the records after a change are worked out again until one
  comes out as it was. The body's w:sectPr is a block of its own, the last one.
  A w:sectPr may hold an older one (w:sectPrChange, [tracked-setup]): the scanner skips it.
- What each action's work is proportional to:
  - insert / delete a break, change of setup: the blocks of the splice, one read of the section before, and the ends of the sections after it until one
    comes out unchanged. At worst the sections that really changed.
  - `KeepShownReferences`: for each of the six kinds, up to the first later section that has its own or did not go along.
  - undo / redo: the same splices, so the same. Save: as today; section records add nothing to it.
- Test: random inserts and deletes of all four kinds with headers, tables put in and deleted at a section's start, `LiveIndexMatchesFreshScan` after each, undo and redo to the same bytes,
  `WholeRescansForTest` unchanged. Speed on 50,000 paragraphs beside Monaco in one CI run.
- **Proof of the delete rule** (seeded random files, as the track changes design has one): 2 to 8 sections of all kinds, own / inherited / missing
  headers and footers of the three types, w:titlePg on and off, odd / even on and off, sizes, margins, columns, tables at the edges, a body
  without w:sectPr. One break or several deleted, by the command, a key or a selection. What each section shows on a first, an odd and an
  even page (part, paper, margins, columns) is worked out from the saved file by a separate plain reader, not by the editor's code:
  - every section that did not go along: the same before and after; the sections that did: S0's page, their own columns;
  - undo: the document's bytes as before; redo: as after; the schema check passes.
  Then a sample of these files in CI, laid out in pages: Word and LibreOffice show the same headers and paper on the pages after.
- Pages view and app menu: not before the coordinator says so.

## Phase 1 code against Word's cases

Phase 1 holds only the index's section records; it writes no break. So Word's commands are not in it yet. What it reads:
- the same as Word's files: a w:sectPr without references shows those of the section before; without w:type it starts a next page; a w:sectPr
  with only w:sectPrChange differences reads its new values; the first section's own w:type is kept.
- An empty list paragraph that only holds a w:sectPr was counted, unlike in Word [insert-list-start]: done on wip/section-mark-number (3.11).

## Phase 2 plan (nothing built; waits for the coordinator)

**Needs first, on master:** phase 1 (wip/sections); the undo step over several places (wip/part-steps `StepLocked`), because a break changes two places: the
paragraph at the caret and the w:sectPr at that section's end, which gets the new w:type. For deleting: `KeepShownReferences`, agreed with the headers work.

**Order of the commands.**
1. *Insert next page, continuous, even page, odd page* at a caret in a body paragraph (3.1, 3.2). First because everything else needs breaks to work on, and it
   changes no page setup: both sides keep the same one. With it: selection deleted first, in a table (the break goes before the outermost table), at the document's
   start and end, its undo and redo.
2. *Delete by the command* on the break (3.3): no text is joined. Brings `SetupAfterDelete` and `KeepShownReferences`, each ONE function.
3. *Delete by key and by a selection over breaks* (3.3, 3.4): the join we have, then the same two functions. Last, as it adds the rules about tables and
   empty paragraphs.
Each lands only with: the random test against a fresh scan, undo to the same bytes, the schema check, Word and LibreOffice opening the result.
Refused with a text (he + en): headers, footers, notes, text boxes; all of it while track changes is on.

**What the service answers.** Today a direct edit answers with its blocks; undo and redo add `BlocksChanged` with `RenumbersFrom` or `IsWhole`, and `ReachOf` says
`IsWhole` for every changed w:sectPr. New, for both: `SectionsChanged` = the first changed section, how many it replaces, and the new ones (first block, page
setup, columns, start kind). Only the changed ones, so the cost is the change's. `IsWhole` is then no longer set for a break. `RenumbersFrom` when an emptied or
filled list paragraph moves the numbers (3.11).

**What the page needs** (paged-view and FastDocViewPagedView.vue; read, not changed):
1. *Sections and blocks told together.* `createSource().renumber(first, oldLast, newLast)` moves the sections' first blocks but cannot add or take out a section,
   and `PagedLayout.planBlocksChanged` reads `source.sections` when it lays out. So the changed sections go into the source in `renumber`, before `blocksChanged`,
   from the edit's own answer. The later refresh of the page setup work (`followSections`, wip) comes too late for this and is not needed for a break.
2. *A changed number of sections.* `followSections` pairs old and new sections by first and last block; with a break put in, the split section matches neither half,
   so both halves would be laid out again. With the changed sections named, only what follows is done:
   - next / even / odd page: from the page with the caret on. The text after the break moves to a new page, so its pages change up to the section's end; the shown
     pages first, the rest when idle, as now (SwLayAction `InternalAction` / SwLayIdle).
   - continuous: the section BEFORE it from its start on the shared page, when it has columns, as it is balanced now (3.7); then the text after, from the same page.
   - delete: the same, joined; where the setup changed, `sectionsChanged` over the blocks of the sections that took S0's page.
3. *Pages that shift:* blank pages for even / odd starts, page numbers and headers of the pages after are made again without laying their text out again.
4. *The line of the empty paragraph* (3.11): no height after a paragraph of its section; a break put in at a paragraph's start or end makes just such
   a paragraph, so without this every insert there would push the text down a line. To be done before command 1 is shown.
5. *The caret* goes to the first paragraph after the break, and the page with it is shown.
6. *The mark in the editing view:* `hr.section-break` is hidden on pages; with formatting marks on, a line with the break's name, as the view of the marks draws the others.

**The app.** Actions `sectionBreak` (kind) and `deleteSectionBreak` in FastDocViewOpenDocuments.Editing.cs; Layout > Breaks with the four kinds; names in i18n he + en;
shortcuts, if any, in shortcutRegistry.ts (scope docEditing); every window by `useHostWindow()`. Behind the dev gate.

**Checks.** 50,000 paragraphs, notebook-live beside Monaco in one run: insert and delete a break at the start, middle and end; click to paint and the longest frame.
A live check per kind on the page: pages, columns, headers shown, undo. Word both ways per kind.

**To decide before building:** who does the page's part (1, 2, 4), I or the pages' owner; and that the user is told that page numbers go on over a new break, unlike in Word (3.1).

## Steps

1. Index: section records in and out, with the random test. 2. Insert, four kinds. 3. Delete by the command. 4. Delete by key and selection. 5. Word both ways, schema, LibreOffice opens
the result: per section, start kind, size, margins, columns and shown headers. 6. Paste. 7. Page setup "apply to". 8. Columns for a selection (balancing: 3.7). 9. App and Pages view.
10. Insert Landscape Page, as LibreOffice's command (3.6).
