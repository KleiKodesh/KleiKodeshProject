# Sections milestone - research and plan (2026-12-20, for review; no implementation before the user's OK)

Scope (user, 2026-12-20): section breaks done right - insert / delete of every break kind, per-section page setup, headers and
footers, numbering, and on top of them columns per section and columns for a selection. Everything must look in the Pages view as
MS Word shows it, and what we write must open in Word unchanged (brief dogma 10).

Sources used, and how far each was read:
- Real MS Word: probe workflow `word-sections-probe.yml` (FastDocView branch `ci/sections-probe`, run 50651566473), Word 2024
  (PerpetualVL2024, unactivated) by COM; every XML block marked "Word wrote" below is copied from that run's log (rsid
  attributes removed, `w14:paraId` / `w14:textId` left out here for length). The columns step of docx-package-save.yml
  (run 50650771533) for w:cols.
- LibreOffice master, read for this document: sw/source/writerfilter/dmapper/PropertyMap.cxx (`SectionPropertyMap::CloseSectionGroup`,
  `ApplyColumnProperties`, the function list grepped), DomainMapper.cxx (`LN_EG_SectPrContents_cols`), SectionColumnHandler.cxx,
  sw/source/filter/ww8/docxattributeoutput.cxx (`FormatColumns_Impl`; the function list of the section writers grepped:
  `SectionBreaks` 1485, `SectionBreak` 7563, `StartSection` 7670, `SectionType` 7987, `SectionPageNumbering` 7965,
  `SectionLineNumbering` 7775, `SectionTitlePage` 7788, `SectionPageBorders` 7793, `SectionBiDi` 7850, `TextVerticalAdjustment`
  8005, `SectFootnoteEndnotePr` 9620), sw/source/core/layout/colfrm.cxx `ChgColumns`, pagechg.cxx `SwPageFrame::UpdateAttr_`,
  sectfrm.cxx `UpdateAttr_` (grepped). NOT yet read in full (phase 0 reads them): `CloseSectionGroup` after line 1760,
  `CopyLastHeaderFooter`, `InheritOrFinalizePageStyles`, `CreateEvenOddPageStyleCopy`, the export functions' bodies above,
  sw/source/core/undo/unsect.cxx, sw/source/core/doc/docnew.cxx / ndsect.cxx (section insert / delete).
- ECMA-376 Part 1 (§17.6 sections, §17.10 headers / footers, §17.11 notes, §17.18.77 ST_SectionMark): the clause numbers are cited
  as the code here already cites them; the spec text was NOT re-read in this session. [MS-OI29500] could not be fetched (host not
  allowed in this environment): every Word fact below comes from the probe run, or is marked "not checked".
- Our code: FastDocView pages-layout efd5538c, app pages-layout 3e2f49b7e (file:line below).

## 1. How a section break is marked in the .docx (what Word wrote)

1. A section's properties are one `w:sectPr`. Every section but the last keeps it in the `w:pPr` of its LAST paragraph; the last
   section's `w:sectPr` is the last child of `w:body`. Word's Insert > Breaks puts the break in a NEW empty paragraph of its own
   (`InsertBreak` before "three" made `<w:p><w:pPr><w:sectPr>...</w:sectPr></w:pPr></w:p>` - no run). Word wrote (next page):

   ```xml
   <w:body><w:p><w:r><w:t>one</w:t></w:r></w:p><w:p><w:r><w:t>two</w:t></w:r></w:p>
   <w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/><w:cols w:space="720"/><w:docGrid w:linePitch="360"/></w:sectPr></w:pPr></w:p>
   <w:p><w:r><w:t>three</w:t></w:r></w:p><w:p><w:r><w:t>four</w:t></w:r></w:p>
   <w:sectPr><w:pgSz .../><w:pgMar .../><w:cols w:space="720"/><w:docGrid w:linePitch="360"/></w:sectPr></w:body>
   ```

2. The break KIND is the `w:type` of the section that FOLLOWS the break (the section the break starts), not the one holding the
   paragraph. Word wrote no `w:type` for next page (the default), and `<w:type w:val="continuous"/>`, `evenPage`, `oddPage` on the
   body's `w:sectPr` for the other three (the first section's `w:sectPr` was identical in all four cases). `nextColumn` exists in
   ST_SectionMark; LibreOffice treats it as next page in compatibility mode > 14 (CloseSectionGroup, quoted below).
