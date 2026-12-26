# Formatting over large ranges: research and design (2026-12-22)

Sources read
- FastDocView `origin/wip/replace-speed-2` eb92ae39 (paths below under `FastDocView/`, line numbers of that commit) and the diff of `origin/pages-layout-rebased` 015ae85a.
- App `origin/master` 6b2a599a7 (paths under `KitveiHakodesh/`).
- VS Code main 1c91914aed890a383db08033967cda600038c34a (paths under `src/vs/editor/`).
- LibreOffice core 032b9383b28e580b5f2c127c408ea846a623adc7.
- learn.microsoft.com: Word VBA pages, Open XML SDK element pages (they quote ISO/IEC 29500-1), [MS-OI29500]. Network was not refused anywhere.

Nothing was built or run for this document. "By reading" = seen in the code, share of the time not measured. n = paragraphs in the range, B = bytes of the range.

## 0. Numbers that exist

GitHub run **51035119352** (docx-package-save, FastDocView `pages-layout-rebased` 3d09ce38, success), `--edit-stress-file samples/dor-hamelaktim-shabbat.docx`, 123,007 blocks, body 87.4 MB. SERVICE ONLY (no page, no RPC):

| select-all | edit ms | undo ms |
|---|---|---|
| bold | 1887.54 (a second sample: 1881.78) | 587.35 / 614.16 |
| strikethrough | 1770.82 | 686.93 |
| superscript | 2298.91 | 653.99 |
| grow font | 1734.13 | 586.20 |
| font name | 1685.79 | 587.42 |

- Same run: bold kept 97.1 MB of heap and allocated 2135.1 MB (put in 92.7 MB); save after the edits 1200.82 ms; process peak working set 1445 MB.
- Same run, 50,000 short synthetic paragraphs: bold 54.51 (of it whole rescan 22.23), undo bold 13.44 (rescan 13.18), centre 70.56, bullets 101.45, Heading 1 142.97 (rescan 84.56), undo Heading 1 29.51 (rescan 29.24). So undo there is almost only the rescan.
- Not in any run found: style, alignment, clear or redo on the real file; anything end to end with the page. The "6-9 s" stands only in docs/NOTEBOOK-CLOUD-HANDOFF.md:128, no run id. The service part above is well under it; where the rest goes is **not measured** (candidates in 1.3). Commit 1 measures it.
- Monaco Replace All / undo / redo, same book, notebook-live 51046316739: shown 371/442/365, 313/228/231, 340/236/241. These are Replace All, not the bar for formatting (section 4), only its order of size.

## 1. Our path today

### 1.1 Page: key press to request

| Step | Where | Cost |
|---|---|---|
| Ctrl+A | `vue-frontend/src/features/fast-doc-view/useFastDocViewEditor.ts` selectAll (211) | O(1), a virtual selection |
| Toolbar state / toggle | `useFastDocViewFormatting.ts` toggle, `fastDocViewSelectionLooks.ts` drawnLooksOf | O(drawn). Reads computed style of the first DRAWN text, sends `!now[field]`. **Bug by design**: after Ctrl+A the answer depends on the scroll place, not on the selection |
| Size box | same file | at most 64 drawn text nodes sampled |
| Bold / size / clear | applyRunFormat (~2938), clearFormatting (~3018), applyFormatEdit (2895) | one small RPC |
| Style | `useFastDocViewStyles.ts` apply, applyParagraphStyle (3028) | one small RPC |
| Alignment | `useFastDocViewParagraph.ts` align, applyParagraphFormat (3075) | one small RPC; pressed state from the first paragraph only |

### 1.2 Service

App: `FastDocViewOpenDocuments.Editing.cs` ApplyEditActionCore (~640), FormatEditOf (617), ParagraphEditOf (626), then `Docx/DocxWindowedDocument.Editing.cs` ApplyParagraphEdit (484), ApplyNamedEditLocked (2659), MakeParagraphEditLocked (786).

