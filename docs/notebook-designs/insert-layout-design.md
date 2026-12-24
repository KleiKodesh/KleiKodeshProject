# Rest of Word's Insert and Layout tabs: inventory, design, order of work

Design only (2026-12-22). No product code, commit, CI run or test was made for it; every statement about our code is from reading, not running.

## 0. Sources read

| Source | Version |
|---|---|
| FastDocView | `origin/pages-layout-rebased` 370e95a2 (master 14eca8bc) |
| App | `origin/pages-layout-rebased-3` f165876fb (master d755efb0c) |
| LibreOffice core | 519be9d06c2c387fa331246468c7fa28efcec5ca. Paths below are under `sw/source/`; the docx importer is now `sw/source/writerfilter/dmapper/` |
| VS Code | 1c91914aed890a383db08033967cda600038c34a, under `src/vs/` |
| Word | ECMA-376 Part 1, 5th ed.; [MS-OI29500] pages on learn.microsoft.com ("OI" below) |

Rule used: LibreOffice's code decides; where it differs from what Word shows or saves, the **file** follows Word and the clash is listed in section 7.
"not checked" = not read or not run.

**Section gate.** `[S]` = depends on section work. Nothing marked `[S]` may start before the user has reviewed `KitveiHakodesh/docs/SECTIONS-MILESTONE.md`.

## 1. Where commands live already

Read: `FastDocViewRibbon.vue`, `FastDocViewToolbar.vue`, `FastDocViewPage.vue`, `useFastDocViewContextMenu.ts`, `TextGroup/PageSetupGroup/TableGroup/RibbonMoreButtons`, `ReaderSideBar.vue`, `ReaderSideModes.vue`, `AppTitleBar.vue`, `AppTabStrip.vue`, `AppTitleBarNavDropdown.vue`, `shortcutRegistry.ts`, and the ribbon folder's git history.

### 1.1 Placed elsewhere on purpose - never add a ribbon button

| Command | Lives in | When it shows | Evidence |
|---|---|---|---|
| Find, replace, find in the side bar | ribbon tab strip (search button, Ctrl+F / Ctrl+H); side bar "search" tab (Ctrl+Shift+K) | always | e07bfdbb5; comment `FastDocViewRibbon.vue:1-11`; `FastDocViewPage.vue:963` |
| Undo / redo with step lists | tab strip | always | same |
| Read aloud, zoom out / in | tab strip | always | same |
| AutoSave switch, stop editing | tab strip | own .docx files only (`fileSaving` / `fileEditing`) | same |
| Save, save as, open in Word, show in folder, details, delete notebook | File menu on the strip | save items for own files; delete for notebooks | `FastDocViewPage.vue:1414` `fileMenuItems` |
| Ribbon layout (classic / one line, always / tabs only) and buttons that do not fit | layout menu at the strip's end | always | same as strip |
| Cut, copy, paste, paste options, select all, copy into Word | text's right-click menu | always | 6aaecb1d8 deleted `ClipboardGroup.vue` and says so; comment at `RIBBON_TABS` |
| Headings / table of contents panel | first button on the strip; side bar "toc" tab (Ctrl+K) | always | `FastDocViewPage.vue:963` |
| Go to page, page thumbnails | side bar "thumbnails" tab | Pages view only | `FastDocViewPage.vue:967-969` |
| Go to footnote / endnote | View tab (`next-note`) | document has notes | `FastDocViewToolbar.vue` |
| Insert footnote / endnote, note numbering | Home tab, Text dialog (Notes pane), Ctrl+Alt+F / D | always | a122720dd "Home holds Font, Paragraph, the styles and the note buttons" |
| Paragraph borders, shading, sort, marks | Home tab, More | always | TextGroup |
| Screen paper colour, page-number display, flat pages, ignore margins, fit | View tab (`pages-paper` etc.) | reading and editing | these are the **screen look**, not the document |

Side bar: three tabs plus close, no Insert or Layout command. App tab strip and title bar: tab, workspace, split, widget, theme and toolbar commands only; none touches the document.

### 1.2 Truly absent (not built)

Page break, column break, blank page, header, footer, page number, date/time, fields, line numbers, hyphenation, watermark, page colour, page borders, picture, symbol, bookmark, cross-reference.
Evidence that this is not a choice: `git log -G` on the ribbon folder finds 0 commits for any of them; no entry in the registry's `docEditing` scope, right-click menu, side bar, strip or title bar; `NOTEBOOK-EDITOR-BRIEF.md:153-157` lists them as roadmap.

### 1.3 Unclear - ask the user, not in the order of work