3. A page break and a column break are NOT sections: `<w:r><w:br w:type="page"/></w:r>` / `<w:br w:type="column"/>` in a run
   (Word wrote the page break in an empty paragraph of its own, the column break at the start of "two"'s run).
4. Children of `w:sectPr` Word wrote in this run, in order: `w:headerReference*` / `w:footerReference*` (Word's order was
   even, default, even, default, first, first - any order is valid inside that choice group), `w:footnotePr`, `w:type`, `w:pgSz`,
   `w:pgMar`, `w:pgBorders`, `w:lnNumType`, `w:pgNumType`, `w:cols`, `w:vAlign`, `w:titlePg`, `w:bidi`, `w:docGrid`. Not produced in
   the probe yet (phase 0 adds cases): `w:endnotePr`, `w:paperSrc`, `w:formProt`, `w:noEndnote`, `w:textDirection`, `w:rtlGutter`,
   `w:printerSettings`, `w:sectPrChange`, and the `w:rsidR` / `w:rsidSect` attributes (the dump removed rsids; whether Word puts
   `w:rsidSect` on `w:sectPr` is not checked).
5. Headers and footers: each `w:headerReference` / `w:footerReference` has `w:type` default / first / even and `r:id` of a
   relationship in `word/_rels/document.xml.rels` to a `header*.xml` / `footer*.xml` part, each with an `Override` in
   `[Content_Types].xml`. First-page parts are used only with `<w:titlePg/>` in that section; even-page parts only with
   `<w:evenAndOddHeaders/>` in settings.xml (document-wide). A reference a section leaves out is inherited from the section before
   ("Link to Previous"): Word wrote section 2 with only `<w:headerReference w:type="default" r:id="rId12"/>` - its footers (and its
   first / even header) come from section 1. Word wrote seven parts for that case (header1-4, footer1-3), even an empty footer for
   the even and first slots. Page numbering restart / format: `<w:pgNumType w:fmt="upperRoman" w:start="5"/>` on section 2.
6. Footnote numbering per section: `<w:footnotePr><w:numRestart w:val="eachSect"/></w:footnotePr>` on the section's `w:sectPr`.
7. Line numbering, vertical alignment, direction: `<w:lnNumType w:countBy="1" w:restart="newSection"/>`, `<w:vAlign w:val="center"/>`,
   `<w:bidi/>`. `Borders.Enable` on section 2 gave BOTH sections the same `w:pgBorders` (Word applies page borders to the whole
   document by default from COM; per-section borders need the "Apply to" of the dialog - phase 0 checks how).
8. Deleting a break (Word, run 50651566473): section 1 had a 0.5 in left margin, section 2 was landscape. After deleting the break
   paragraph's mark: one section, left margin 1 in, landscape - the text BEFORE the break takes the FOLLOWING section's properties;
   the deleted `w:sectPr` is gone. Word wrote only the body `w:sectPr` (landscape).
9. Columns over a selection: `Range.PageSetup.TextColumns.SetCount(2)` on paragraphs 2-3 by COM changed the WHOLE (only) section
   (`<w:cols w:num="2" w:space="720"/>` on the body, no new break). Word's dialog "Apply to: Selected text" (which, by Word's UI, adds
   continuous breaks around the selection) is NOT what that COM call does; phase 0 probes it through `Selection` /
   `WordBasic.FormatColumns` with ApplyTo. Until then: not checked.
10. Copy + paste of a range holding a break (continuous break, section 2 in two columns): the paste added a section (3 after) - the
    pasted break paragraph carried its `w:sectPr` (`w:type continuous`, one column), and the body kept two columns. The exact rule
    (which properties the pasted `w:sectPr` gets) needs a cleaner probe (phase 0).
11. Word's own `w:cols` (docx-package-save run 50650771533): `<w:cols w:num="3" w:sep="1" w:space="360"/>`,
    `<w:cols w:num="2" w:space="720" w:equalWidth="0"><w:col w:w="2880" w:space="720"/><w:col .../></w:cols>`, one column
    `<w:cols w:space="720"/>`. Word writes `w:space` on `w:cols` even for uneven columns; we leave it out there (LibreOffice's
    FormatColumns_Impl does the same) and Word read our file exactly as written.

LibreOffice, how it reads these (PropertyMap.cxx `SectionPropertyMap::CloseSectionGroup`, read lines 1659-1760): the break type
defaults to nextPage; nextColumn becomes nextPage when compat mode > 14, there is no section before, fewer than 2 columns or a
different column count; a continuous break whose orientation differs from the section before becomes nextPage; a continuous section
becomes a Writer text section (`appendTextSectionAfter`, columns and protection on it), any other break a new page style (header /
footer, margins, paper on the style). That split - page styles for page breaks, text sections for continuous ones - is LibreOffice's
model, not Word's; we keep Word's one-list-of-sections model (difference named, reason: our file IS the docx).