| Step | Where | Cost |
|---|---|---|
| Bold, size, character clear | DocxParagraphFormatRange through `DocxParagraphShapeMemo.Formatting`; `DocxParagraphFormatter.FormatRange` (232), WithFormat (551) | O(B). A shape seen before is spliced, but every paragraph is still cut up as a string |
| Clear all | same + ResetParagraph (638) | O(B) |
| Style | ResolveParagraphStyleLocked (1227), PutStyleLocked (1165), `DocxParagraphFormatter.SetStyle` (449) | O(B): reads ALL tags of every paragraph to change its first property; no memo. Keeps all direct formatting; must now remove part of it (LibreOffice rules, 5) |
| Alignment, spacing | `DocxWindowedDocument.Paragraphs.cs` SetParagraphFormatLocked | O(B), memo by the paragraph's head |
| All of them | **ReplaceParagraphsLocked (1364)** | one thread, block by block: two O(log n) offset lookups, `live.Read` (1381) of one block, UTF-8 to string, edit, compare, back to UTF-8, `builder.Add` even for an unchanged block. No read-ahead, no workers |
| New bytes | `DocxPieceRunBuilder`, `DocxPieceTree` | **the whole range's new XML stays in added buffers** (97.1 MB above) for as long as the step can be undone |
| Index | SpliceRunLocked (2039): IsWorthLocal (2270) is false for a select-all, so **ReindexLiveLocked (2554)** scans the whole body, then TreeBlocksMatchIndexLocked (2096) checks every block | O(B) + O(n log n) |
| Undo entry | `DocxLiveBody.Splice` (64) | one splice; piece references, but they keep the bytes above alive |
| Undo / redo | UndoOrRedoBlocksLocked (2478-2517) | tree O(pieces), then **ReindexLiveLocked again**: Texts is null, so the fast branch is not taken |
| What is told | DocxEditOutcome | **no ChangedBlocks** for a format, a style, or their undo |
| Journal | `DocxEditJournal` | O(1): the command (format 6, style 7, paragraph format 19); a crash replay runs the command again at full cost |
| Save | SaveEdits (2870), SaveLiveLocked (3037), BodyStreamForSaveLocked, DocxPackageSave.Save | O(body), streamed, under `_readLock`; a big document's history is dropped (`_savedHistory` null over a file) |

Mixed selection: the service gets a plain on/off value, so the cost is the same; only the page's choice of value is wrong (1.1).

### 1.3 Back in the page

- `features/notebooks/useNotebookDocument.ts` applyEdit: a format gives `{kind:'blocks', changedBlocks: undefined}`; **undo / redo of a format gives kind 'all', a whole reload**.
- Flow view: `useFastDocViewDocument.ts` followContentChange (301).
- Pages view: `useFastDocViewPagedEditing.ts` 254-289, `paged-view/src/pagedView.ts` blocksChanged (549). With ranges it goes to blocksChangedInPlace (725): shown pages now, the rest in idleLayoutStep (830), stopped by input. Without ranges it lays out from the whole range.
- Cost here: by reading only; **not measured**.

### 1.4 Main causes
1. Every paragraph is rebuilt as strings on one thread. Bold minus its undo is about 1.3 s of 1.9 s in run 51035119352 (a subtraction of two numbers, not a profile).
2. The whole body is scanned again on the edit and on every undo and redo (undo about 0.6 s).
3. The whole range's new XML is held in memory, against "windowed at every layer".
4. Undo / redo reload the page; an edit does not say which blocks changed.
5. The toggle is decided from the drawn rows.

### 1.5 What made Replace All fast, and what is reusable
`Docx/DocxWindowedDocument.FindReplace.cs` on wip/replace-speed-2:

| Piece | Use here |
|---|---|
| `_releasableFile.BeginHold` + ThrowIfSourceChanged; `DocxInflatedView.BeginReadAhead`; batches in slots with workers (FindPlain 147, ReadRawBatch 335) | the **save** stream and the eager fallback |
| `DocxTextOnlyChanges`, `DocxRandomAccessIndex.WithTextsChanged` (439), `DocxBlockRecordTree.ChangeTexts` (939) | eager fallback only. OnlyTextsDiffer refuses a change of tags, so formats need their own "bytes only" producer; ChangeTexts itself takes byte deltas with zero text deltas |
| `Splice.ChangedBlocks`, `_undoRedoChangedBlocks`, the page's blocksChangedInPlace | **directly**: one pair [first, last] |
| `AddExisting` (pieces by reference) | no: every paragraph of the range changes |