1. **Comments**: brief says "much later"; FastDocView `UNSUPPORTED-FEATURES.md:144` says "won't do (not printed)".
2. **Watermark, page colour, page borders**: Word has a Design tab; `RIBBON_TABS` has never had one. Layout tab, or a new Design tab?
3. **Page colour** next to the View tab's screen paper colour: two "paper colours". Does the document's own colour show over the user's chosen paper?
4. **Hyperlink** (Insert > Link): "much later" in the brief, touched by the notes-links work; left to that task.
5. **Insert > Bookmark** beside the headings panel: wanted as a button, or only as the hidden target of a cross-reference?

## 2. Inventory

Effort is relative (S small, M several pieces, L a milestone of its own), not measured.

| Feature | Shows today | Writes today | Gate | Value | Effort |
|---|---|---|---|---|---|
| Page break | yes: `DocxBlockHtmlRenderer.cs:936`, `pagedFlow.ts` PAGED_FLOW_CSS | no; paragraph with an inner break may refuse typing (3.1) | - | high | S |
| Column break | yes (:937) | no | - | medium | S |
| Blank page | as two breaks | no | - | low | S |
| Header / footer, existing | yes: `RenderHeaderFooter`, `pagedHeaders.ts` | no | - | high | L |
| Header / footer, new; first page; odd/even | yes | no | - for a one-section document; `[S]` for the rest | high | M |
| Link to previous | inherited on read | no | `[S]` | medium | M |
| Page number field and gallery | yes: `pagedView.ts fillFields`, `pagedNumbers.ts` | no | needs header editing | high | M |
| Page number format, start at | yes | no | one section free; `[S]` per section | medium | S |
| Date/time, other fields | yes: `WordFieldEvaluator.cs` | no | - | medium | S |
| Line numbers | no (`UNSUPPORTED:30` planned) | no | one section free; `[S]` per section | low-medium | M |
| Hyphenation | partly: CSS `hyphens:auto` (`DocxCompatibilitySettings.cs:66-75`) | no | - | low (no Hebrew dictionary in Chromium, `UNSUPPORTED:29`) | S |
| Page borders | yes: `addPageBorder` | no | tab unclear; `[S]` per section | low | S |
| Page colour | no (`UNSUPPORTED:78`) | no | tab unclear | low | S |
| Watermark | no (`UNSUPPORTED:78`) | no | tab unclear; needs header writing | low-medium | M |
| Insert table | yes | `DocxInsertTable(offset, rows, cols)`; grid in `TableGroup.vue` | - | options: low | S |
| Picture | yes | no | - | high | M |
| Symbol | yes, w:sym drawn | plain characters by typing | - | medium | S |
| Bookmark | read and rendered (`DocxBlockHtmlRenderer.cs:451,727`) | no | unclear as a button | low | S |
| Cross-reference | REF / NOTEREF evaluated | no | bookmark writer | medium | M |
| Comment | no | no | unclear | - | - |

## 3. Shared foundations

### 3.1 F1 - a break is one character on both sides (bug to fix first)

`DocxRunEditor` / `DocxParagraphText` count every `w:br` as `'\n'`. The page draws `.page-break` / `.column-break`, which `FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR` (`fastDocViewEditableParts.ts`) and `lockedText` (`notebookDomText.ts`) read as `''`. By reading, `checkEditable` then finds unequal text and refuses the paragraph. Not run: the first step is a failing test.
Fix: the two spans count as one `'\n'`, caret before or after, never inside.

### 3.2 F2 - insert a special run at an offset

`DocxNoteEditor.InsertReference(paragraphXml, offset, kind, id)` already splits the run at an offset, keeps its rPr and handles an empty paragraph. Lift that into one `DocxRunInserter.Insert(paragraphXml, offset, runXml)` that notes and all features below call.
Users: `w:br`, field runs, `w:sym`, `w:drawing`, bookmark tags. A selection is replaced in the same step, as LibreOffice does (`DelRight` before insert).

### 3.3 F3 - a step that changes another part

`DocxLiveBody.Splice(... NoteChange? Note, StyleChange[]? Styles ...)` already lets one undo step carry a change outside the body, and `IsNoteOnly` changes no body bytes. Generalise: `PartChange { part, before, after }` for `settings.xml` and header/footer parts, holding only the changed element's bytes, not the part.
- LibreOffice: header, page style and body changes sit in one undo group (`StartUndo` / `EndUndo`; `core/undo/SwUndoPageDesc.cxx`).
- VS Code: `editor/common/model/editStack.ts MultiModelEditStackElement` = one undo element over several resources.
- Save: `NotesPartsForSaveLocked` + `PlaceInSettings` are the pattern. New parts need the relationship id **when the edit is made**; `AddMainRelationship` picks it at save and does not return it. Add `ReserveMainRelationship(type) -> rId`; a header part's own pictures need its own `.rels`.
- Several body splices in one undo step do not exist: milestone phase 1, `[S]`.