## 2. What we have today - gap inventory (read / sent to the page / drawn in the Pages view / kept on save / editable)

Legend: Y yes, N no, P partly. "Kept on save" = our save copies the element untouched (the live body splices whole blocks; a
`w:sectPr` we do not edit is copied byte for byte - checked for page setup and columns in the harness; for the rest the reason is the
same code path, not a separate test). Scanner = FastDocView/FastDocView/Docx/DocxBodyBlockScanner.cs, model = WordDocumentSection.cs:60,
app model = CSharpBackend/KitveiHakodesh.Core/FastDocView/FastDocViewModels.cs:295 (FastDocViewPageSection), page = paged-view/src.

| Item | Read (file:line) | Sent | Drawn in Pages view | Kept | Editable | Gap / what it would take |
|---|---|---|---|---|---|---|
| Section boundaries (sectPr in last paragraph, body sectPr) | Scanner 507, 535; index SectionLastBlocks (DocxRandomAccessIndex.cs:64) | Y (firstBlockIndex) | Y | Y | N | Insert / delete a break: the core of this milestone |
| Neighbours merged (WordDocumentSection.HasSameLayout, WordDocumentSection.cs:68) | - | merged list | merged | - | - | Editing needs sections by index (SectionOfBlock exists, Editing.cs); the page must still see every section whose break matters - fine today, re-check when breaks are inserted |
| w:type (nextPage / continuous / evenPage / oddPage / nextColumn) | Scanner 766 | Y (start) | Y: new page; odd / even blank page (pagedView.ts:1360); continuous (pagedFlow.ts) | Y | N | Editable kind (Layout > Breaks, and the Page Setup dialog's "Section start") |
| w:pgSz / w:pgMar / gutter / rtlGutter / gutterAtTop | Scanner 741, 836, 849 | Y | Y | Y | Y (DocxSetPageSetup, this branch) | Apply to "This point forward" / "Whole document" needs one undo step over several splices |
| w:cols (num, space, sep, equalWidth, w:col) | Scanner 750, 759 | count, spacing, line | Y (CSS multicol, equal widths only: pagedFlow.ts:217-229) | Y | Y (DocxSetColumns, this branch) | Uneven widths drawn equal (CSS multicol cannot); a column per own width needs our own column boxes - see phase 6 |
| Column balancing at a continuous break; w:noColumnBalance | Scanner 1185 (IsColumnBalanceOff) | Y | Y (pagedFlow.ts:93-96) | Y | - | Check against Word with a probe (balanced columns before a continuous break) |
| w:br column / page | Scanner + renderer (span.column-break / page-break) | Y | Y (pagedFlow.ts:51-66) | Y | Insert page break: not checked | Layout > Breaks > Page / Column: an edit inserting the run |
| Header / footer references, link to previous | Scanner 1074-1161 (SectionStories, resolved) | Y (headers ids) | Y (pagedHeaders.ts:98-124) | Y | N (no header editing) | Edit headers on the page; on a new section: references left out = linked (Word's default), unlink copies the part |
| w:titlePg | Scanner 780 | Y | Y (pagedHeaders.ts:98, 124) | Y | N | Toggle (Different First Page) |
| settings w:evenAndOddHeaders | DocxWindowedDocument.cs:822 | Y | Y (pagedHeaders.ts:99) | Y (settings.xml copied) | N | Toggle: a settings.xml edit (new edit kind: a part other than document.xml) |
| settings w:mirrorMargins | DocxWindowedDocument.cs:826 | Y | Y (pagedView.ts:1641-1651) | Y | N | Margins > Mirrored preset |
| w:pgNumType start / fmt | Scanner 793 | Y | Y (pagedView.ts:1358, 1384; PAGE field 2410) | Y | N | Page Number Format dialog |
| w:pgNumType chapStyle / chapSep | N | N | N | Y | N | Read + draw chapter numbers (PAGE "1-1"); low priority |
| PAGE / NUMPAGES / SECTIONPAGES fields | Renderer (DocxWindowedDocument.cs:867) | Y | Y (pagedView.ts:2410-2412, refreshed 1689) | Y | N | Insert > Page Number writes them into a header / footer part |
| PAGEREF / TOC page numbers | pagedView.ts:1689 (PAGEREF filled) | Y | P | Y | N | TOC is later in the roadmap |
| w:lnNumType | N | N | N | Y | N | Read, send, draw line numbers in the margin; edit (Layout > Line Numbers) |
| w:vAlign | Scanner 781 | Y | Y (pagedView.ts:2267) | Y | N | Page Setup dialog, Layout tab |
| w:pgBorders | Scanner 806 | Y | Y (pagedView.ts:2326) | Y | N | Design > Page Borders (later) |
| w:bidi (section direction) | Scanner 779 | Y | Y (column order, pagedFlow.ts:226) | Y | N | Section direction in the dialog |
| w:textDirection (vertical text) | N | N | N | Y | N | Word draws vertical pages; out of scope for Hebrew books - say so |
| w:docGrid | N | N | N | Y | N | Line pitch snapping (East Asian grids); Word writes linePitch 360 everywhere - affects layout only with w:type lines / snapToChars: read + check |
| w:paperSrc, w:printerSettings | N | N | n.a. (printing) | Y | N | Keep only |
| w:formProt, w:noEndnote | N | N | N | Y | N | Keep only (forms; endnotes suppressed in a section: check Word) |
| w:footnotePr / w:endnotePr in sectPr | Scanner 1059 (numFmt, numStart, numRestart) | Y (pageFootnotes for eachPage) | Y | Y | Y (DocxSetNoteProperties, whole document) | Per-section "Apply to: This section" |
| Endnote placement (end of section vs document) | settings w:endnotePr w:pos | P (not checked) | P | Y | P | Check "end of section" in Word and draw it |
| w:sectPrChange (tracked) | N | N | N (not printed) | Y | N | Out of scope (UNSUPPORTED: tracked changes) |
| rsid attributes on sectPr | N | N | n.a. | Y | N | Keep; a new sectPr we write copies the neighbour's (or none) - check what Word does |

## 3. What a break insert / delete must do (Word's rules, with how we will check them)

- Insert (Layout > Breaks > Next Page / Continuous / Even / Odd, at the caret): Word splits the paragraph at the caret? The probe
  inserted at a paragraph start and got a new empty paragraph holding the `w:sectPr` (the break paragraph). Phase 0 probes the
  caret inside a paragraph and at its end. The new `w:sectPr` (the section BEFORE the break) is a copy of the current section's
  properties (identical in every probe case); the current section's own `w:sectPr` (after the break) gets the `w:type` of the kind
  chosen. Header / footer references: the probe's new first section carried none in the plain case; with headers, which references
  the copy gets is phase 0's question (expected from Word's UI: the new section is linked = no references, so inheritance gives the
  same headers).
- Delete (Backspace / Delete over the break paragraph's mark): checked above - the earlier section disappears; its text joins the
  following section and takes ITS properties. Undo puts the `w:sectPr` back whole.
- Both are one undo step, one splice of the blocks around the break (the paragraph holding the `w:sectPr`, and when the kind
  changes, the block holding the next `w:sectPr` - two splices in one step: needs the multi-splice undo step, VS Code's
  SingleModelEditStackElement holding several TextChanges, editStack.ts, which the live body does not have yet - see phase 1).
- Columns for a selection (Word's dialog, Apply to: Selected text): two continuous breaks around the selection, the middle section
  gets the columns. Exact XML: phase 0 probe.

## 4. Plan - ordered phases

Each phase: harness check (FastDocView.Tests) + docx-package-save.yml step with real Word both ways (our file read by Word as written;
a Word-made file read and kept by us) + schema check + notebook-live `only_page_layout` step on 50,000 paragraphs (key / click to
paint, longest frame < 100 ms, at most 15 DOM pages) + NOTES.md side-by-side table (Word / LibreOffice / ours) + SUPPORTED-FEATURES.md.
Undo: one step per user action in every phase.

**Phase 0 - research completion (no product code).** Extend word-sections-probe.yml: break at a caret inside / at the end of a
paragraph; breaks with headers present (which references the new `w:sectPr` gets); delete a break between sections with different
headers; columns for a selection through Selection / WordBasic; paste of a break into another section; per-section page borders;
rsid on sectPr; endnotes at end of section. Read in full the LibreOffice functions listed as not read above, and [MS-OI29500]'s
§17.6 notes if the host can be allowed. Output: this document updated with the XML of each case.

**Phase 1 - foundations (before any break edit).**
1. Multi-splice undo step in the live body (one step holding several splices; VS Code editStack.ts SingleModelEditStackElement /
   textModel pushEditOperations as the model): needed by break insert (two blocks), by "Apply to: whole document / this point
   forward" for page setup and columns, and by per-section note properties.
2. The windowed section index under edits: the section list today is carried per record (`TryIndexSpliceLocked` with the old
   section's record); a splice that ADDS or REMOVES a `w:sectPr` must insert / remove a section record locally (no whole rescan;
   `WholeRescansForTest` unchanged), with the following sections' first blocks shifted - the same as VS Code keeps line starts in
   the tree. Test: `LiveIndexMatchesFreshScan` after random insert / delete of breaks.
3. Header / footer story inheritance recomputed locally when a section appears or disappears (Scanner SectionStories logic run for
   the neighbours only).
4. Pages view: `sectionsChanged` handles a changed section COUNT (today it re-reads and compares by key per section,
   FastDocViewPagedView.vue:328-379): a new section relays out from its first block, visible pages first, the rest idle.

**Phase 2 - break insert / delete (the core).** Layout > Breaks menu (Page, Column, Next Page, Continuous, Even Page, Odd Page) with
Word's icons; Delete / Backspace across a break paragraph removes the section as Word does; the break drawn in the editing view as
Word's "Section Break (Next Page)" marker when formatting marks are shown. Page and column break = a run edit (`w:br`). Word check:
each kind written and read back with Word's section count and types; a Word-made file with every kind read and kept.

**Phase 3 - per-section page setup completion.** Apply to This section / This point forward (inserts a break) / Whole document;
Section start in the dialog; vertical alignment; mirrored margins (settings.xml edit). Word check per field.

**Phase 4 - headers and footers per section.** Editing on the page (double click), Different First Page, Different Odd & Even
(settings.xml), Link to Previous (unlink = copy the part, new relationship + content type override, as Word wrote above), Insert >
Page Number (PAGE field in the part), Page Number Format (`w:pgNumType`). New parts written as Word writes them (part names, rels,
`[Content_Types].xml`), checked by Word opening them and reporting each section's headers.

**Phase 5 - numbering per section.** Line numbers (`w:lnNumType`: read, draw in the Pages view, edit); footnote / endnote numbering
per section (This section); chapter page numbers (chapStyle) if Word samples need them.

**Phase 6 - columns per section and for a selection.** Columns per section exists (this branch: DocxSetColumns, run 50650771533 Word
both ways, live test run 50649713292). Add "Apply to: This point forward / Selected text" (continuous breaks from phase 2), column
breaks, and columns of their own widths drawn as Word draws them (CSS multicol cannot: needs our own column boxes in pagedFlow -
measure first). Balancing at a continuous break checked against Word.

**After this milestone:** TOC / page references, page borders editing (Design tab), text direction (vertical) - stated out of scope
until asked.

## 5. Docx fidelity risks (each gets a test in its phase)

- Moving / copying a `w:sectPr`: header references point at parts by r:id - a copied reference keeps the same part (allowed: several
  sections may share a part; Word itself writes one part per slot); deleting the last reference to a part leaves an orphan part -
  Word keeps orphan parts? not checked (phase 0).
- The body `w:sectPr` must stay the last child of `w:body` (a body-level `w:bookmarkEnd` before it is kept - page setup test does this).
- Inherited headers: removing a section that defined references can change what the NEXT section inherits - Word's rule on delete
  (the following section's properties win, item 8) means the deleted section's references vanish; phase 0 checks headers too.
- settings.xml edits (evenAndOddHeaders, mirrorMargins): the first edit of a part other than document.xml in the live save path -
  needs the package writer to replace that part only, every other part copied raw (DocxPackageWriter).
- Element order inside `w:sectPr` (CT_SectPr sequence) - every writer uses the order table (DocxSectionEditor BeforePageSize /
  BeforeColumns) and the schema check.
- Index format: a new section field read by the scanner bumps `DocxRandomAccessIndex.FormatVersion` (now 33).

## 6. Status of the Columns work already done on this branch (for the record)

FastDocView 900699e0 + efd5538c, app e2c860c05 + 915529c4c + 3e2f49b7e: DocxSetColumns (one undo step, w:cols in schema order,
index kept locally), Columns gallery + dialog, service action, live step. Checked: harness `--columns-edit` ALL PASSED (local net10);
net48 + net10 build (local); docx-package-save 50650771533 success (Word reads our columns exactly; we read Word's exactly);
branch-check 50648408584 success; notebook-live only_page_layout 50649713292 success: Columns > Two shown 370 ms / all pages 3769 ms /
longest frame 0 ms / 5 DOM pages; undo 107 / 3009 / 52 / 5; redo 1592 / 3181 / 0 / 5. Not checked: Word's exact Left / Right preset
widths; "Left" in a right-to-left section; the live test's Word-opens step (Word is not on that runner).