## 2. VS Code (opened; full path)

1. `common/model/textModel.ts` deltaDecorations (1717), _deltaDecorationsImpl (1976): work per decoration, not per line. One range over the file is two getOffsetAt and one insert, O(log n).
2. `common/model/intervalTree.ts` intervalSearch (775): only nodes that meet the window. acceptReplace (306), searchForEditing (492), noOverlapReplace (564), nodeAcceptEdit (416): a text edit re-inserts only the ranges it touches and shifts the others by subtree deltas, O(log n + hits).
3. textModel.ts DidChangeDecorationsEmitter (2590): one event per batch. `common/viewModel/viewModelImpl.ts` (~560) turns it into ViewDecorationsChangedEvent.
4. `browser/viewParts/viewLines/viewLines.ts` onDecorationsChanged: only RENDERED lines are marked. `viewLine.ts` renderLine: a line whose render input is equal is not redrawn. `browser/view/viewLayer.ts` _finishRendering writes the changed lines in one batch.
5. `common/viewModel/viewModelDecorations.ts` getDecorationsViewportData, `inlineDecorations.ts`: ranges are read for the viewport and clamped to it.
6. Decorations are not undoable and not saved: `common/model/editStack.ts` holds text changes only.
7. A real edit of every line: `contrib/linesOperations/browser/linesOperations.ts` IndentLinesAction (611), `common/cursor/cursorTypeOperations.ts` indent (18), `common/commands/shiftCommand.ts` getEditOperations (one edit per non-empty line), `common/model/pieceTreeTextBuffer/pieceTreeTextBuffer.ts` applyEdits and _toSingleEditOperation (1000 or more edits are joined into one that holds the range's text). So VS Code itself is O(range) for a persisted change; only ranges are not.

## 3. LibreOffice and Word

### 3.1 LibreOffice (opened)
- One command, one undo object: `sw/source/core/doc/DocumentContentOperationsManager.cxx` InsertItemSet (3780), lcl_InsAttr (1426). The first and last partly selected nodes are handled apart; full nodes in between get the set in one loop.
- A full paragraph gets the attribute on the NODE, not as a text hint (`txtnode/thints.cxx` SwTextNode::SetAttr); equal sets are shared (`doc/swstylemanager.cxx`). O(nodes), each step tiny.
- Undo keeps range + set + old values (`undo/unattr.cxx` SwUndoAttr 786, `undo/rolbck.cxx` SwRegHistory). **Redo runs the command again** (RedoImpl 981), as our journal does.
- Styles: `doc/docfmt.cxx` SetTextFormatColl (1095), lcl_SetTextFormatColl (992); undo `undo/unfmco.cxx`.
- Paragraph mark: on wholly selected paragraphs of a DOCX, lcl_InsAttr also handles the paragraph mark / list number look (RES_PARATR_LIST_AUTOFMT; compat flag APPLY_PARAGRAPH_MARK_FORMAT_TO_NUMBERING; tdf#127606). Ours never touches the mark's w:rPr.
- Toggle: `svx/sdi/svx.sdi` 832 (Toggle), `sfx2/source/control/bindings.cxx` Execute_Impl (~960-1045): on becomes off; off becomes on; **mixed becomes on**. State merged over the nodes by `sw/source/core/edit/edattr.cxx` GetPaMAttr, called from `uibase/shells/basesh.cxx` GetTextFontCtrlState (2579); from getMaxLookup() = 10,000 nodes on it gives up with a cleared set, so the toggle turns on, every time, also when all is bold.
- Layout: `text/txtfrm.cxx` InvalidateRange_ marks one frame's range; `layout/layact.cxx` InternalAction (489), IsShortCut (1059) lay out up to the visible area; SwLayIdle (2407) does the rest when idle and yields to input (CheckIdleEnd 90).

### 3.2 Word and the standard (published text read)
- b applies to non-complex-script characters, bCs to complex-script ones; sz / szCs the same. Which a run is: [MS-OI29500] 2.1.68, 2.1.69, 2.1.98, 2.1.99: "Word determines this state based on the state of the cs and rtl properties". So the pair must be written together for Hebrew + Latin; WithFormat (551) already does (b+bCs, i+iCs, sz+szCs, off as val 0).
- b and bCs are toggle properties (17.7.3). Between style levels they XOR; [MS-OI29500] 2.1.230(a): with document defaults true, "true if and only if its effective value is false for an even number of levels in the style hierarchy". Set directly on the run, the value is absolute. So "off" must be written as an explicit 0, never by removing b (a bold style would show again). Ours is right.
- Mixed selection: `Selection.BoldRun`: "If the run contains a mix of bold and non-bold text, this method adds the bold character format to the entire run." `Font.Bold` returns wdUndefined for a mixture, and its example sets True on it. Both say **mixed becomes bold**, as LibreOffice. No published text was found about the Ctrl+B key itself or about what wdToggle does on a mixture: confirm with a real-Word probe (commit 2).

## 4. The Monaco equivalent to time against

Monaco has no bold. Two measurements, same docx text, same runner, same run:
- **The bar: select all, `editor.action.indentLines`, then undo and redo.** It is the only built-in command that, like a format, changes every paragraph, persists, is one undo step, and is started by one key on a select-all. Monaco puts a tab in every non-empty line; we put a property in every paragraph.
- **Shown beside it, not the bar: one `deltaDecorations` over the whole model with a bold `inlineClassName`.** It is what "as a range" costs, but it has neither undo nor saved text. It is the floor to aim for.
- Not used: Replace All (searches; changes some lines), toggling a line comment (asks language rules).

## 5. Side by side

| Step | VS Code / LibreOffice | Ours now | Difference: reason or fix |
|---|---|---|---|
| Is it on? | LO: merged over the selection, mixed = on, lookup cap 10,000 | first drawn row | fix: the service answers for the selection |
| Apply | VS Code: one tree insert. LO: one shared set per node | new XML for every paragraph | fix: one pending range |
| Partly selected ends | LO: first and last node apart | same loop | fix: the two end blocks edited at once, the middle a range |
| Order of ranges | VS Code: a set, classes merge | - | ours is ordered (bold on, then bold off): differs because formats override |
| Read for drawing | VS Code: ranges meeting the viewport | new bytes from the buffers | fix: format the window's blocks as they are read |
| Edit inside a range | VS Code: acceptReplace, only the ranges hit | - | same: only the touched blocks leave the range |
| Undo | VS Code text undo O(edits); LO history of old values | tree swap + whole rescan | fix: the earlier range state back, no scan |
| Redo | LO: command again | tree swap + whole rescan | fix: the later range state back |
| Event | VS Code: undo sends the edit's own events | undo = 'all' | fix: ChangedBlocks [first, last] both ways |
| Draw | VS Code: rendered lines only. LO: visible first, rest idle | Pages view can, if told ranges | fix: tell it |
| Save | VS Code: text only, decorations lost | streamed | ours must write OOXML: formatted while streaming |
| Paragraph mark | LO formats it on wholly selected paragraphs | not | fix: the same (decision 3) |

## 6. Design

**A whole-paragraph format over a large range is kept as a pending range, applied to blocks as they are read, and written as ordinary OOXML when the file is saved.**

### 6.1 The structure (new `Docx/DocxPendingFormats.cs`)
- An ordered sequence of runs of blocks, `(BlockCount, Ops)`, in an immutable (persistent) balanced tree with block-count sums. `Ops` = the ordered list of commands covering those blocks; equal lists are one shared object. No format pending = one run with no ops.
- Why not VS Code's interval tree as it is: ops must stay ordered, and undo needs the previous state back exactly. An immutable tree makes the undo entry two root references (before, after), O(1). It keeps what matters from intervalTree.ts: lookup by window, positions shifted by sums, an edit touching only what it hits.
- An op holds a resolved command only (run format, clear, style id, paragraph format), no text and no per-paragraph data. Memory: O(runs), independent of n until edits split it.
- A bigger op list is folded where the result is provably the same: a later op that sets the same properties replaces the earlier one. Grow / shrink depend on the current size: never folded. Lists are capped (proposal 32 ops); over it, the format goes the eager way (6.5).

### 6.2 Applying
1. Gate: the range is larger than a threshold (from measurement; today's IsWorthLocal boundary is a start). Smaller ranges keep today's path and its bytes.
2. First and last block, if only partly selected: edited now (FormatRange with offsets), in the same splice / undo step.
3. The middle: one op appended to every run it covers. O(runs + log).
4. Raw bytes, piece tree and block index are untouched: no rescan, no tree check, no new XML.
5. One undo step (`Splice` gains `FormatsBefore` / `FormatsAfter`), one journal record: the command, as today. ChangedBlocks = [first, last].
6. `TreeVersion`-like stamps and `UseLiveIndexLocked`'s cache clearing must also follow a change of the pending root (rendered HTML must not be served stale).

### 6.3 Behaviour

| Case | What happens |
|---|---|
| **Reading a window** | `DocxBlockXmlReader.ReadBlockBytes` (113) already swaps in edited blocks at line 126 (WithEdits, 130). The pending ops of the window's blocks are applied there by the same `FormatRange` / `SetStyle` / shape memo as now, so drawing, looks and single-block edits (`CurrentBlockXmlLocked`, 3073, reads through it) see exactly the XML the save writes. O(window) |
| **Later edit inside the range** (typing, paste, split, table edit) | the edit reads the formatted XML (above), splices its result over the block's RAW start..end, and the touched blocks leave the range (their ops become empty). Same undo step, so undo brings both back. Block counts change in the same run operation. Sites that read raw and must be changed: Editing.cs 1381, `Styles.cs` 174, FindReplace.cs 465 / 503 / 640, plus the index-splice reads 2182 / 2246 / 2286, whose expectations must be raw bytes |
| **Replace All over a range** | searches raw bytes (text is the same); each CHANGED block is formatted, replaced, and leaves the range. O(changed blocks) runs. Its text-only index shortcut (OnlyTextsDiffer) no longer holds for those blocks: they need byte deltas with real text deltas. Speed must be re-measured with a range pending |
| **Find, word count, go to** | raw text; run formats, styles and alignment change no text. Change case does, so it stays eager. Finding by format does not exist today (not checked further) |
| **Copy** | SelectionText: raw. SelectionHtml reads through ReadBlockBytes, so it is formatted; but over a live body it reads the WHOLE range in one batch (~327): change to 64 blocks at a time, as it does without one. The clipboard string itself is whole: unavoidable |
| **Undo / redo** | the other root + the end blocks' small splice, O(log n). No scan. The page gets [first, last] |
| **Toggle state** | a run whose ops set the property answers at once. Otherwise blocks are read from the start in batches of 64, stopping at the first text that is not on (= off or mixed, both turn on). Hebrew text is judged by bCs, Latin by b; both must be on. Cap as LO's 10,000 blocks; from it on: "not on", so the toggle turns on. The scan yields to input. Effective look through `DocxStyleCascade`, not the direct property only |
| **Save, AutoSave** | the body is streamed as now; blocks in a range are formatted on the way in the Replace All batches (read-ahead, workers, in order), window by window. The result is plain w:rPr / w:pPr, no trace of ranges. The cost moves here and must be measured: today's save of this book is 1200.82 ms (run 51035119352) and holds `_readLock`. AutoSave runs after a pause (`useNotebookDocument.ts` scheduleSave, 790; off by default for the user's own files) |
| **After a save** | as today: a big document's history is dropped and the file is reopened; ranges end with it |
| **Save as copy, overwrite of a changed file** | copy: the same stream. Overwrite is for small documents through the flat `live.Body`: those must take the eager path |
| **Crash** | the journal holds the command; replay adds the range again, O(log n) instead of a full rewrite. Record format unchanged, older journals replay. Edits after it replay on the same formatted XML as before the crash |
| **A block that refuses** | as LO: protected text anywhere in the selection refuses the whole command, up front, from a list of protected parts (which our index does not hold yet: to add). An op on a block must never throw. All refusals that depend on the command alone (formatter 114-130) are checked before. Text in links and content controls is formatted, so `NestedRunCount` goes away (decision 4) |
| **Nothing really changes** (bold on bold) | not known without reading all: it is still an undo step. Differs from now |

### 6.4 Facts the index holds
- Run formats, alignment, spacing: none. **These ship first.**
- Style, clear all, list formats change style id, heading level, outline, list labels. Style id: `StyleIdOf(block)` answers from the last style op. Heading level: `DocxStyleCascade.HeadingLevelOf` (470) per distinct style, not per block. The outline panel stores every heading's text today (`DocxBlockRecordTree`), so Heading 1 over 123,007 paragraphs holds the whole text now too: it must become count + window read. List labels: a style with numbering makes the fold depend on the ops; it can be folded lazily, visible first (`FoldListNumbering`).
- Styles whose definition and whose replaced styles all lack numbering and outline level can ship as ranges right after run formats. The others stay eager until the outline is windowed.

### 6.5 Eager fallback (made faster too)
For change case, lists, heading styles until 6.4 is done, small in-memory documents, and op lists over the cap: Replace All's pipeline (read-ahead, workers, ordered append) with SetStyle reading only the paragraph's head, and an index update by byte deltas instead of a rescan. It still holds the range's new XML in memory, as today.

### 6.6 Alternatives not chosen
- Eager only (6.5 for everything): O(B) on every press and about the body's size in memory; undo fast. Would beat today, but not windowed.
- Turning ranges into bytes when idle (LO's idle style): same memory, and background work under the read lock. No gain once save does it.

## Decisions from LibreOffice's source (2026-12-22)

User: all questions are decided by what LibreOffice does. Call paths, lines and commit (519be9d0): `libreoffice-decisions.md` in this folder. These rules overrule anything else in this file; [C#] = a clash listed there, for the user or coordinator to confirm.

1. **Toggle:** mixed = on. The state covers the selection up to 10,000 paragraphs; from there the toggle turns on. Hebrew by bCs, Latin by b. Exception [C7]: a pending range covering the whole selection answers truly.
2. **Paragraph mark:** a paragraph covered from first to last character (empty ones inside a range too) also gets the look in its mark's `w:rPr`, replacing the same properties there. Partly covered: mark untouched. Unlike LibreOffice, also when the paragraph has a link [C8].
3. **Inside links, content controls, field results, footnote anchors:** formatted. Direct formatting wins over the link's style.
4. **Protected text** anywhere in the selection: the whole command is refused before anything changes.
5. **Applying a paragraph style** removes: direct `w:pPr` properties except `numPr`, page break, `sectPr` and `bidi`; `numPr` too when the new style has numbering; and each direct run property that has the same value on ALL runs of the paragraph. It keeps: run properties that differ within the paragraph, links, character styles. With Ctrl: all direct run formatting goes. The mark's direct look goes with the whole-paragraph look (inferred). Today SetStyle removes nothing. Word's rule may differ: probe in commit 2 [C9].
6. **Consequences of 5:** a style op is folded over earlier ops in order, never treated as "sets one property". The style op's result depends on the block's runs, so it is computed when the block is read, as designed.
7. **Heading styles:** the same command plus outline level and numbering. **List styles:** numbering and an indent reset only; character formatting untouched. LibreOffice updates its outline per paragraph and has no lazy way: decision 5 stays with us.
8. **Storage and undo:** LibreOffice shares one attribute set between paragraphs but stores it and the old values per paragraph [C5]. Ours: one range, one shared op, before / after states; redo runs the command again.
9. **File:** plain `w:rPr` on every run and the mark, `w:pPr` on the paragraph; b and bCs together, off as an explicit 0; never an extra style.
10. Commits 8 and 10 grow by rules 2, 3 and 5; the eager path (6.5) must follow the same rules first, or the equality oracle of section 9 fails.

## 7. Decisions only the user can make
The LibreOffice rules below settle 2, 3 and 4; 1 and 5 have no answer there.

1. **Hold formats as ranges until save** (recommended; LibreOffice stores per paragraph with the whole document in memory, which our rule forbids). Consequence: the first save after a select-all format does the paragraph work, so it takes longer than now by an amount to be measured.
2. **Decided: mixed turns bold ON**, and from 10,000 paragraphs on the scan gives up and turns it on. Side effect: by LibreOffice's rule a long, fully bold selection can never be un-bolded by the toggle, however often pressed. To confirm [C7]: where a pending range of ours answers for the whole selection, use that answer, so a second press does turn it off.
3. **Decided: format the paragraph mark too** on wholly selected paragraphs, a single one included; not on partly selected ones. List numbers follow. Word's own behaviour: probe in commit 2.
4. **Decided: text in links, content controls, field results and footnote anchors is formatted too**, no skipping, no count. A change of behaviour.
5. **Heading styles / lists over huge ranges** stay slower until the outline panel is windowed: accept as a second stage, or require it in the first.

## 8. Commits, in order
[R] = file also changed by wip/replace-speed-2, [P] = by pages-layout-rebased. Start after both land. FastDocView first, pin after each.

1. **Measure.** App `e2e-hosted/format-speed-scenario.mjs` (new), `monaco-format-speed.mjs` (new), `run-hosted-rig.mjs` [P], `.github/workflows/notebook-live.yml` [P]. Baseline split into service / RPC / page.
2. **Word probe** (`docx-package-save.yml` [P]): COM on a mixed Hebrew + Latin file: Ctrl+B's command and wdToggle on mixed, Bold and BoldBi, the marks' look, list numbers. Prints what Word wrote.
3. **Tell the blocks.** ChangedBlocks for formats, styles, paragraph formats and their undo / redo: `DocxWindowedDocument.Editing.cs` [R][P], `.Paragraphs.cs`; app `FastDocViewOpenDocuments.Editing.cs` [P], `useNotebookDocument.ts` [P], `useFastDocViewDocument.ts` [P], `useFastDocViewPagedEditing.ts` [P]. Useful alone.
4. **Toggle from the service.** New `DocxWindowedDocument.Looks.cs`; app `FastDocViewOpenDocuments.Editing.cs` [P], `Dispatcher.cs` [P], `notebooksApi.ts` [P], `useFastDocViewFormatting.ts`, `fastDocViewSelectionLooks.ts`.
5. **DocxPendingFormats** + unit tests against a plain list model (random apply / split / insert / delete / undo). New files only.
6. **Read hook**: `DocxBlockXmlReader.cs`, SelectionHtml batches in `DocxWindowedDocument.Editing.cs` [R][P].
7. **Save stream**: new `DocxFormattingBodyStream.cs`; BodyStreamForSaveLocked in Editing.cs [R][P]; shares the batching of `DocxWindowedDocument.FindReplace.cs` [R], `DocxInflatedView.cs` [R].
8. **Run formats as ranges**: Editing.cs [R][P], `DocxLiveBody.cs` [R], `DocxEditJournal.cs` [P] (replay only), FindReplace.cs [R], `DocxWindowedDocument.Styles.cs`. 5-7 are not reachable before this.
9. **Alignment / spacing as ranges**: `DocxWindowedDocument.Paragraphs.cs`.
10. **Plain styles as ranges**: Editing.cs [R][P], `DocxCompactBlockTable.cs`, `DocxStyleCascade.cs` [P].
11. **Outline windowed, then heading and list styles, clear all**: `DocxBlockRecordTree.cs`, `DocxRandomAccessIndex.cs`, the outline panel (its files: not checked).
12. **Eager fallback faster** (6.5): `DocxParagraphFormatter.cs`, Editing.cs [R][P].
Each: NOTES.md [R][P] side-by-side table, SUPPORTED-FEATURES.md [P] where behaviour changes.

Conflict weight: Editing.cs is the heavy one (P changes 146 lines incl. TryIndexSpliceLocked and Undo / Redo with LastUndoRedoKind; R 2 lines). On the app side the undo / redo telling (P reads the step's kind to relayout one section) must be merged with commit 3 by hand. The app's P files were listed from the first branch and pages-layout-rebased-3 (eadfb0f3f, 36 files); its hunks were not read.

## 9. Live test
Pattern of `e2e-hosted/replace-speed-scenario.mjs` (`timed`, long-animation-frame log, CPU profile in round 3) and `monaco-replace-speed.mjs`; new scenario `format-speed` beside `replace-speed` (e2e-hosted/notebook-live-plan.mjs), same sample book, Monaco step in the same job.

- Ours, three rounds each: select all, then bold (Ctrl+B), size, centre, a plain style, clear; undo and redo after each; press Bold again; bold on a mixed selection with the view scrolled to a bold place and to a plain place (must give the same result).
- "Shown" = first frame where every visible `[data-fast-doc-view-text-root]` row has the new COMPUTED look (weight / size / alignment); text does not change, so the present text check cannot be used. At top, middle, end; flow and Pages view.
- Also: longest frame; pages settled after idle; typing latency right after the format and during the idle layout; Replace All with a range pending; save time with and without a range; service memory before / after.
- Monaco: select all + indentLines, undo, redo; one deltaDecorations over everything (for information).
- Pass: shown, undo, redo and longest frame each at or under Monaco's indentLines in the same run, every round.
- Docx checks (`docx-package-save.yml` [P], `DocxEditStressTest.cs`, `DocxFormatEditTest.cs`):
  - **equality oracle**: the saved body with ranges is byte for byte the body the eager path makes, for every command, on the whole corpus, with random later edits, undo and redo mixed in;
  - schema check, read-back, untouched parts byte equal;
  - real Word opens without repair and reports Font.Bold and BoldBi, Size and SizeBi, Alignment and Style over sampled Hebrew, Latin and mixed paragraphs, tables, lists; then Word-saved samples back through us;
  - kill after a format, replay, save, compare with the uninterrupted file;
  - memory: a pending select-all may keep a fixed small amount, not a share of the body.

## 10. Not checked
- Where the 6-9 s goes beyond the service's part; no profile of any formatting run exists.
- Style, alignment, clear and redo speed on the real file; the cost of formatting inside the save.
- Word's Ctrl+B / wdToggle on a mixture, its paragraph-mark rule on select-all, and whether it drops direct formatting when a style is applied.
- LibreOffice's writerfilter for run formatting; Monaco's worker / tokenization cost during indentLines.
- [MS-OI29500] notes other than 2.1.68, .69, .73, .98, .99, .229, .230; the ISO PDF itself (its text was read as quoted on Microsoft's pages).
- The outline panel's code; the hunks of the app branch pages-layout-rebased; app branches wip/replace-speed-*.
- Whether a persistent tree or `DocxRedBlackTree` with recorded inverse operations is cheaper; decide by test in commit 5.

## SOURCE CHECK 2026-12-23: NOT YET - settle before building (checker a8f9091259507c138; rulings by the coordinator)
Holds: partial first / last paragraphs, toggles, the keep list when a style is applied, one event per edit.
a. LO's toggle stops above 10,000 paragraphs (edattr.cxx:54 getMaxLookup). RULING: ours goes on working; DIFFERS (LO's is a time limit, not a rule).
b. Font NAME goes only to the scripts in the selection (basesh.cxx ExecTextCtrl, GetScriptType); bold and size to all. RULING: as LO where the selection's text is read anyway; for a pending range by each paragraph's own scripts when it is written, no scan. What shows is the same; only typing the other script later in such a paragraph differs: name it.
c. LO drops the paragraph mark's own look (a red list number loses its red); keeping it is Word's data: DIFFERS.
d. Styles with automatic update (w:autoRedefine) change the style, not the paragraphs.
e. Grow / shrink: each stretch from its own size, limits, off at the limit (txtattr.cxx:258-315).
f. Decorations that change font or size go another way in VS Code (affectsFont, textModel.ts:1908-2056): the measured "floor" misses that relayout; measure again with it.
g. Protected text: LO refuses direct formatting as a whole, a style skips only the protected selections (edfcol.cxx).
h. Fallback (6.5) keeps the whole range's new XML in memory. RULING: not accepted for large ranges; bring a way without it (the journal holds the operation, so the bytes can be made again; or a file beside the app through AppFileLocator).
Not opened: unattr / rolbck details, our service code, Word.
