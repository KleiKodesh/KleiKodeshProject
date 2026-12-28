# Word's Home tab in the notebook editor: inventory and design (2026-12-22)

Read-only research: no product code, build, test or CI run.

Sources (opened for this work)
- App `origin/master` d755efb0c, FastDocView `origin/master` 14eca8bc (the app's pin). Paths: `fdv/` = FastDocView/FastDocView, `ui/` = KitveiHakodesh/vue-frontend/src/features/fast-doc-view.
- LibreOffice core 519be9d06c2c387fa331246468c7fa28efcec5ca (`sw/` = sw/source, `cui/` = cui/source). "LO" below.
- ISO/IEC 29500-1 text as quoted by Microsoft's Open XML SDK pages; [MS-OI29500] ("OI") pages; Microsoft's Word keyboard-shortcut page ("KB").
- Large ranges: `large-formatting-design.md` + `libreoffice-decisions.md` (clashes C1-C9 there). Pastes: `big-paste-design.md`.

Branch marks: **[P]** pages-layout-rebased, **[R]** wip/replace-speed-2, **[F]** docx-fidelity worktree, **[N]** notes-links worktree (both uncommitted, seen 22 Dec), **[ ]** untouched by all.
No mark on a file = [ ].

---

## 1. Inventory

Status: **exists** / **partial** / **absent** / **elsewhere** (placed elsewhere on purpose; never proposed for the ribbon).

### 1.1 Clipboard

| Command (Word key) | Status | Where / what is missing |
|---|---|---|
| Cut, Copy, Paste, Select all | **elsewhere** | text's right-click menu (`ui/useFastDocViewContextMenu.ts`) + keys. Evidence: commit 6aaecb1d8 "Cut, copy, paste and select all left the More tab: they are in the text's right-click menu"; comment `ui/ribbon/fastDocViewRibbon.ts:25` |
| Paste options: keep source / merge / text only | **elsewhere** | submenu of that menu, the button after a paste (`ui/FastDocViewPasteOptions.vue`), Ctrl+. (same commit). Works. LO has no such button (C2) |
| Copy into Word, Search selection in library, clean-copy options | **elsewhere** | same menu; the app's own |
| Paste fidelity | **partial** | `ui/fastDocViewPasteHtml.ts` RunLook carries bold, italic, underline, colour, highlight, size only: no font, strike, sub/superscript, underline style. Service `ApplyEditActionCore` "replace" takes the same six |
| Paste Special dialog (KB: Ctrl+Alt+V is NOT it, see clash K1) | absent | the three paste options cover its text-only and formatted choices |
| Paste text only (Ctrl+Shift+V) | **partial** | works from the menu; the key is Paste Formatting with us (K1) |
| Format Painter (Ctrl+Alt+C / Ctrl+Alt+V) | **partial** | `ui/ribbon/RibbonPainterButton.vue`, once + sticky, Esc. `ui/useFastDocViewClipboard.ts` readFormat copies B/I/U, colour, highlight, size and Normal/H1-H3 only: no font, strike, sub/superscript, underline style, other styles, alignment, indents, spacing, lists. Auto black is guessed from drawn colour. **Bug:** a whole paragraph selected inside one block gets no paragraph formats (`insideOne`); LO gives them |
| Clipboard pane | unclear | 1.6 |

### 1.2 Font

| Command (Word key) | Status | Where / what is missing |
|---|---|---|
| Font, size, B / I / U, strike, sub / superscript, clear formatting, change case (Shift+F3), grow / shrink (Ctrl+Shift+> <) | exists | `ui/ribbon/groups/TextGroup.vue`, `ui/useFastDocViewFormatting.ts`, `fdv/Docx/DocxParagraphFormatter.cs` WithFormat, `DocxCaseChange.cs`. Complex-script pairs written together |
| Underline styles | **partial** | 9 of 17 + none offered; the service takes all 17 |
| Underline colour | absent | no field in DocxRunFormat; drawn already |
| Highlight | **partial** | 8 of 15 colours (`ui/fastDocViewFontChoices.ts` HIGHLIGHT_CSS); the service checks the name |
| Font colour | **partial** | automatic + 12; no More Colours, no theme colours |
| Ctrl+] / Ctrl+[ (1 pt) | absent | |
| Double strike, small caps (Ctrl+Shift+K), all caps (Ctrl+Shift+A), hidden, double underline key (Ctrl+Shift+D), words-only key (Ctrl+Shift+W) | absent | no field; caps, smallCaps, dstrike, vanish are drawn (`fdv/DocxHtml/DocxStyleCascade.cs` ~640) |
| Character shading / border | absent | shd, bdr drawn |
| Text effects (outline, shadow, glow...), emphasis mark | absent | drawn |
| Font dialog (Ctrl+D) | **partial** | `ui/FastDocViewFontPane.vue` (Ctrl+D): font, style, size, colour, underline style, strike, sub/superscript, preview. Missing: the rest of this table, separate Latin / complex-script font, style and size, Set As Default |
| Advanced tab: spacing, scale, position, kerning | absent | w, spacing, position drawn; no `w:kern` case found in DocxStyleCascade |
| OpenType options (ligatures...) | absent | LO writes them its own way: not checked. Not planned |

### 1.3 Paragraph

| Command (Word key) | Status | Where / what is missing |
|---|---|---|
| Alignment (Ctrl+L/E/R/J), direction, indent steps (Ctrl+M, Ctrl+Shift+M), show marks (Ctrl+Shift+8) | exists | `ui/useFastDocViewParagraph.ts`, `fdv/Docx/DocxWindowedDocument.Paragraphs.cs` SetParagraphFormatLocked, `DocxParagraphProperties.cs` |
| Bullets, numbering, multilevel libraries | exists | 7 bullets; 9 number formats incl. Hebrew hebrew1 / hebrew2; 3 multilevel (one Hebrew). Typed "- ", "1. ", "א) " start a list (`ui/fastDocViewTypedLists.ts`). Missing key: Ctrl+Shift+L |
| Restart at 1, continue numbering, set numbering value | absent | the drawing reads startOverride (`fdv/DocxHtml/DocxNumberingDefinitions.cs:90`) |
| Change list level | **partial** | indent / outdent and Tab-like steps only; no level menu |
| Define new bullet / number format / multilevel list, list styles | absent | |
| Adjust list indents, follow number with, number alignment | absent | |
| Sort | **partial** | ribbon ascending / descending by text (SortParagraphsLocked, invariant culture). Missing: number / date, fields, keys 2-3, language, header row. **By reading: all chosen paragraphs are held at once** |
| Line spacing menu | exists | 1, 1.15, 1.5, 2, 2.5, 3; space before / after 12 pt on / off (amount of "Add space after" unsourced in NOTES). Keys Ctrl+1/2/5 absent |
| Shading | **partial** | plain fill only: no pattern, no theme colour |
| Borders | **partial** | sides, all, outside, inside, none; always single ½ pt auto. No style, colour, width, distance, between line dialog, horizontal line |
| Paragraph dialog | **partial** | `ui/FastDocViewParagraphPane.vue`: alignment, direction, indents, special, spacing, line rule. Missing: outline level, mirror indents, "don't add space between paragraphs of the same style", **the whole Line and Page Breaks tab**, Tabs button |
| Keep with next, keep lines, page break before, widow control | absent as commands | read for Pages view (DocxStyleCascade.cs:348-351) |
| Suppress line numbers / don't hyphenate | absent | |
| Tabs dialog | absent | tab stops with leaders are drawn |
| Hanging indent (Ctrl+T / Ctrl+Shift+T), reset paragraph (Ctrl+Q) | absent | values can be set in the dialog; clear-all resets more than Ctrl+Q |

### 1.4 Styles

| Command (Word key) | Status | Where / what is missing |
|---|---|---|
| Gallery, apply, create from selection, update to match, rename, delete own; Ctrl+Shift+N, Ctrl+Alt+1-3 | exists | `ui/ribbon/RibbonStyleGallery.vue`, `ui/useFastDocViewStyles.ts`, `fdv/Docx/DocxWindowedDocument.Styles.cs`. Update / rename / delete are in the tile's right-click menu on purpose (95c9a594d) |
| Apply: removing direct formatting | **partial** | today nothing is removed; LO's rule is decided in large-formatting-design (rule 5, C9) |
| Modify Style dialog (based on, next, all formats) | absent | only by example |
| Character styles, linked styles on part of a paragraph | absent | gallery holds paragraph styles only |
| Clear All in the gallery / clear formatting | exists | Ctrl+Space, clear button |
| Styles pane (Ctrl+Alt+Shift+S), Apply Styles (Ctrl+Shift+S), inspector | absent | |

### 1.5 Editing, and other buttons placed elsewhere on purpose

| Command | Status | Place and evidence |
|---|---|---|
| Find, Replace (Ctrl+F, Ctrl+H) | **elsewhere** | search button at the end of the **tab strip** (`ui/ribbon/FastDocViewRibbon.vue` ribbon-search; off until the page is ready), VS Code find bar (`VsCodeFindBar.vue`), keys. Commit e07bfdbb5: "Zoom, read aloud, find and replace, undo and redo are at the tab strip's end". VS Code's syntax is the user's choice, so Word's special codes are not missing |
| Undo / redo with step lists; zoom; read aloud | **elsewhere** | tab strip end, same commit; in narrow windows rows of the layout menu |
| Save, Save as, open in Word, details, delete | **elsewhere** | File tab of the strip (17c5b6623) |
| AutoSave, stop editing (own files only), ribbon layout, side-panel button | **elsewhere** | tab strip |
| Go to heading | **elsewhere** | side panel: Table of contents (Ctrl+K, with search); title-bar breadcrumb |
| Go to page (by picture) | **elsewhere** | side panel: Page thumbnails (Pages view only) |
| Search results list | **elsewhere** | side panel: Search results (Ctrl+Shift+K) |
| Go to footnote / endnote | **elsewhere** | View tab, "Go to" menu |
| Find by format / by style | absent | no find option for it |
| Select text with similar formatting | absent | |
| Repeat (F4) | absent | not a Home button in Word; listed for its key |

Other title-bar, `AppNavSidebar` and `AppTabStrip` buttons (home, history, workspaces, split, widgets, theme, app tabs) belong to the app, not to the editor.

### 1.6 Unclear: absent, and I found no sign whether on purpose
Not in the order of work; ask the user.
1. **Go To page by number** (Ctrl+G / F5). The View tab leaves out the reader's page box (`ui/FastDocViewToolbar.vue`), reason not found.
2. Clipboard pane (history of copies).
3. Select Objects / Selection Pane.
4. Dictate, Editor and add-ins, on Word's newer Home tab.

---

## 2. Rules for every piece
- **Service:** one named edit = XML splices of the touched paragraphs only = one undo step = one journal record. New fields go into the existing key=value records (`DocxRunFormat`, `DocxParagraphFormat.Encode/Decode`): old journals still replay. Values checked before anything changes.
- **Order:** children in schema order (`RunPropertyOrder`, `DocxParagraphPropertyXml.Order`); unknown children kept.
- **Only what the user changed is written** (LO dialogs: `cui/tabpages/border.cxx` SvxBorderTabPage::FillItemSet, `chardlg.cxx`, `paragrph.cxx` compare each control with its saved state). A mixed value shows empty.
- **State** (pressed, dialog values): read for the selection as large-formatting-design decides (mixed = on; 10,000-paragraph cap), never from drawn rows once its commit 4 lands.
- **Large ranges:** run formats, alignment, spacing, keep options, tabs, borders become pending ranges there without extra work, as they are plain "set property" commands. Lists, sort, change case stay eager.
- **Windowed:** no command reads more than its selection; dialogs read styles.xml / numbering.xml only (small parts already loaded).
- **Page:** `useHostWindow()`, teleport to `hostWindow.document.body`; strings in en + he; keys in `shortcutRegistry.ts` (scope docEditing); Office icons through `IconWord.vue`. Dialog pages go into the one shared dialog `FastDocViewTextDialog.vue` (user's merge, a122720dd). No new dialog where a tab does.
- **Hebrew:** "start / end" logic, never left / right, except borders (physical sides). Latin and complex-script values written in pairs unless the user sets them apart.

---

## 3. Design per command

### 3.1 Font effects, underline, colours
| Command | XML and Word's rule | LO | Ours |
|---|---|---|---|
| All caps / small caps | `w:caps`, `w:smallCaps`: display only, exclusive (ISO) | `sw/filter/ww8/docxattributeoutput.cxx` CharCaseMap: one on; off = both `val=false` | field `Caps`: all / small / none. Turning one on removes the other. Off = explicit 0 (toggle property: a style's caps would show again). In Hebrew nothing changes on screen; Latin only |
| Double strike | `w:dstrike`, exclusive with `w:strike` | CharCrossedOut | field `DoubleStrike`; on writes strike 0 |
| Hidden | `w:vanish` (toggle) | CharHidden | field `Hidden`. **Needs renderer work first:** hidden runs are skipped or `display:none` today (`DocxBlockHtmlRenderer.cs:754`, `WordRunFormatting.cs:264`), so the user could not get the text back. It must show, dotted-underlined, while Show marks is on. Own step, after [P] (DocxBlockHtmlRenderer.cs) |
| Underline colour | `w:u w:color`; missing = auto from the style (OI) | CharUnderline: val + color + theme | field `UnderlineColor`; keep `w:val`; no underline = no colour |
| Underline styles | `w:u w:val`, 17 | same | show all 17 in the dialog; the ribbon menu keeps its short list |
| Highlight | `w:highlight`, 15 names + none | CharHighlight: nearest name | the 7 missing colours in the grid |
| More colours | `w:color`, RRGGBB | CharColor writes theme attributes too | one colour field with hex, in the swatch grid. A direct pick removes themeColor / Tint / Shade, else Word shows the theme |
| Ctrl+] / [ | sz + szCs ±2 half-points | LO's keys Ctrl+] / [ are its Grow / Shrink, ±2 pt | Word's 1 pt, per run, as grow does (clash L1) |

Grid, theme colours: later (3.8), needs the theme part.

### 3.2 Character spacing and separate complex-script fields
- XML: `w:spacing` twips, -31680..31680; `w:w` 1-600 %; `w:position` signed half-points; `w:kern` = smallest size kerned, 0-3277 half-points (ISO, OI).
- LO: `cui/tabpages/chardlg.cxx` FillItemSet; export CharKerning, CharScaleWidth (clamped 1-600), CharEscapement, CharAutoKern (writes 2 when on; LO holds only yes / no, clash L4).
- Ours: an "Advanced" part of the font pane; kerning = checkbox + size, as Word. `w:position` 0 = removed look (explicit 0 over a style).
- **Complex script** (first for Hebrew): the font pane gets two groups as in Word and LO (Western / CTL pages): "Hebrew text" (cs, szCs, bCs, iCs) and "Latin text" (ascii + hAnsi, sz, b, i). DocxRunFormat gets `FontNameCs`, `FontSizeCs`, `BoldCs`, `ItalicCs`; null = as the Latin field, so every ribbon button and old journal keeps writing pairs. The pane sends only the changed group. The ribbon size and font fields show the group the text at the caret uses.

### 3.3 Lists: restart, continue, set value, level, indents
**LO model:** a paragraph carries "restart" + optional value (`sw/core/doc/docnum.cxx` SetNumRuleStart, SetNodeNumStart); undo `sw/core/undo/unnum.cxx`. Dialog and menu in `sw/uibase/shells/textsh1.cxx` (NEWSTART, NEWSTART_AT, FN_NUM_CONTINUE: looks for the earlier numbered, then bullet list; drops restart flags; off when none is found).

**LO file form:** `sw/filter/ww8/ww8atr.cxx` ParaNumRule + `wrtw8num.cxx` OverrideNumRule, AddListLevelOverride: the restarted paragraph alone points at a **new `w:num` on the same abstractNum** with `w:lvlOverride/w:startOverride`; the items after it keep their num and count on from it.

Rules for the new num:
- Overrides for levels 0..n without gaps, the other levels with their own start (tdf#153104 in LO's code: Word reads a missing one as 0).
- `w:lvlRestart` and `w:start` inside an override are ignored by Word (OI), so only startOverride is written.

**Ours**
- `Restart=N` on one paragraph: new num through `numbering.Add` + `_addedLists`; numPr's numId of **that paragraph only**. Local whatever the list's length.
- "Continue": the num of the previous numbered paragraph. LO searches back without limit; ours in windows of 64 blocks, through the block index if it holds the numId (not checked), and stops when input arrives. Under the caret's paragraph the existing continue rule stays.
- "Set value" = restart at N; "advance value (skip)" not done, LO has no such thing.
- **Word probe first:** that Word counts the following items on from a restarted one that has another numId, as LO relies on. If not, the following items up to the next restart get the new numId too: an eager range edit.
- Labels after the restart are refolded by the index as for any list edit; only shown ones redraw.
- Undo: an unused num may stay in numbering.xml, as with today's list edits.

**Level menu:** `ilvl` set directly; LO SwDoc::NumUpDown moves all or none; ours the same.

**Adjust indents:** LO `sw/core/edit/ednumber.cxx` SetIndent: from the first item all levels move, else that level only. Ours writes `w:lvl/w:pPr/w:ind` in the abstractNum, one undo step on the numbering part (numbering undo is new: today numbering only grows).

**Where:** the item's right-click menu (as LO and Word) + the end of the numbering menu.

### 3.4 Define new bullet / number / multilevel
- XML: `w:abstractNum/w:lvl` (start, numFmt, suff, lvlText, lvlJc, pPr/ind, rPr). Limits (OI): lvlText ≤ 31 characters, ≤ 9 `%n`; a `%n` above the current level voids the text; lvlJc only start / center / end; start ≥ 0.
- LO: `cui/tabpages/numpages.cxx` options and position pages (AllLevel, IsLegal); `sw/uibase/shells/txtnum.cxx` ExecSetNumber: the dialog edits the current rule in place; a library pick at a level changes the rule.
- Ours: one "List" page in the shared dialog: level list 1-9, format (Hebrew first: hebrew1 א ב ג, hebrew2, decimal, roman, letters), text around, start, alignment, indent, tab after, font. Changing an existing list writes a **new** abstractNum + num and moves the list's selected items, because Word's libraries share definitions (LO edits in place; clash L5).
- Remembered custom lists: only those in the document; no store of ours.

### 3.5 Format painter
- LO: `sw/uibase/uiview/formatclipboard.cxx` Copy takes the **last character** of the selection and its paragraph: all character and paragraph attributes, both style names. Paste, one undo: direct character formatting removed; character style; if paragraph formats apply: list off, paragraph style, then what differs from the styles.
- When paragraph formats apply (`sw/uibase/docvw/edtwin.cxx` MouseButtonUp ~5331): not when the selection is part of one paragraph; yes for a whole one, several, or a plain click. Ctrl = characters only; Ctrl+Shift = paragraph only.
- Ours: a service command `CopyFormat(block, offset)` returns an opaque record: run properties, pPr without sectPr, style ids. `PasteFormat(range, record)` is one edit and one journal record. List: numPr copied (Word: "applies the list", to probe; LO removes the list, then sets the attributes). The page stops reading drawn colours.
- Between two documents: style ids may differ. Match by style name; absent = write the resolved look directly. LO's Paste looks the name up in the target pool.

### 3.6 Paragraph dialog, page breaks, tabs, keys
**Line and Page Breaks tab**
- `w:keepNext`, `w:keepLines`, `w:pageBreakBefore`, `w:widowControl` (on by default, so off = explicit 0), `w:suppressLineNumbers`, `w:suppressAutoHyphens`.
- pageBreakBefore wins over keepNext (ISO); keepLines and widowControl do nothing in tables (OI).
- LO: `cui/tabpages/paragrph.cxx` SvxExtParagraphTabPage; export FormatKeep, ParaSplit, ParaWidows. LO counts widow / orphan lines; the file has only on / off, so ours is a checkbox.
- The laying out exists for the four; the page only relays out the changed range.

**Indents and Spacing tab**
- `w:contextualSpacing` (LO checkbox, PARA_CONTEXT_MARGIN), `w:outlineLvl` 0-9 (9 = body; ignored for Heading 1-9 styles, OI: field disabled there; LO ParaOutlineLevel), `w:mirrorIndents` (Pages view only; drawing of it not found in the renderer: write + keep, or leave out).
- **Bug by reading:** `beforeLines` / `afterLines` are removed when we write spacing, but `leftChars` / `startChars` / `firstLineChars` / `hangingChars` are not when we write `w:ind` (`DocxParagraphProperties.cs` Apply). They win in Word when not zero (OI), so our new indent would not show there. Fix in piece 2, with a test.

**Tabs page**
- `w:tabs/w:tab` (val, pos, leader), pos -31680..31680. Positions measured from the leading edge: right edge in Hebrew (ISO).
- LO `cui/tabpages/tabstpge.cxx` NewHdl_Impl / DelHdl_Impl / DelAllHdl_Impl; export ParaTabStop: at most 64 (more = Word reports corruption); an inherited stop that was removed is written `clear`.
- Ours: list + position + alignment + leader; writes only differences from the style. Default tab distance (settings.xml): shown, not changed at first.

**Keys:** Ctrl+T / Ctrl+Shift+T, Ctrl+Q, Ctrl+1/2/5, Ctrl+Shift+L (see K2).
- Ctrl+Q removes direct pPr except numPr, section, bidi (same list as style application; Word's own list to probe).

### 3.7 Borders and Shading
- XML: `w:pBdr` sides (val, sz in 1/8 pt, space, color), physical sides; `w:shd` (val pattern, color, fill); character `w:bdr`, `w:shd`. `custom` border value corrupts the file (OI): never offered. Neighbouring runs with the same `w:bdr` share one box (ISO).
- LO: `cui/tabpages/border.cxx`; export CharBorder, CharBackground (shd clear + fill).
- Ours: one dialog page: preview with sides, style, colour, width, distance, "apply to paragraph / text". DocxParagraphFormat.Borders grows from `top+` to `top+:single:4:1:auto`; the old form stays readable for the journal. Ribbon menu uses the last chosen line, as Word's does (from memory, not checked).
- Pattern list last: rare in Hebrew text.

### 3.8 Theme colours
Read theme1.xml (the renderer already resolves theme colours for borders); write `w:themeColor` + tint / shade **and** the resolved `w:val`, as LO's CharColor does. Word prefers tint when both are there (OI). Only useful in documents with a theme.

### 3.9 Styles
- **Modify Style:** the shared dialog on a style: name, based on, next, then font / paragraph / tabs / borders / list pages. LO: `sw/uibase/app/docst.cxx` Edit, tabs in `sw/ui/fmtui/tmpdlg.cxx`. XML in the style's rPr / pPr, `w:basedOn` (same type, no loops), `w:next` (paragraph styles only). ChangeStylesLocked already gives undo. No paragraph is touched; shown blocks redraw, Pages view relays out in the background.
- **Character styles:** `w:rStyle` on the run. LO: ApplyStyles with a character style. Gallery shows them; a linked style (`w:link`) on part of a paragraph applies its character half (ISO). Applying: which direct formatting goes = probe with C9.
- **Styles pane:** the side panel is the user's place for lists; ask before adding a tab there. Until then: gallery menu.
- **Clean direct formatting on apply:** done by large-formatting rule 5, not here.

### 3.10 Sort dialog
- LO: `sw/ui/misc/srtdlg.cxx` up to 3 keys (column, alphanumeric / numeric, direction), separator, language, match case; `sw/core/doc/docsort.cxx` SortText: stable, one undo, refuses anchored frames and non-text; locale collator; not-a-number = 0.
- Ours: the same options + Word's date type and "header row" as a later step. Collation: the paragraph's language (he-IL first) instead of invariant.
- Memory: keys first, held for the selection (text of the key only, not the XML); then paragraphs moved as **existing pieces** (`AddExisting` in the piece builder) instead of rewritten XML. A sort of the whole book still needs all keys: said plainly, it cannot be windowed.

### 3.11 Paste fidelity and keys (works where it is; no button moves)
- Carry font, strike, sub / superscript, underline style and colour, alignment, lists in the page's HTML reading and the service's "replace". LO: HTML content comes in as real content (`sw/uibase/dochdl/swdtflvr.cxx`; see libreoffice-decisions C2).
- After big paste (it rewrites the same path).
- Paste Special dialog: not proposed; the options menu covers it.

### 3.12 Find by format, select similar
- LO: `sw/core/crsr/findattr.cxx` FindAttrsImpl, `findfmt.cxx` FindFormatImpl. No "select similar" command found; its Find All by style selects all hits.
- Ours, find: a format filter in the existing find bar (style; bold...; font), run by the service in windows like the text search.
- Ours, select similar: needs a selection of many separate ranges. The editor holds one range (multi-range formatting not checked). So first: "find next with this formatting"; then range list + format commands on it. Late.

### 3.13 Emphasis marks, text effects
- `w:em` (dot, comma, circle, underDot): LO CharEmphasisMark. `w:outline`, `w:shadow`, `w:emboss`, `w:imprint`: LO CharContour, CharShadow, CharRelief. Checkboxes in the font pane.
- Word 2010+ effects (`w14:*`): kept and drawn today; a gallery is large work for little use. Last or never.

---

## 4. Order of work

Effort: S under a day of agent work, M one to two, L more: rough judgement, not measured. Each piece = FastDocView commit, pin, app commit; `User-facing: none` (notebooks are dev-only). Each also touches NOTES.md [P][R], docs/SUPPORTED-FEATURES.md [P], locales en / he [P], with small hunks.

Shared app files ("**App set**"): `Core/FastDocView/FastDocViewOpenDocuments.Editing.cs` [P], `FastDocViewModels.cs` [P], `notebooksApi.ts` [P].

| # | Piece | Value / effort | Files beside the App set | When |
|---|---|---|---|---|
| 1 | **List restart, continue, set value** (3.3); level menu | high / M | `DocxWindowedDocument.Paragraphs.cs`, `DocxParagraphProperties.cs`, `DocxNumberingDefinitions.cs`; `useFastDocViewParagraph.ts`, `useFastDocViewContextMenu.ts`, `ListLibraryMenu.vue` | **now** |
| 2 | **Paragraph dialog: Line and Page Breaks, same-style spacing, outline level** (3.6) | high / S-M | `DocxParagraphProperties.cs`; `FastDocViewParagraphPane.vue`, `FastDocViewTextDialog.vue`, `useFastDocViewParagraph.ts` | **now**; live check of pages after [P] |
| 3 | **Paragraph keys** + all 15 highlights, all underline styles, More Colours (page only; the service takes them) | medium / S | `shortcutRegistry.ts`, `useFastDocViewParagraph.ts`, `fastDocViewFontChoices.ts`, `FastDocViewSwatchGrid.vue`, `FastDocViewFontPane.vue` | **now**; app-key pairs after K2 |
| 4 | **Font effects** (3.1): caps, double strike, underline colour, ±1 pt; hidden as a second step ([P]) | high / M | `DocxParagraphFormatter.cs` [N], `useFastDocViewFormatting.ts`, `FastDocViewFontPane.vue`, `shortcutRegistry.ts` | after [N] lands (its hunks are elsewhere in the file: may start, rebase) |
| 5 | **Hebrew and Latin font, size, style apart**; spacing, scale, position, kerning (3.2) | high for Hebrew / M | as 4 | after 4 |
| 6 | **Full format painter** (3.5) | high / M | new `fdv/Docx/DocxFormatCopy.cs`, `DocxWindowedDocument.Editing.cs` [P][R], `DocxEditJournal.cs` [P][R], `Dispatcher.cs` [P], `useFastDocViewClipboard.ts` | after [P], [R], and 4-5 |
| 7 | **Tabs page** (3.6) | medium / M | `DocxParagraphProperties.cs`, new `FastDocViewTabsPane.vue`, `FastDocViewTextDialog.vue` | **now** |
| 8 | **Borders and Shading page**, character border / shading (3.7) | medium / M | `DocxParagraphProperties.cs`, `RibbonMoreButtons.vue`, new pane; character half: `DocxParagraphFormatter.cs` [N] | paragraph half **now** |
| 9 | **Modify Style** (3.9) | high / L | `DocxWindowedDocument.Styles.cs`, `DocxStyleUpdate.cs`, `StyleGalleryMenu.vue`, `useFastDocViewStyles.ts`, panes from 2, 5, 7, 8 | after 5, 7, 8 (reuses their pages) |
| 10 | **Character and linked styles** | medium / M | `DocxParagraphFormatter.cs` [N], `.Styles.cs`, gallery files | after large-formatting's style commit and the C9 probe |
| 11 | **Define new list formats, list indents** (3.4) | medium / L | files of 1 + new pane | after 1 |
| 12 | **Sort dialog** (3.10) | medium / M | `.Paragraphs.cs`, `DocxPieceRunBuilder`, new dialog | after [R] (piece code) |
| 13 | **Paste fidelity** (3.11) | high / M | `fastDocViewPasteHtml.ts`, `DocxClipboardHtml.cs` [N], Editing.cs [P][R] | after big paste, 4, 5 |
| 14 | **Find by format, then select similar** (3.12) | medium / L | `DocxWindowedDocument.FindReplace.cs` [R], `useVsCodeFind.ts`, `VsCodeFindBar.vue` | after [R] and regex replace |
| 15 | Theme colours, emphasis marks, old text effects, repeat F4 | low / M | `DocxParagraphFormatter.cs` [N], grid, panes | last |

- **1, 2, 7 and 8 all edit `DocxParagraphProperties.cs`**: one agent in sequence. 3 can run beside them if it leaves `useFastDocViewParagraph.ts` to that agent.
- Small bug, piece 2: `...Chars` indents (3.6).
- Small bug, any time: the painter's `insideOne` rule for a whole paragraph (one line; part of 6 if not done earlier).

---

## 5. Tests

**Service** (FastDocView.Tests), per piece:
- XML after the edit; undo gives the exact bytes back; redo; journal replay equal; schema check; schema order with neighbours present; unknown children kept; mixed Hebrew + Latin; in a table cell; a record without the new key still replays.
- 1, 11: `DocxListEditStressTest.cs`, `DocxNumberingAndPolicyTest.cs`; labels after the restart in the middle of 50,000 items; no gaps in overrides; only one paragraph's bytes change.
- 2, 7, 8: `DocxParagraphFormatEditTest.cs`: 65th tab refused; `clear` for an inherited stop; old border form.
- 4, 5: `DocxFormatEditTest.cs`: off over a style that is on = explicit 0; exclusive pairs; each script group alone.
- 6: painter from last character; whole / part / several paragraphs; other document.
- 12: he-IL order, numbers, stable, whole-book memory printed.

**Live** (`e2e-hosted/notebook-scenario.mjs`, workflow notebook-live.yml [P]): the command by key and by dialog, in a split-off window too; text drawn; saved docx read back; one Ctrl+Z.
- 1: numbers on the page after restart / undo. 2: Pages view: the paragraph's page before and after. 5: a Hebrew-only size change leaves Latin.
- Timings on the 123,007-paragraph book for each new command with a small selection, printed beside Monaco's key-to-paint (handoff task 6).

**Real Word in CI** (docx-package-save.yml [P]; build on [F]'s `scripts/word-edit-fidelity.ps1` + cases once landed):
- Ours opened by Word: no repair, and the object model gives the value: `Font.SmallCaps`, `.UnderlineColor`, `.SizeBi`, `ParagraphFormat.KeepWithNext`, `.TabStops`, `.Borders`, `ListFormat.ListString`.
- The same command done by Word, its file opened by us: same look.
- **Probes before code:** (a) numbers after a restarted paragraph when the followers keep the old numId; (b) what CopyFormat reads (first or last character) and whether a list goes along; (c) what Ctrl+Q removes; (d) C9, style application; (e) numbering on after an earlier list with plain paragraphs between.

---

## 6. LibreOffice against Word

| # | Matter | LO | Word | Proposed |
|---|---|---|---|---|
| L1 | Grow / shrink | ±2 pt | list of sizes; Ctrl+] [ 1 pt (KB) | Word's; ours already uses the list |
| L2 | Numbering button after plain text | continues the list before (NumOrBulletOn; only empty paragraphs may lie between) | new list after a plain paragraph (measured earlier, note in DocxParagraphLists; not re-measured) | keep today's: same in both cases that occur |
| L3 | Painter source | last character | not checked | probe (b); LO's until then |
| L4 | Pair kerning | on / off, writes 2 | from a size | Word's field |
| L5 | Changing a list's format | in place, all its items | not checked | new definition for the selected list |
| L6 | Widow control | line counts | on / off | on / off |
| L7 | Paste options, style clearing | | | C2, C9 in libreoffice-decisions |

**Keys, for the user to decide**
- **K1.** Current Word: Ctrl+Shift+V = paste text only; Ctrl+Alt+C / Ctrl+Alt+V = copy / paste formatting. Ours: Ctrl+Shift+C / V = formatting (older Word's), and the reader's menu shows the same two keys for "search in library" and "copy into Word". Proposed: Word's current keys.
- **K2.** Word keys that the app uses everywhere: Ctrl+1/2/5 and Ctrl+T / Ctrl+Shift+T / Ctrl+Shift+A (tabs), Ctrl+G (find next), Ctrl+Shift+K (search results panel), Ctrl+Shift+D (clean text, readers only: no clash), F4 (keep screen on). The registry allows an editing key on top of an app key while typing ("those default pairs are meant"). Proposed: take Ctrl+1/2/5 and Ctrl+Shift+A only if the user agrees; leave tabs' Ctrl+T, F4 and Ctrl+Shift+K to the app. Whether the native tab strip sees them first: not checked.
- **K3.** Sub / superscript: ours Ctrl+= / Ctrl+Shift+=; KB lists Ctrl+Shift+Minus / Ctrl+Shift+Plus. Add the first as a second key.

---

## 7. Not checked
- Nothing was run: "drawn" and "absent" come from reading the code.
- Word's behaviour in probes (a)-(e); anything marked "from memory".
- Whether the block index holds numIds; whether formatting several separate ranges is possible.
- Whether `w:mirrorIndents`, `w:kern`, `w:effect` are drawn (no case found in DocxStyleCascade.cs).
- LO: OpenType features' export.
- [MS-OI29500] number-format table (stNumFmt): page fetched, table not readable. KB does not show Ctrl+Shift+H or Ctrl+0.
- [F] and [N] are uncommitted: their file lists can grow.
- Placement history came from GitHub's commit list for the ribbon files (the local clone is shallow), so `git log -S` was not run over full history.
