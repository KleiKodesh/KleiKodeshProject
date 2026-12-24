# Decisions from LibreOffice's source (2026-12-22)

Source: github.com/LibreOffice/core master, commit **519be9d06c2c387fa331246468c7fa28efcec5ca** (2026-12-22 20:53 +0100). Access was
not refused. Paths are under `sw/source/` unless they start with another module. Line numbers are of that commit, for files opened.
Everything is by READING; nothing was run in LibreOffice or in Word. "Inferred" = follows from the code read. "Not checked" = not
opened or not run.

Clashes with our own rules are marked **[C1]**-**[C9]** and listed together at the end. None of them is decided silently.

---

## Paste

### 1. Page numbers, page count, scrollbar, fields while the layout is unfinished

**Answer.** LibreOffice shows neither estimates nor blocked values: it shows the REAL count of the pages laid out so far, which changes
as the idle layout goes on. Cross-references keep their old text until the layout is finished. And it lays out everything up to the
caret before the caret is shown, so the numbers at the caret are real.

**Path**
- End of the paste: `core/view/viewsh.cxx` SwViewShell::ImplEndAction (300-460) runs a non-idle SwLayAction with SetComplete(false), then paints.
- `core/layout/layact.cxx` SwLayAction::InternalAction (489): from the first visible page; IsShortCut (~1059) stops below the visible area; CheckIdleEnd (~90) stops for input.
- Then the caret: `core/crsr/crsrsh.cxx` SwCursorShell::EndAction (246-282) -> UpdateCursor (1971); no frame yet -> CalcLayout, whole layout (2322); else
  `core/text/frmcrsr.cxx` SwTextFrame::GetCharRect (~178) -> `core/text/txtfrm.cxx` GetFormatted (3646-3657) -> `core/layout/trvlfrm.cxx` SwFrame::Calc (1856) ->
  `core/layout/calcmove.cxx` SwFrame::PrepareMake (260-398), which formats every invalid frame BEFORE this one in the same body.
  The caret is at the paste's end (`filter/basflt/shellio.cxx` 220-232), so the whole paste is laid out first (inferred from the chain).
- **No page is made ahead for a paste.** `core/layout/frmtool.cxx` MakeFrames (2100) passes an end index, and InsertCnt_ (1527) estimates pages (CalcPageCount, 1570;
  `core/layout/laycache.cxx` 571) only when there is no end index (bStartPercent, ~1553), i.e. when a whole layout is built. CheckInsertPage (laycache.cxx 615) otherwise acts only on explicit breaks.
- Count: `core/crsr/crsrsh.cxx` GetPageCnt (1648), `core/view/viewsh.cxx` GetPageCount (2866) = page frames that exist now. Status bar: `uibase/uiview/view2.cxx` 1839-1970.
  Scrollbar: from the present document size, viewsh.cxx SizeChgNotify (~1294).
- Page-number fields: `core/doc/DocumentFieldsManager.cxx` UpdatePageFields (1215-1250), each time pages come or go (`core/layout/pagechg.cxx` 1489, 1653, 1757).
- Idle order: `core/doc/DocumentTimerManager.cxx` GetNextIdleJob: grammar, layout, then fields (cross-references, UpdateRefFields). SwLayIdle (layact.cxx 2407) yields to any input.
- Full layout forced with a progress bar (viewsh.cxx CalcLayout 1237-1290): print and PDF (`uibase/uno/unotxdoc.cxx` 2788), docx / rtf / doc export (`filter/ww8/docxexportfilter.cxx` 62),
  print preview (`uibase/uiview/pview.cxx` 1151), Repaginate (`uibase/shells/basesh.cxx` 968), updating a table of contents (`core/edit/edtox.cxx` 136, 178).
- Go to page N: `core/layout/trvlfrm.cxx` SwRootFrame::SetCurrPage (1012-1066) formats forward only until page N exists; past the end it stops on the last page.
- Settings: `Writer Content/Update/Field` (fields automatically), default on.

**Our design: change.**
1. Drop the sentence "estimated page numbers, as LibreOffice does". It is not so.
2. Page count and page-number fields: real numbers of the pages laid out, updated as the idle layout goes on. Cross-references and the table of contents: old text until the layout is done.
3. Print, PDF, table-of-contents update and any file that needs page numbers: finish the layout first, with progress.
4. Go to page N: lay out up to page N, no further.
5. The caret island with a gap above it: **[C1]**.

