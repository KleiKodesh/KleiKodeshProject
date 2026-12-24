## 3. Rules: LibreOffice's code, what Word writes, ours

Paths are under sw/source of LibreOffice 519be9d0; `DCOM` = core/doc/DocumentContentOperationsManager.cxx. Which one decides:
- **[cmd]** what a command does, and layout: LibreOffice's code decides. Word's column is only there to name the difference.
- **[data]** what the file means and how it is written: Word decides (PROBE = waits for run 51422849320, case names in brackets).
  LibreOffice's import code is cited there only as information; it guesses about the file, so it settles nothing.

The two models. LibreOffice keeps a page break's setup on the FIRST paragraph AFTER it (RES_PAGEDESC, a page style); a continuous
section is a text section (SwSectionNode) lying INSIDE a page style's pages. The .docx keeps a section's setup in the LAST paragraph
of the section. So "the paragraph after the break holds page style X" is, in the file, "the section that starts there has X's
w:sectPr, which stands at that section's end".

### 3.1 Insert a next page / even page / odd page break

| Step | Decides | LibreOffice | Word | Ours |
|---|---|---|---|---|
| Where refused | cmd | the dialog's page break is off in frames, headers, footers and footnotes (ui/chrdlg/break.cxx:191 `CheckEnable`); after a folded heading (uibase/wrtsh/wrtsh1.cxx:190 `lcl_IsAllowed`) | not probed | refused in headers, footers, notes, text boxes |
| A selection | cmd | deleted first, unless in a table (wrtsh1.cxx:1015 `InsertPageBreak`) | PROBE [insert-over-selection] | as LibreOffice, same undo step |
| At the caret | cmd | the paragraph is split (`SplitNode`, DCOM:3469); at its start an empty paragraph stays before | the same (run 51422065303, cases insert-start, insert-inside, insert-end): an empty paragraph before at a paragraph's start, an empty one after at its end | as LibreOffice; the part before the caret holds the new w:sectPr |
| List number of the part before | cmd | taken off when that part is empty (core/docnode/ndtbl.cxx:4545 `ClearLineNumAttrs`) | PROBE [insert-list-start] | as LibreOffice |
| In a table | cmd | nothing is split; the page style goes on the OUTERMOST table, so the break comes before the whole table (DCOM:1426 `lcl_InsAttr`, the FindTableNode loops) | PROBE [insert-in-table] | as LibreOffice, no extra line: the paragraph already before the outermost table takes the w:sectPr; a new empty one only at the document's start, after another table, or when the paragraph before already ends a section |
| Setup after the break | cmd | the page style picked in the dialog; none picked: only a page break | the current setup on both sides (section 1) | DIFFERS: no list of page styles in a .docx, so the setup stays the same on both sides |
| Page numbers | cmd | go on, unless a number is given (`SwFormatPageDesc::SetNumOffset`) | PROBE [insert-with-headers] | go on: w:pgNumType w:start stays with the section before only |
| Which w:sectPr is where | data | - | section 1; PROBE [insert-middle-section] | the new w:sectPr (before the break) is a copy of the current one, w:type included; the current one, now after the break, gets the new kind's w:type |
| Header / footer references | data | - | PROBE [insert-with-headers] | they go with the w:sectPr before the break; the one after has none and inherits the same ones |
| Even / odd | data | - | w:type evenPage / oddPage (section 1) | the same |
| Undo | cmd | one group (`StartUndo(UI_INSERT_PAGE_BREAK)`) | - | one step |

### 3.2 Insert a continuous break [cmd]

No LibreOffice command found. Its Insert Section with only a caret makes a new EMPTY section (core/docnode/ndsect.cxx:147
`InsertSwSection`, the branch without a mark), not one that reaches on.
Ours: 3.1 with w:type continuous. DIFFERS, reason: a .docx section always reaches to the next break.

### 3.3 Delete a break [cmd]

LibreOffice, every way: the text AFTER the break takes the setup from BEFORE it. Word: the opposite (section 1, item 8).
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

LibreOffice: a delete is only marked (DCOM:4415 `DeleteAndJoinWithRedlineImpl`): no join; the page style stays until accepted.
Ours for now: the break commands are disabled while tracking is on, and the disabled command says why (string he + en). Keys and
selections over a break are refused with the same text. To be agreed with the track changes work. Word: PROBE [tracked-*].

### 3.6 Page setup: "This section", "This point forward", "Whole document"

[cmd] LibreOffice changes the page style, so all its pages; "from here" is a page break with another style (uibase/shells/textsh1.cxx:398
`InsertBreak`). [data] Word: PROBE [apply-setup-1, -3, -4].
Ours: this section = its w:sectPr and those of the sections on its pages (3.3, 2). This point forward = 3.1, then this section.
Whole document = every w:sectPr. One undo step each. DIFFERS from Word, should the probe show that its "point forward" also changes later
sections: LibreOffice's new page style ends at the next page style.
LibreOffice's model for "this page only" and for a selection: Insert Landscape Page (uibase/shells/textsh1.cxx:957
`FN_INSERT_LANDSCAPE_PAGE`): a break after the selection with the old style, then one before it with the landscape style, one undo step.
Ours for "Selected text" the same way; the landscape command itself is the plan's last phase.

### 3.7 Columns for a selection

[cmd] LibreOffice (ui/frmdlg/column.cxx:260 `OkHdl`): Apply to Selection acts only with more than one column and makes a text section round the
selection (uibase/dialog/regionsw.cxx:40 `InsertRegionDialog` -> `InsertSwSection`): the first and last paragraphs are split where the
selection cuts them; refused where it overlaps other sections partly (ndsect.cxx:378 `IsInsRegionAvailable`). Undo joins the split
paragraphs again (core/undo/unsect.cxx:129).
Ours: a continuous break before and after the selection, split and refused as LibreOffice; no break where the selection starts or ends
at a section's edge. [data] Word's elements: PROBE [apply-columns-3, apply-columns-part-of-paragraph, apply-columns-with-headers].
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
Ours: the w:sectPr inside the pasted range comes along, and its text keeps its setup. Within one document, step 3 of 3.3 runs for the sections after.
From another document the references are left out (their r:id means nothing here). [data] PROBE [paste-*].

### 3.9 Writing [data]

Element order: CT_SectPr's, as our order tables have it. A w:sectPr stands in the last paragraph of its section, in a paragraph of its own
where the section ends in a table; none inside a table (Word: PROBE [insert-in-table, insert-after-table]).

### 3.10 Read for information, and not read

Read, settles nothing (LibreOffice's import and export): writerfilter/dmapper/PropertyMap.cxx 440-2185, DomainMapper.cxx 4845-4900 (a
paragraph holding only a w:sectPr is dropped, with exceptions, so in LibreOffice a key there joins with the paragraph before it; ours
joins with the empty one first), the section writers of filter/ww8.
Checked by the source checker (a8f9091259507c138, 2026-12-23): 3.1 to 3.4 hold, with its points 1 to 4 written in above. Word's cells and our
engine were not part of that. Its soffice run of the deletes is still queued.
Undo of a delete puts both paragraphs' attributes back, page style included (core/undo/undel.cxx `SwUndoDelete::UndoImpl`).
Not read: table splits with a page style (ndtbl.cxx), the layout of even / odd blank pages (core/layout), block and multiple selections.
[MS-OI29500]: host not reachable.
