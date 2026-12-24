
## Engine (FastDocView, nothing built yet)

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
  A w:sectPr may hold an older one (w:sectPrChange, run 51421859927): the scanner skips it, but `SectionPropertiesOf` (Editing.cs:2533, 2553)
  ends at the inner `</w:sectPr>`; fixed with this step, with a test.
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

## Steps

1. Index: section records in and out, with the random test. 2. Insert, four kinds. 3. Delete by the command. 4. Delete by key and selection. 5. Word both ways, schema, LibreOffice opens
the result: per section, start kind, size, margins, columns and shown headers. 6. Paste. 7. Page setup "apply to". 8. Columns for a selection (balancing: 3.7). 9. App and Pages view.
10. Insert Landscape Page, as LibreOffice's command (3.6).