### 2. Paste options, Paste Special, unformatted paste

**Answer.** LibreOffice has no button after a paste and keeps nothing after a paste except the undo step. Paste Special and Paste
Unformatted read the system clipboard afresh at the moment they are chosen, and paste again at the cursor. No size limit was seen.

**Path**
- Menu only: `sw/uiconfig/swriter/menubar/menubar.xml` 106-109. A search for a paste-options control in sw, svx, include, vcl, sfx2 and officecfg found none.
- `uibase/shells/basesh.cxx`: SID_PASTE (~385-405), clipboard format list (412-445), unformatted (448-485), special (487-540) -> `uibase/dochdl/swdtflvr.cxx` PasteFormat (3491), PasteUnformatted (3576).
- One undo step: swdtflvr.cxx SwTrnsfrActionAndUndo (231-254).
- Own clipboard: a private copy document with all styles (PrepareForCopy 979-1216), until the clipboard is taken over (~SwTransferable 285). RTF, HTML and text are made only when asked for (GetData 489, WriteObject 705).
- Foreign clipboard (Windows): `vcl/win/dtrans/WinClipboard.cxx` getContents_noLock (~128-165) keeps a wrapper with the list of formats; `DOTransferable.cxx` getTransferData (233) fetches one format whole, for the paste only.

**Our design: change.** Drop both "keep the clipboard until the caret moves" and the 1 MB limit. After a paste keep only its place (which
blocks) and its undo step. An option = undo that paste, read the clipboard again, paste the chosen way. The button itself is Word's (our roadmap): **[C2]**.

### 3. HTML, RTF and own format: what is kept

**Answer.** Tables, images, links, lists and footnotes come in as real content, not flattened. Own format is preferred, then RTF, then
images, then HTML, then plain text. Styles already in the document win; missing ones are added. An HTML table pasted into a table cell
becomes plain paragraphs; only the own format can nest or fill cells.

**Path**
- Order: own transferable -> swdtflvr.cxx Paste (1486-1500), PrivatePaste (3906). Foreign: `sot/source/base/formats.cxx` 830-869, chosen in swdtflvr.cxx SelectPasteFormat (1439):
  ... RICHTEXT, own embed, RTF, PDF, PNG, JPEG, BITMAP, HTML, ..., STRING. RICHTEXT from another Writer is swapped for its own format.
- Styles by name: `core/doc/docfmt.cxx` CopyTextColl (1196-1200). RTF paste: `writerfilter/dmapper/StyleSheetTable.cxx` ~1119-1123 "don't update existing styles". Headers, footers and page style are not pasted (`PropertyMap.cxx` 1042, 1342).
- HTML: `filter/html/swhtml.cxx` streaming parser. TABLE_ON (1823-1847) makes a table only when not already in one and not in a footnote. Links stay links (`htmlgrin.cxx` NewAnchor 1144).
  Images are embedded; a remote one is FETCHED during the paste, else left as a link (InsertImage 307, ~486-497). Lists become real numbering (`htmlnumreader.cxx` 521-535). Footnotes only from LibreOffice's own HTML (`htmlftn.cxx` 178-212).
- Table on a table, own format: `core/frmedt/fecopy.cxx` ~940-1010: a clip that STARTS with a table, with the cursor in a cell's first paragraph, overwrites the cells; "Nested Table" is a separate command; cut or copied whole rows / columns are inserted (swdtflvr.cxx 1617-1690).

**Our design: change.** Recommendation 3 ("tables, images and links are a separate task, dropped until then") stays separate work but is no longer optional:
- Table -> real `w:tbl`; into a cell from HTML -> paragraphs; from our own copy -> fills the cells, nested only by its own command.
- Links -> `w:hyperlink`; lists -> numbering; images on the clipboard or as data: -> embedded; styles: the document's own wins, missing ones added.
- Remote images: **[C3]**. HTML against RTF order: we read HTML only (no RTF reader), so ours is own format, HTML, text. For a clip from Word, LibreOffice would take RTF.

---

## Regex replace