### 3.4 F4 - header stories can change

`PagedHeaderFooters` keeps story HTML by id and height by `id:width` with no way to drop one. Add `storyChanged(id)`: drop that id's entries, prepare, compare the new height. Same height = repaint visible pages only; different = the section's body height changed, so its pages are dirty: visible first, the rest idle, through the existing `sectionsChanged` path.

### 3.5 Every command

Ribbon group file (auto-discovered `ribbon/groups/*Group.vue`) -> `useFastDocViewEditor` `run(async () => editHere({ action }))`, copied from `insertTable` / `insertNote` -> `notebooksApi.ts` -> `FastDocViewOpenDocuments.Editing.cs` -> one `DocxParagraphEdit` record -> one splice, one `DocxEditStepKind`, one journal code with its reader (`DocxEditJournal.cs`; 48 = SetColumns is the last on the layout branch; take the next free after rebasing).
Dialogs and menus Teleport to `useHostWindow()`'s `document.body`. he + en strings in `fastDocView.json`. Icons through `wordIcon.ts`. The `import.meta.env.DEV` gates stay. The service reads only the blocks it splices.

## 4. Design per feature

### 4.1 Page break, column break, blank page

| | LibreOffice | Word file | Ours | Difference |
|---|---|---|---|---|
| Command | `uibase/shells/textsh.cxx:220` -> `uibase/wrtsh/wrtsh1.cxx:1015 InsertPageBreak`, `:1154 InsertColumnBreak`; one undo group | - | `DocxInsertBreak(offset, kind)` | none |
| Outside a table | delete selection, `SplitNode`, break-before on the new paragraph | `w:br w:type="page"` / `"column"` (17.3.3.1) | split; break run first in the second paragraph | none |
| New paragraph's list | page break clears the list attribute of an empty last line | - | same | none |
| In a table | no split, attribute only; layout ignores it (`core/layout/flowfrm.cxx` ~1295) | Word's own behaviour not checked | **refuse**, button disabled | ours writes nothing that would show nowhere |
| Export | `filter/ww8/docxattributeoutput.cxx:1830,1843-1850`: first run of the new paragraph | same XML | same | none |
| Import | `writerfilter/dmapper/DomainMapper.cxx:4115-4131, 4340` | - | already read | - |
| In a note | the command has no check for notes (`uibase/shells/textsh1.cxx:3921-3928` GetState; `wrtsh1.cxx:1015` InsertPageBreak: lcl_IsAllowed, CanInsert); the import drops a page break there (`DomainMapper.cxx` case 0x0c, IsInFootOrEndnote) | whether Word allows it: measure in the probe | disabled in a note | ours: such a break is lost when the file is read again |
| In an input field or content control | disabled (`textsh1.cxx:3921-3928`) | - | disabled, and refused by the writer (`w:sdt`, a field's code or result): never split; needs a test | none |

- **Word's own command** wrote the break in a paragraph of its own (probe in SECTIONS-MILESTONE.md). LibreOffice's form is used; Word reads it as a break before that text. The real-Word test must confirm the page counts.
- **Blank page**: LibreOffice has no such command (searched `sw/uiconfig`, `sw/sdi`, shells). Ours = two page breaks in one step, the caret on the page after. Word's exact output not checked.
- **Keys**: Ctrl+Enter page, Ctrl+Shift+Enter column; both free in `docEditing`.
- **Relayout**: one splice, the dirty range starts at the split paragraph. In a columns section a page break only reaches the next column (`UNSUPPORTED:69`): fix or keep documented, but do not ship the button there silently wrong - disable in multi-column sections until fixed.
- **Icons / place**: Insert tab, Pages group (page break, blank page); Layout tab, Breaks menu (page, column). Section break entries stay out, `[S]`.

### 4.2 Header and footer on the page

| | LibreOffice | Word file | Ours | Difference |
|---|---|---|---|---|
| Enter | `uibase/docvw/edtwin.cxx:3063-3147`: click in an active header; click in an unused area shows a control (`HeaderFooterWin.cxx`) | - | double-click the area, or Insert > Header | double-click, as a click on a page's top is common when reading; LibreOffice's rule is a click - **coordinator to confirm** |
| Leave | click in body; Esc (`edtwin.cxx:1405-1424`) | - | same | none |
| Turn on | `wrtsh1.cxx:2320-2415 ChangeHeaderOrFooter`, 5 mm spacing, one undo | new part + relationship + `headerReference` (17.10.5) | new part via F3 | spacing: Word uses `w:pgMar w:header`; leave the document's value |
| Remove | asks first when there is content | reference removed | ask, one step | none |
| Different first / odd-even | `core/doc/docdesc.cxx CopyMasterHeader` **copies** the main header; `ChgPageDesc` keeps the old one to bring back | `w:titlePg` per section (17.10.6); `w:evenAndOddHeaders` in settings, whole document (17.10.1) | copy into a new part; on switching off, only the flag goes and the part stays | the kept part replaces LibreOffice's stash; Word does show it again |
| Undo | leaves header editing | - | same | none |
| Height | `core/layout/hffrm.cxx` | body moves down when taller | already in `bodyGeometry` | - |

- **Editing**: reuse the in-place note editor (`FastDocViewInlineNoteEditor.vue`, `useFastDocViewNoteField.ts`, `DocxParagraphEditNote`). The story is edited on the page clicked; other visible pages repaint after F4. `useFastDocViewPagedEditing.pageFilled` today locks everything but `.paged-page-body`: it opens the one story in edit.
- **Service**: a header is a small block list of its own; edits use the same `DocxParagraphEditor` functions on the part's paragraphs with a part id, F3 for undo.
- **Pages view only.** The continuous view has no header area; the buttons switch to Pages view first, as Word does (from memory, not checked).
- **Missing first header**: in section 1 Word shows it blank (17.10.6), later sections use the previous one (OI 2.1.299). We always write the copied part, so both programs agree.
- **`[S]`**: link to previous, and any header change in a document with more than one section. Until review: with several sections, editing the **text** of an existing part is allowed (all sections that share it change, as in Word); create, remove, first-page and link are disabled.

### 4.3 Page numbers

| | LibreOffice | Word file | Ours |
|---|---|---|---|
| Gallery | `uibase/shells/textfld.cxx:1149` + `ui/misc/pagenumberdlg.cxx`: header/footer, left/centre/right, format, "of N", mirror on even pages | paragraph with `w:jc` and a PAGE field | menu: top/bottom x left/centre/right, format, "of N"; mirror comes with odd/even |
| Header has text | adds a new first line | - | same |
| Run again | replaces, found by bookmark `PageNumWizard_...` | bookmark, name up to 40 chars (OI) | same: bookmark `PageNumWizard_HEADER_...` kept short |
| At the caret | `textfld.cxx:808` | `PAGE` | menu item "Current position" |
| Format | page style's number type | `w:pgNumType w:fmt` (17.6.12) or `PAGE \*` switch | `pgNumType`, one section; `[S]` otherwise |
| Start at | page style offset on a break | `w:pgNumType w:start` | one section; `[S]` otherwise |

- Hebrew letters (`hebrew1`, `hebrew2`) must be offered; reading goes through `formatPageNumber`. Which of the two each program shows for the same value: not checked.
- `start` also decides whether the first page is odd or even (OI 2.1.294, 2.1.299): changing it re-picks headers on all pages.

### 4.4 Date, time and other fields

| | LibreOffice | Word file | Ours |
|---|---|---|---|
| Date | `textfld.cxx:786`: fixed, or updating (`_VAR`) | `DATE \@ "..."` (quotes needed when the format has spaces, OI) | dialog: format list, "Update automatically" |
| Fixed date | field with `w:fldLock="true"` (`docxattributeoutput.cxx StartField_Impl`) | locked field | **plain text** - clash 7.4 |
| Export | `ww8atr.cxx:3030, 3143, 3157` | begin / instrText / separate / result / end (17.16.18) | same five runs, rPr copied to each |
| Others | NUMPAGES, title, author, subject, word count | same names | PAGE, NUMPAGES, SECTIONPAGES, TITLE, AUTHOR, FILENAME |

- Hebrew calendar: `\h`. Whether `WordFieldEvaluator` formats it is not checked; offer it only if the reader shows it.
- The result text is written at once, so Word shows it before any update.
- Typing inside a field stays refused (`DocxEditRefusal.Field`). Backspace on its edge should select, then delete the whole field; today's behaviour there is not checked.

### 4.5 Line numbers

| | LibreOffice | Word file | Ours |
|---|---|---|---|
| Setting | `ui/misc/linenum.cxx`; one per **document**; `core/doc/lineinfo.cxx SetLineNumberInfo`, **no undo** | `w:lnNumType` per **section** (17.6.8) | per section in the file; one undo step |
| Defaults | every 5th, 5 mm (`lineinfo.cxx:55-56`) | menu writes `countBy="1"` | Word's: every line |
| Restart | each page or none | newPage (default), newSection, continuous | all three read; restart per section `[S]` |
| Start | - | `start` = lines skipped: 3 begins at 4 (OI); export writes n-1 (`SectionLineNumbering`) | dialog shows n, file n-1 |
| Counting | `core/text/txtfrm.cxx:4143 RecalcAllLines`: a count per paragraph carried forward, stops when unchanged; tables skipped | `w:suppressLineNumbers` lines not counted | per-page line count from `pagedMeasurer`'s line groups; carry forward, stop when equal |
| Paint | `core/text/frmpaint.cxx PaintExtraData`, visible lines only | in the margin | visible pages only |

VS Code: `editor/browser/viewParts/lineNumbers/lineNumbers.ts` renders only `ctx.visibleRange`; the same rule.
Continuous numbering needs every earlier page's count: only page starts and one number per page are kept, shown when known, and the idle pass fills the rest.
First piece is read + draw (visible at once in existing documents); setting it is the second. Pages view only.

### 4.6 Hyphenation

- LibreOffice: a paragraph property (`core/text/inftxt.cxx:1722 InitHyph`; limit in `frmform.cxx:1904-1997`); the document settings go onto the default style on import (`SettingsTable.cxx:750-785`) and out at `docxexport.cxx:1616-1656`.
- Word: `w:autoHyphenation`, `w:hyphenationZone` (360 default), `w:consecutiveHyphenLimit` (0 = none), `w:doNotHyphenateCaps`, all in settings.xml; `w:suppressAutoHyphens` per paragraph.
- Ours: Layout > Hyphenation: None / Automatic, options dialog; F3 on settings.xml. "Manual" needs a word-by-word dialog: left out. Every paragraph's lines can change, so all pages relayout, visible first.
- The zone and the limit are written, but the limit can be shown only if the browser supports it (`hyphenate-limit-lines`; Chromium support not checked). No effect on Hebrew text: hence late in the order.

### 4.7 Picture

| | LibreOffice | Word file | Ours |
|---|---|---|---|
| Choose | `uibase/uiview/view2.cxx` ~400-560: file picker, several files, link option | - | the app's picker, several files; no linking (a link breaks when the file moves) |
| Selected picture | replaced | - | replaced, later piece |
| Size | shrunk to fit the text area (exact function not checked) | `wp:extent` in EMU | natural size at the file's DPI, shrunk to the column width |
| Export | `docxattributeoutput.cxx FlyFrameGraphic` | `word/media/imageN`, relationship, `w:drawing/wp:inline/pic:pic`, unique `docPr id` | same, **inline** |

- The bytes go from the file straight to a journal-side file beside the app (`AppFileLocator`), then stream into the package on save; never held whole with the document, never sent through the page.
- Inserted inline: moving and wrapping are later work. Paste of pictures shares this writer; coordinate with the big-paste work.
- Formats Word reads directly: png, jpg, gif, bmp, tif, emf, wmf. webp is converted to png (whether Word reads webp: not checked).

### 4.8 Symbol

- LibreOffice: `uibase/shells/textsh.cxx InsertSymbol`: text plus font, font restored after, one undo; symbol fonts export as `w:sym` (`docxattributeoutput.cxx:4118-4130`).
- Ours: a small grid (recent, Hebrew marks, punctuation, arrows, maths) that inserts an ordinary character through the existing `replace`, with the caret's format. That needs no service change. Symbol-font characters (`w:sym`, F2) are a second piece.
- "Recent" is a saved list: a setting, not a document cache. No sacred names in samples or in the default grid's test text.

### 4.9 Bookmark and cross-reference

| | LibreOffice | Word file | Ours |
|---|---|---|---|
| Bookmark | `uibase/shells/textsh1.cxx:1343`, `core/doc/docbm.cxx makeMark`, `core/undo/unbkmk.cxx` | `bookmarkStart` / `End`, same id; name up to 40 chars (OI) | F2 with two tags; over several paragraphs = one splice |
| Reference | `ui/fldui/fldref.cxx` (dialog, only partly read); `ww8atr.cxx:3254` | `REF name \h`, `PAGEREF`, `NOTEREF`; `\r \n \w` for numbers | dialog: heading, numbered item, footnote, endnote, bookmark; show text / number / page |
| Target | hidden bookmark | `_Ref` + digits | same |

- Heading targets come from the outline the index already has; numbered items must be windowed, never a list of every paragraph.
- Making target and reference changes two paragraphs. If they are not in one splice this needs the multi-splice step (milestone phase 1), `[S]` by that dependency. Without it: headings that already have a `_Ref` or `_Toc` bookmark, and notes.

### 4.10 Watermark, page colour, page borders (place unclear, 1.3)

- **Watermark**: LibreOffice `core/edit/edfcol.cxx:1442 SetWatermark` puts a named shape in **every** page style's header (main, first, left), switches headers on, replaces an old one, empty text removes; defaults 45 degrees, silver, 50 %. Word also keeps it in the headers. Ours: read and draw first; then write into each header part that exists, after 4.2. The XML Word itself writes was not checked: take a Word-saved sample first. Several sections `[S]`.
- **Page colour**: `w:background w:color` (17.2.1) plus `w:displayBackgroundShape` in settings (`docxexport.cxx WriteDocumentBackgroundFill`). F3. Both parts are required for it to show. Continuous view: whole surface.
- **Page borders**: already drawn. Write `w:pgBorders` (17.6.10) by `DocxSectionEditor`, defaults `display=allPages`, `offsetFrom=text`. LibreOffice loses first-page-only (`SectionPageBorders` always writes allPages); ours must keep it.

### 4.11 Insert table options

LibreOffice: `uibase/shells/basesh.cxx:3201 InsertTable` (a selection becomes a table; not in footnotes), dialog `ui/table/instable.cxx` (details not checked).
Ours: the size grid stays. Add "Insert table..." for more rows/columns than the grid and for width (fixed / contents / window = `w:tblLayout`, `w:tblW`), then "Text to table" (tab or comma) as its own piece.

## 5. What SECTIONS-MILESTONE.md lacks (update only; nothing here starts work)

1. It lists MS-OI29500 as unread. Read now: `w:sectPr` is not allowed in tables, headers, notes, comments or text boxes; `pgNumType` start decides odd/even; `lnNumType` start is the number of lines skipped (0-32767), `countBy` 1-100; a missing first header in later sections uses the previous section's first header.
2. LibreOffice import `PropertyMap.cxx`, now read: `CopyLastHeaderFooter` :1127, `InheritOrFinalizePageStyles` :1330, `CreateEvenOddPageStyleCopy` :1529, `CloseSectionGroup` :1659 to ~1900. After line 1760: the page style goes on the paragraph holding the page break, otherwise on the previous section's last paragraph, with the number offset there. A nextColumn section becomes a column break only with more than one column; its own TODO calls the rest broken.
3. Export bodies, now read: `SectionBreak` (7563), `SectionLineNumbering`, `SectionTitlePage`, `SectionPageBorders`, `SectionPageNumbering`, `SectionType`; `WriteHeadersFooters` writes **empty** parts after a nextPage section to break inheritance.
4. Existing bug to add to phase 1: `DocxSetNoteProperties` over several sections, and any `continuesStep` splices at different places, take two undos.
5. Still unread: `unsect.cxx`, `docnew.cxx` / `ndsect.cxx` section insert and delete, `copyHeaderFooter`'s body, `StartSection`.

## 6. Order of work

Branches: **L** = `pages-layout-rebased` (+ app `-3`), **R** = `wip/replace-speed-2`, **N** = notes-links (no commits; uncommitted edits seen 22:38 in `DocxNoteEditor`, `DocxParagraphEditor`, `DocxParagraphFormatter`, `DocxParagraphText`, `DocxRunEditor`, `DocxClipboardHtml`, `DocxStyleFromText`, new `DocxLinks.cs`), **F** = docx-fidelity (no commits or edits at that time; its files cannot be checked).

"Common service files" = `DocxWindowedDocument.Editing.cs` (L, R), `DocxEditJournal.cs` (L, R), `DocxEditStep.cs` (L).
"Common app files" = `FastDocViewOpenDocuments.Editing.cs`, `FastDocViewModels.cs`, `Dispatcher.cs`, `notebooksApi.ts`, `useFastDocViewEditor.ts`, `fastDocView.json` he/en (all L).

| # | Piece | Files (branch that changes them) | Can start |
|---|---|---|---|
| 1 | F1: break counts as `\n` on both sides | `notebookDomText.ts`, `fastDocViewEditableParts.ts` (none) | **now** (N may reach `notebookDomText.ts`; no edit seen) |
| 2 | Symbol picker, plain characters | new `SymbolGroup.vue`, new symbol dialog; `fastDocView.json` (L) | **now**, strings hunk after L |
| 3 | F4: `storyChanged(id)` | `pagedHeaders.ts` (none); the call in `pagedView.ts` (L, R) | **now** in `pagedHeaders.ts`; the call after L, R |
| 4 | F2 + page break, column break, blank page, keys | new `DocxRunInserter.cs`; `DocxNoteEditor.cs` (N); common service + app files; `shortcutRegistry.ts` (none); new `PagesGroup.vue`; `PageSetupGroup.vue` (L) | new C# file now; rest after L, R, N |
| 5 | Date/time and fields at the caret | new `DocxFieldWriter.cs`; common files; new `FieldsGroup.vue` | writer file now; rest after 4 |
| 6 | Picture, inline | new `DocxPictureWriter.cs`; `DocxWindowedDocument.NotesSave.cs` (none); common files | writer file now; rest after 4 |
| 7 | F3: part change in one step | `DocxLiveBody.cs` (R), `DocxWindowedDocument.NotesSave.cs`, common service files | after L, R |
| 8 | Edit an existing header / footer on the page | `FastDocViewPagedView.vue`, `useFastDocViewPagedEditing.ts` (L), `pagedView.ts` (L, R), note editor files (N) | after 3, 7, N |
| 9 | New header/footer, different first, odd/even; one-section documents | `DocxSectionEditor.cs` (L), `DocxDocumentParts.cs` (L) | after 8 |
| 10 | Page number gallery, format, start at; one section | 5 + 9's files | after 9 |
| 11 | Line numbers: read and draw, then set | `DocxWindowedDocument.cs` (L), `WordDocumentSection.cs` (L, R), `pagedDocumentSource.ts` (L), `pagedMeasurer.ts`, `pagedView.ts` (L, R) | after L, R |
| 12 | Cross-reference to headings with a bookmark and to notes | 5's files | after 5 |
| 13 | Insert table dialog; text to table | `TableGroup.vue` (none); common files | after L |
| 14 | Hyphenation settings | `DocxCompatibilitySettings.cs` (L); 7's files | after 7 |
| - | Watermark, page colour, page borders, bookmark button, comments, link | - | after the user answers 1.3 |
| `[S]` | Section breaks, link to previous, per-section header / numbering / line-number / border changes, reference to a new target far away | - | after the user reviews SECTIONS-MILESTONE.md |

Why this order: 1 is a likely bug in documents people already have; 4 is the most used missing command and builds F2; 5 and 6 reuse F2; 8-10 are the biggest gain but need F3 and F4; 14 does nothing for Hebrew.

## 7. Clashes between LibreOffice and Word

| # | Clash | Proposal |
|---|---|---|
| 1 | Page break: LibreOffice = break before the new paragraph; Word's command = a break in its own paragraph | LibreOffice's; the same XML LibreOffice exports; Word test confirms pages |
| 2 | Odd/even and first page: per page style vs `evenAndOddHeaders` for the whole document and `titlePg` per section | Word's scope, since that is the file |
| 3 | First page header missing in section 1: Word blank, LibreOffice copies the main one | write the copy, both then show the same |
| 4 | Fixed date: LibreOffice a locked field; Word plain text (Word's side from memory, not checked) | plain text; if the user wants LibreOffice's rule strictly, a locked field also opens in Word |
| 5 | Line numbers: one per document, no undo, every 5th vs per section, every line | Word's file model and default; with undo |
| 6 | Page borders on the first page only are lost by LibreOffice's export | keep Word's |
| 7 | Hyphenation is a paragraph property in LibreOffice, a document setting in Word | Word's setting |
| 8 | Break inside a table: LibreOffice stores it, layout ignores it | refuse |

## 8. Tests per piece

Every piece: service test (exact XML, undo and redo back to the same bytes, journal replay after a restart, save and read back, schema check, untouched parts byte-equal); live test in `notebook-live.yml` (both views, Hebrew and English, a second window, one undo); real Word in `docx-package-save.yml` (opens without repair, Word's own reading checked). Speed: key to paint and longest frame on 50,000 paragraphs beside Monaco in the same run, where Monaco has an equivalent.

| # | Extra checks |
|---|---|
| 1 | paragraph with an inner page break and column break: type before, after; must fail before the fix |
| 2 | right font and caret after; works in a second window |
| 3 | same height = no relayout; new height = visible pages first |
| 4 | middle, start, end, empty paragraph, list item, selection over several paragraphs, table cell refused, note refused; Word page count = ours |
| 5 | Word updates the field to the same text; format with spaces; Hebrew text around it |
| 6 | png/jpg/bmp; two pictures get different ids; memory stays flat with a large file; undo then save leaves no unused media part |
| 7 | body + settings in one undo; crash between edit and save |
| 8-9 | shared header changes on all pages; taller header moves the body; first and even pages; pictures already in the header kept; several sections: disabled commands stay disabled |
| 10 | running it twice replaces; "of N"; Hebrew letters; start 0 and an even start |
| 11 | against Word: countBy, start, restart, suppressed lines, tables; edit on page 1 with continuous numbering |
| 12 | Word updates the reference to our text; deleted target |
| 13 | widths in Word; text with uneven tabs |
| 14 | settings order valid; other settings untouched |

Existing places: `DocxPageSetupEditTest`, `DocxColumnsEditTest`, `DocxHeadersFootersTest`, `DocxNoteEditTest`; `e2e-hosted/page-layout-scenario.mjs`, `notebook-scenario.mjs`; `paged-layout-golden.yml` for 3, 4, 8, 9, 11. Each format piece also updates NOTES.md and SUPPORTED / UNSUPPORTED-FEATURES.md.

## 9. Not checked

- **Word itself** (nothing was run in Word): Ctrl+Enter in mid-paragraph and in a table; what Blank Page writes; whether a fixed date is plain text; the XML of its watermarks; whether blank lines and table lines are numbered; switching to Pages view for headers; webp.
- **LibreOffice**: `fldref.cxx` beyond a search, `instable.cxx` details, picture auto-size, `\h` on export, `unsect.cxx`, `docnew.cxx`, `ndsect.cxx`.
- **Chromium**: `hyphenate-limit-lines`.
- **Ours**: the F1 refusal (read, not run); Hebrew-calendar dates in `WordFieldEvaluator`; deleting a field at its edge; whether paste drops pictures (searched the HTML paste file only); the notes-links and fidelity work, not committed yet; its uncommitted edits were listed, not read.

## Requirement from the user (2026-12-23) for pieces 8 to 10: headers and footers, page breaks, odd and even pages

1. A page break put in, removed or undone shifts the pages after it: each takes its header anew from its own number (odd /
   even, first page, page number), also pages laid out only when idle; the same after any edit that adds or removes a page,
   and with the blank page before an odd / even section. No page keeps the header of its old number.
2. Different odd and even: a command on / off; the even header made as a copy as LibreOffice does (CopyMasterHeader) and
   brought back when switched on again; w:evenAndOddHeaders in settings.xml (whole document); each edited on its own page,
   one undo step. Together with w:titlePg, a page number start that makes page 1 even, and several sections.
3. Tests: a live check that inserts and undoes a page break in a document with odd / even / first headers and reads every
   page's header; the saved file in real Word (which header is on which page); an untouched even header kept as it was.
4. A page break inside a header: measure what Word does (not checked), then refuse or follow.

## SOURCE CHECK 2026-12-23 of all but 4.1: NOT YET - settle each piece before building it (checker a8f9091259507c138)
4.2 is replaced by headers-footers-design.md; 4.4 and 4.9 largely by fields-design.md.
- 4.5 line numbers: missing restart at a paragraph / section, w:distance, none in notes, headers, text frames; side for Hebrew: Word probe.
- 4.6 hyphenation: missing the rules for the last word of a paragraph, column, page; Chromium support not checked.
- 4.3 page numbers (textfld.cxx:1160-1500): a second run removes the old number by its bookmark; turns the header on itself; mirrors only with 2-3 pages or more; splits off a new first line if there is text.
- 4.7 picture: SwWrtShell::InsertGraphic + GetGraphicDefaultSize (fews.cxx) fits width AND height; camera rotation (view2.cxx:341-393); a selection replaced; a message per kind of failure; automatic caption; SVG beside the PNG; tracked changes force inline.
- 4.8 symbol: font set for the character's own script, then restored (InsertSymbol); selection replaced in the same undo step.
- 4.10 watermark: width = text area in portrait, page height minus margins in landscape; behind the text, centred; header height unchanged (tdf#108494). LO also writes a picture background.
- 4.11 insert table: name, columns, rows, heading, repeated rows, "don't split", styles, a warning above 255 rows or 63 columns; fixed / contents / window width is Word's: say so. Text to table: refused if the range holds a table; ACCEPTS all tracked changes in it first (tdf#153115): the user must be told; keeps the first paragraph's direction.
Not opened: AutoCaption, watermark undo, Word's watermark XML, our code.