### 4. How far one match reaches; ^, $, \n, empty paragraphs; engine and limits

**Answer.** One match never leaves its paragraph. The one exception is the pattern `$` (or `^$`, `$^`) alone, which selects the paragraph end
or an empty paragraph. The engine is ICU with a step limit; a paragraph that hits the limit counts as "no match" and the user is told nothing.

**Path**
- `core/crsr/findtxt.cxx` FindTextImpl (397): one text node at a time. DoSearch (~757-970): `^` and `\A` alone match every paragraph's start (768-782); a pattern whose alternatives all end in `$` needs the paragraph end in range (784-803);
  `$` alone moves one place into the next paragraph (~943-970), false at the end of the document; `^$` only when the paragraph is empty. Another empty match (`x*`) is found as an empty place.
- `\n` in the PATTERN is only a line break inside the paragraph (CH_TXTATR_NEWLINE = `\n`, `sw/inc/hintids.hxx` 178). `\n` in the REPLACEMENT splits the paragraph (`core/doc/DocumentContentOperationsManager.cxx` lcl_GetTokenToParaBreak 1147; `\\n` escapes it).
- Engine: `i18npool/source/search/textsearch.cxx` RESrchPrepare (866-937): UREGEX_UWORD (Unicode words, so `\b` and `\w` know Hebrew), UREGEX_CASE_INSENSITIVE when case is aside. No multi-line flag, no dot-all. `\<` and `\>` are emulated.
- Limit: setTimeLimit(23*1000) (931), in ICU engine steps, not milliseconds (its comment: about 50 s on the developer's machine for one bad pattern); set per matcher call. No stack limit is set here; ICU's default: not checked.
- When hit: lcl_findRegex (940-956) returns false; its own TODO says a later version could tell the user. The search goes on with the next paragraph.
- Replacement: `unotools/source/i18n/textsearch.cxx` ReplaceBackReferences (265-354): `&` and `$0` whole match, `$1`-`$9`, `\t`, `\\`, `\&`, `\$`; plus `\uXXXX`. No case operators.

**Our design: change.**
- D2: a match stays in one paragraph. `\W+`, `\s+`, `[^x]*` match inside the paragraph only, so no whole text and no limit in paragraphs is needed; these patterns move to the fast route. For `a\nb`: **[C4]**.
- D3: the time limit is per paragraph. A paragraph that hits it counts as no match and the REST IS REPLACED (the design said nothing is replaced). Telling the user how many were skipped is our addition; LibreOffice does not.
- The syntax itself (`\w` without Hebrew, `$&`, `\u\L`) stays VS Code's: **[C4]**.

### 5. Replace All on very many matches

**Answer.** Find and Replace All use the same matcher at any count, so whole word is always honoured. At the 60,000th match LibreOffice asks to
turn undo OFF. It is one undo step. There is a progress bar and no Cancel button, except in that question.

**Path**
- `uibase/uiview/viewsrch.cxx` REPLACE_ALL (360-420), FUNC_Search (811) -> `uibase/wrtsh/select.cxx` SearchPattern (233) -> findtxt.cxx Find_Text (1083-1125, one StartUndo / EndUndo) -> `core/crsr/swcrsr.cxx` FindAll (1000), lcl_FindSelection (776).
- Threshold: coSrchRplcThreshold = 60000 (swcrsr.cxx 66, 846-866), only when undo is on. `core/crsr/viscrs.cxx` MaxReplaceArived (1042), text in `sw/uiconfig/swriter/ui/asksearchdialog.ui`:
  Yes = ALL undo history deleted, goes on without undo; No = stops and keeps what was replaced; Cancel = everything undone (select.cxx 242-246).
- Whole word: plain search only (textsearch.cxx 598-612, 833-852: delimiter = not a letter or digit). With regular expressions the box is cleared and disabled (`svx/source/dialog/srchdlg.cxx` 1222-1225).
- Where: body, footnotes, headers, footers and frames, one run (swcrsr.cxx 1098-1111 starts at the first section of the node array); comments only with their own option.
- Not found: hidden paragraphs and protected sections (`core/crsr/pam.cxx` GetNode 968-1043); field results (a placeholder character, findtxt.cxx lcl_CleanStr 182-395). Soft hyphens and comment anchors are skipped over unless the pattern has them. Hidden CHARACTERS inside a visible paragraph: no filter seen.
- Tracked deletions: findtxt.cxx ReplaceImpl (1127-1270): when shown, a match mixing deleted and normal text is refused; when hidden, the unseen text goes with it.
- **Formatting of the new text.** Change tracking OFF: by POSITION. `core/txtnode/ndtxt.cxx` ReplaceText (3946-4028) puts the text in place, so new character 1 keeps the look of old character 1, and so on; text beyond the old length takes the look of the last replaced character
  (Update 1311, UpdateMode::Replace, with IgnoreDontExpand). Change tracking ON: the first character's look for all (DocumentContentOperationsManager.cxx ReplaceRangeImpl 4870-4925).

**Our design**
- D1: keep (replace exactly what Find lists, any count).
- Undo: keep one step with no threshold. Our undo is pieces, not a record per match, so the 60,000 question has no use here: **[C5]**.
- Cancel: LibreOffice's only Cancel undoes everything; ours does the same, by dropping the prepared edit. Keep.
- D4 (another engine if ours is slow): LibreOffice has one engine and no fallback, so no answer. Stays open until measured.
- **6.8 is wrong and changes**: with tracking off, new text takes formatting by position; the first-character rule is only for tracked changes. The two differ only when a match crosses a change of formatting: **[C6]**.

### 6. Preserve case

**Answer.** It does not exist. No such option in `svx/source/dialog/srchdlg.cxx`, `include/svl/srchitem.hxx`, `viewsrch.cxx`, the search engine or its options, and ReplaceBackReferences has no case operators.

**Our design.** LibreOffice gives no rule, so VS Code's stays, as designed. **[C4]**

---

## Formatting large selections

### 7. Toggle on a mixed selection

**Answer.** Mixed turns ON. The state is merged over every paragraph of the selection; from 10,000 paragraphs on it gives up, and the command then
always turns ON, even when everything is already bold.

**Path**
- `svx/sdi/svx.sdi` 832-848 (Toggle = TRUE) -> `sfx2/source/control/bindings.cxx` Execute_Impl (964-1050): SET -> reversed; DEFAULT -> the pool value reversed; INVALID (mixed) -> true.
- State: `uibase/shells/basesh.cxx` GetTextFontCtrlState (2579) -> `core/edit/edattr.cxx` GetPaMAttr (60-160) -> `core/txtnode/thints.cxx` GetParaAttr (2218); differing nodes become invalid through MergeValues.
- Cut-off: getMaxLookup = 10,000 (edattr.cxx 54); a selection spanning that many nodes clears the set (113-117). `editeng/source/items/textitem.cxx` GetItemOfScriptSet (2801) then returns the default, which is not bold -> ON (inferred: a second press gives ON again).
- By script: GetItemOfScript (2811): Hebrew text is judged by the complex-script weight, Latin by the Latin one, a selection with both must agree. The command writes all three (basesh.cxx ExecTextCtrl 2440, nScripts).
- Style names and paragraph attributes: the same 10,000 cap (edattr.cxx 231, 263). The style box shows the first paragraph's style.

**Our design: keep, with corrections.** Mixed = on; cap 10,000. The design's "needs a press more to un-bold" is wrong: by LibreOffice's rule such a selection cannot be un-bolded by the toggle at all. **[C7]**
New: judge Hebrew by bCs, Latin by b.

### 8. Paragraph mark; links, fields, content controls, footnotes, protected text

**Answer.** The mark is formatted when the paragraph is selected WHOLLY (first to last character), a single paragraph included. The attribute then sits
on the paragraph, so its list number and the mark follow. Nothing inside the text is skipped: links, content controls, fields and footnote
anchors take the format. A protected section anywhere in the selection disables the whole command.

**Path**
- DocumentContentOperationsManager.cxx lcl_InsAttr (1426-2011): wholly selected nodes (1863-1995) -> thints.cxx SwTextNode::SetAttr (1982-2022): on the node, unless the paragraph has a link or character style (then as a text attribute, `core/txtnode/txtatr2.cxx` 68, 163, and the mark is NOT touched).
- An imported Word mark format is removed on wholly selected paragraphs (1504-1528, tdf#127606, setting APPLY_PARAGRAPH_MARK_FORMAT_TO_NUMBERING), so the number follows the new one.
  Numbers use the paragraph's font (`core/text/txtfld.cxx` 671-688); bullets drop its bold and italic unless DO_NOT_RESET_PARA_ATTRS_FOR_NUM_FONT is on (574-592).
- File: `filter/ww8/wrtw8nds.cxx` 3286-3337: the mark's w:rPr = the mark's own format, else a format at the very end, else the paragraph's.
- Order at the same place: AUTOFMT after INETFMT and CHARFMT (`core/txtnode/ndhints.cxx` 33-65, hintids.hxx 286-288), so direct format wins over the link's style.
- Caret with no selection: the word, or the whole link (1761-1790).
- Protection: `sw/sdi/_textsh.sdi` 1544 (SwOnProtectedCursor), `uibase/uiview/view.cxx` 720-726, `core/crsr/pam.cxx` HasReadonlySel (669-925): protected sections are found from the list of sections, not by reading paragraphs.
  Content controls: only a selection STARTING in a locked checkbox, picture or drop-down is refused.

**Our design: change.**
- Decision 3: yes. Write the look into the mark's w:rPr when the paragraph is covered wholly; not when partly. Also for one wholly selected paragraph, and for empty paragraphs inside a range.
  We write the mark also when the paragraph has a link (LibreOffice does not; there it is a side effect of its storage): **[C8]**.
- Decision 4: yes, format text in links, content controls, field results and footnote anchors; no skipping, no count.
- "A block that refuses": refused as a whole, up front, from the list of protected parts. Never found lazily.

### 9. Applying a paragraph style

**Answer.** It removes part of the direct formatting: all direct PARAGRAPH formatting, and character formatting that covers the whole paragraph. Formatting on part of
a paragraph, links and character styles stay. With Ctrl held, character formatting goes too. Numbering, page breaks and text direction stay.

**Path**
- `uibase/app/docst.cxx` ApplyStyles (1331-1390) -> `core/edit/edfcol.cxx` SetTextFormatColl (2194-2235) -> `core/doc/docfmt.cxx` SetTextFormatColl (1095), lcl_SetTextFormatColl (992), lcl_RstAttr (100-243).
- Kept by lcl_RstAttr (118-196): list and its level, page style, page break, direction, conditional style names.
- edfcol.cxx 2228-2236: RstTextAttrs with bExactRange removes formats spanning exactly the first to last character (`core/txtnode/txtedt.cxx` 617-633). For several paragraphs each is taken from 0 to its end, inside the first and last selection points (docfmt lcl_RstTextAttr, DocumentContentOperationsManager.cxx 4372).
- Lists: direct numbering is dropped only when the new style has numbering itself (docst.cxx bResetListAttrs; docfmt.cxx 1034-1085).
- Headings: the same command; besides, the outline level becomes the list level when the style belongs to the outline numbering (`core/txtnode/ndtxt.cxx` 4186-4203), and the outline list and chapter fields are updated per paragraph (`core/docnode/ndnum.cxx` UpdateOutlineNode 94).
- List style: only numbering plus a reset of indents (docst.cxx Pseudo; `core/edit/ednumber.cxx` SetCurNumRule 728); character formatting is not touched.
- A style on up to 119 characters at a paragraph's start makes an inline heading frame (docst.cxx 1264-1325).

**Our design: change.** Applying a style removes the paragraph's direct w:pPr except numPr, page break, section and bidi; numPr goes only when the style has numbering. It removes from the
runs each direct property that has the same value on ALL runs of the paragraph; differing ones stay; links and character styles stay. Ctrl removes all direct character formatting.
Today our SetStyle (`FastDocView/Docx/DocxParagraphFormatter.cs` 449, commit 0060756c) changes only w:pStyle and keeps all direct formatting, so this changes behaviour. Word's own rule may differ: **[C9]**. Decision 5: LibreOffice has no lazy outline, so no answer; keep heading and list styles as a second stage. The inline heading frame: not taken.

### 10. Storage, undo, docx

**Answer.** Per paragraph: a wholly formatted paragraph holds one attribute set on its node, a partly formatted one holds ranges; equal sets are one shared object. Undo is one step that
keeps the range, the command and the old values of every paragraph; redo runs the command again. The docx gets plain direct formatting on every run and mark, never extra styles.

**Path**
- thints.cxx SetAttr (1982), BuildPortions (643); `core/doc/swstylemanager.cxx` getAutomaticStyle (two pools, character and paragraph).
- Undo: InsertItemSet (3780) -> `core/undo/unattr.cxx` SwUndoAttr (786), UndoImpl (864, TmpRollback), RedoImpl (981); old values per node: `core/undo/rolbck.cxx` SwRegHistory (1392-1515).
- docx: wrtw8nds.cxx OutAttr (404-548) copies the node's attributes into EVERY run; mark at 3286-3337. `filter/ww8/docxattributeoutput.cxx`: `w:b` (8743), `w:bCs` (8853), off as val "false"; both written since all scripts are set.
  Toggle properties under a character style are written out as direct values (handleToggleProperty 563).

**Our design: keep.** Ranges until save, the undo step as before / after states, redo of the command, plain w:rPr / w:pPr in the file with b + bCs, and off as an explicit 0.
Per-paragraph storage would break our memory rule, so the range is the nearest: one shared set, held once instead of once per node: **[C5]**.

---


## Clashes and places without an answer (for the user or coordinator)

| # | LibreOffice | Our rule it meets | Nearest behaviour taken | To confirm |
|---|---|---|---|---|
| C1 | Lays out the whole paste before showing the caret; real numbers always | "As fast as Monaco"; no blocking | Caret's pages first, a gap above them, rest when idle. While the gap exists the page number at the caret is not known: show the real count so far and NO number at the caret, rather than an estimate | yes: a visible difference |
| C2 | No paste-options button; keeps nothing | The button is in our roadmap (Word) | Keep only the place; read the clipboard again; hide the button once the clipboard changed or the document was edited. Whether the host can tell that the clipboard changed: not checked | yes |
| C3 | Fetches remote images during the paste, blocking | Speed; privacy (a paste would call a web address) | Keep the address as a linked picture, fetch nothing | yes |
| C4 | One paragraph per match; ICU syntax with Unicode words; no preserve case | "Find & replace is VS Code's exactly, its syntax and results" (user, 2026-12-16) against "LibreOffice decides" (2026-12-22) | LibreOffice's REACH (one paragraph; `\W+` and `\s+` never cross), VS Code's SYNTAX and preserve case. `a\nb` then finds nothing across paragraphs, though it does today | **yes: two user decisions meet** |
| C5 | Whole document, whole copied document, and old values of every paragraph in memory; over 60,000 replacements undo is switched off | Nothing holds the whole document | Ranges, pieces, window reads; undo always kept | no: ours keeps more |
| C6 | New text takes formatting by position (tracking off) | Existing plain Replace All uses the first character's look; "same as Word" | By position. The saved file shows the same in Word either way. What Word itself does: not checked | yes: changes finished behaviour |
| C7 | From 10,000 paragraphs on, the toggle only turns on | - (a weakness of LibreOffice, not a rule of ours) | Same cap for reading. When a pending range covers the selection and answers at once, use its true answer, so a second press turns bold off | yes |
| C8 | Mark not formatted when the paragraph has a link or character style | What we save must look the same in Word | Always write the mark of a wholly covered paragraph | no |
| C9 | A style removes whole-paragraph direct formatting | Word wins where they differ; Word's rule not checked | LibreOffice's rule until the real-Word probe | after the probe |

## Not checked
- Anything run: no LibreOffice, no Word. The effect "the whole paste is laid out before the caret shows", "a second toggle turns on again" and "a timed-out paragraph is skipped" come from code only.
- ICU itself: its default stack limit, how `$` and `.` treat a line break inside a paragraph.
- RTF paste of tables, images and footnotes (assumed the normal import); how HTML's CSS styles are mapped on paste.
- LibreOffice's writerfilter for run formatting: how it turns equal formatting on all runs into paragraph attributes. The rule "same value on ALL runs" in 9 is our translation.
- The docx run written for a footnote anchor; formatting of a selection covering part of a field.
- Whether our own Replace All reaches footnotes and headers.
- Every Word behaviour named here.
