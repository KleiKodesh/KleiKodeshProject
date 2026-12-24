# Headers and footers: editing (design, seventh version, 2026-12-24)

Rule (user, 2026-12-23): DATA as MS Word, everything else as LibreOffice's code. LO sources at 519be9d0. "as LO" = the same; DIFFERS = named, with its reason.

**There now.** Index: story ids per section, six slots (header / footer x default / first / even), a missing reference = the section before's
(DocxBodyBlockScanner.SectionStories); w:titlePg, settings w:evenAndOddHeaders, w:pgNumType. RenderHeaderFooter draws one part. Nothing edits a part.

## What each command does
1. **Header on** (footer the same), for one section or all, one undo step (LO ChangeHeaderOrFooter, wrtsh1.cxx:2306: the style named, or all for an empty name).
   - A new EMPTY default part, its relationship, content type, reference. If w:titlePg is on and the section has no first part, own or inherited, an EMPTY
     first part too; the same for even with the settings flag (CopyMasterHeader, docdesc.cxx:271: !rFormatHead.IsActive() makes a new, empty format). As LO.
   - Default there, only the first one missing (w:titlePg on, no type="first": LO's "without first header", read at PropertyMap.cxx:599-606): only an EMPTY first
     part is made (wrtsh1.cxx:2357 clears the flag, then docdesc.cxx:271). The caret goes to the default header, not the first (SetCursorInHdFt). As LO.
   - Header there already: left as it is; "all sections" adds only where there is none. DIFFERS: LO puts a new empty one over it (SwFormatHeader(true),
     wrtsh1.cxx:2371); no command wipes the user's text unasked.
   - w:pgMar stays. DIFFERS: LO makes a 5 mm space and its export adds header height + space to w:top (HdFtDistanceGlue, writerwordglue.cxx:412). In Word's data
     w:top already is where the body starts and the header grows inside it. Word leaves it at 720 / 1440 when a header is typed (run 51417810381, case typed-in-the-view). LO's own page number wizard has
     the same choice ("fit into existing margins", textfld.cxx GetFitIntoExistingMargins).
2. **Header off**, one section or all: asks first when it is on (DeleteHeaderDialog / DeleteFooterDialog: yes = off and leave the header, no = nothing; asked once
   per command). Default, first AND even go (docdesc.cxx:255-260, !rHead.IsActive()). As LO. In the file: the section's references go; where the section would
   then inherit from one before, an EMPTY part of each type that would be inherited (default, first, even). DIFFERS: LO writes those only after a nextPage
   break (docxexport.cxx:341-357), so a continuous / evenPage / oddPage section would show the header before; ours writes them for every break type.
3. **Different first page on** (one flag for header and footer, docdesc.cxx ChgFirstShare) and **different odd and even on** (w:evenAndOddHeaders, whole document):
   ONE rule for both, for header and footer in the same step, per section concerned:
   - a part of the type is there (own, or inherited from a section before): used as it is. LO brings back its stashed one (docdesc.cxx:577-583, stash :415-445).
     DIFFERS for an inherited one: LO copies the previous section's first header only at import, when w:titlePg is on (PropertyMap.cxx:1097), so switching on later
     copies the section's own default; in Word's data the inherited part is what the section shows as soon as the flag is on.
   - none, and the section has a default (it was shared): a COPY of the default (docdesc.cxx:290-318). As LO.
   - none, and no default either: nothing is made (LO: !rHead.IsActive(), shares the master's nothing).
   DIFFERS from Word (run 51417810381, case first-on, Word 16.0.17932): Word makes EMPTY first parts there, and at once all six parts (default, even, first; header and
   footer). Behaviour is LO's, so the first page starts as a copy; the file is ordinary Word data either way.
   Off: only the flag goes, part and reference stay (LO: stashed). As LO.
4. **What a copy takes** (docdesc.cxx:300-314): text, drawings (CopyFlyInFlyImpl) with a copy of the part's relationships, bookmarks. A bookmark gets a new id and
   the first free numbered name: LO "X Copy n" (CopyBookmarks, DocumentContentOperationsManager.cxx:240; getUniqueMarkName, docbm.cxx:1827, counts up; renameMark
   back to X fails, :879); ours X_Copy_n, cut before the number to 40 characters, no spaces (Word takes 40 characters and refuses a space: case bookmark-names). Cross-reference
   marks are made too (makeMark's null, docbm.cxx:568, needs one of the type at that very place). Word's _Ref / _Toc are taken as ordinary bookmarks (NOT CHECKED); a REF field in the
   copy keeps its code and points to the original. Comments: none, Word refuses comments and notes in a header (case comment-in-header).
   Tracked changes: w:ins / w:del are copied as they stand (Word's data; LO's nodes.cxx CopyNodes copies the nodes and does nothing about redlines). Word's own copy of the text drops the bookmark (case bookmark-in-copied-header); LO's does not. w:sdt ids left out (Word: unique ids, NOT CHECKED).
5. **Not as the section before** (link to previous): Word's data only. Off: own reference to a copy of the inherited part; on: the reference goes. DIFFERS: LO has no
   linking and copies at import (PropertyMap.cxx:1121). So an edit of a part shows in every section that takes it: one part in Word's file; splitting it would
   change the file.
5b. **A command on one section changes only what that section shows** (coordinator's decision; LO: ChangeHeaderOrFooter changes the page style named, the later ones
   hold copies). In Word's data a later section without a reference of the type would follow, so in the same undo step the first later section that shows the
   type (first: its w:titlePg on; even: the setting on) and has no own reference for it gets one: to the part it showed until now (the same relationship id,
   no copy), or to an empty part when it showed none. Those after it inherit from it. For on, off, first, even, link on / off alike.
   Which sections share one LO page style (import, new document). A section takes the style of the one before only through InheritOrFinalizePageStyles
   (PropertyMap.cxx:1330), called in two branches of CloseSectionGroup, and only when it has no style of its own by then:
   - type continuous (:1757), not in comments. A continuous one whose orientation differs from the section before was already turned into nextPage (:1680-1697);
   - type nextColumn that stays one (:1885): more than one column, the same number as the section before, compatibility mode 14 or less, not the first section
     (:1666-1678); otherwise it is nextPage.
   All other types (nextPage, evenPage, oddPage, none given) always get their own (:1915), and so does the document's first section (no section before).
   What gives a continuous / nextColumn section its own style by then: only a header or footer reference of its own, of any type (PushPageHeaderFooter,
   DomainMapper_Impl.cxx:4355 GetPageStyle). NOT w:titlePg (setHeaderFooterProperties, :534, returns at once without a style; the flag is then lost in LO), NOT a page
   break inside the section (:1770-1865 runs only when a reference is its own), NOT another paper size or margins (only the orientation, as above).
   Ours as LO: the sections right after that share the style by this rule go with the section; the reference above goes to the first later section that does not.
   Their own w:titlePg, which Word keeps, stays in the file and counts for what they show (data: Word).
5c. **Every section is judged by the state BEFORE the command**, never by parts the same command makes (rules 1, 3, 5b). For different odd and even on, which is one flag
   for the whole document:
   - an even part of its own or inherited in the state before: used as it is;
   - none, and a default of its own: a COPY of its own default (LO: each page style copies its own master, docdesc.cxx:290-318);
   - none, and its default is inherited too: no reference, it follows the section it inherits from;
   - none, and no default at all: nothing; if a section before gets an even part now, it gets a reference to an empty one, so it still shows none.
   "What it showed until now" (5b) for even while the setting is off is the section's default, not "none"; the same for first while its w:titlePg is off.
   So section 1 with default A and section 2 with its own default B, no even parts: after the command the even pages show A in section 1 and B in section 2 (a test).
6. **Undo, redo**: one step each; both leave header editing (SwUndoPageDesc.cxx:239-255, ExitHeaderFooterEdit). As LO. DIFFERS: redo stays; LO clears it after
   undoing header on / off or the page number wizard and calls that a FIXME (docdesc.cxx:530, tdf#141613).
7. **Enter / leave** (page step): a click in the area enters, Esc and a click in the body leave (edtwin.cxx KeyInput, MouseButtonDown). Area without a header: the
   separator shows or hides; no change when the caret already is in the same kind of area, with the header / footer menu off, or whitespace hidden; footer
   whose separator was not showing: the caret stays (edtwin.cxx:3094-3125, tdf#84929).
8. **Page break in a header**: allowed (lcl_IsAllowed, CanInsert wrtsh1.cxx:2226, state textsh1.cxx:3924); the paragraph is split, no page starts
   (SwFlowFrame::IsPageBreak needs IsInDocBody, flowfrm.cxx:1304). Column break the same (wrtsh1.cxx:1154; IsColBreak needs a column, flowfrm.cxx:1366). As LO.
   DIFFERS: the break is kept in the file; LO's export drops it in a header (docxattributeoutput.cxx:1843). Word: its insert command refuses it; one in the file is kept and starts no page, w:br type page and w:pageBreakBefore alike (cases page-break-in-header, page-break-character-in-header).
9. **Page number** (textfld.cxx FN_PGNUMBER_WIZARD): header / footer made if off; a second run deletes the earlier number (its bookmark PageNumWizard_...); a line of its
   own first if there is text; mirrored on even pages only with enough pages. Fields by DocxFieldWriter (wip/fields). Details read again before step 4.

## Engine
Shared step (wip/part-steps): one undo step = body splices + settings + parts + elements of parts. Text of a part: the notes' code (NoteStepLocked, DocxNoteFields), so
untouched bytes stay. A new part's name and relationship id are fixed when it is made. A part undone after a save leaves the package.
Journal FormatVersion must rise.

## Steps
1 shared step, Word probe. 2 text of existing parts. 3 on, off, first, odd / even (written, checks green), link. 4 fields. 5 checks: harness, schema, Word and LibreOffice in CI both ways
(Word saves - we edit - Word saves - we open), samples first / odd / even x two sections x page breaks. 6 app commands. 7 on the page.
Layout code (step 7 only): pagedHeaders.ts: PagedHeaderFooters keeps story html and height by id: needs storyChanged(id) and setHasEvenAndOdd; pages whose header height
changed laid out again (hffrm.cxx SwHeadFootFrame::Format); each page takes its header by its own number when drawn (SwPageFrame::PrepareHeader), also pages laid
out when idle and blank pages (to check).

Test for 5b: three sections, commands on the second: on, off, first, even; what each section shows before and after, in ours, in Word and in LibreOffice (CI); one more
with the third continuous.

**Real Word, run 51456381298 (16.0.17932, 23 of 24 cases; the one not made, comment-in-header, is refused by Word: an answer, no rerun).** Edit in a section linked to the one
before: written into the first section's part. Unlinked: an own part, a copy. Linked again: reference and part gone, later sections follow (ours keep what they
showed, 5b). First / odd-even on: empty parts; off: only the flag, parts stay. First on in section 2 of a linked pair: only w:titlePg. A deleted text: the part
stays with one empty paragraph. A section without a header after one with: an own reference to an empty part, for next page, continuous, even and odd breaks.
Order: even, default header; even, default footer; first header; first footer. PAGE: fldChar `PAGE  \* MERGEFORMAT`; NUMPAGES, DATE, TIME: w:fldSimple; a date that
does not update: plain text; the gallery's page number: w:sdt docPartObj with a centred PAGE paragraph.

## The page and the ribbon (steps 6 and 7; design only, no code until the coordinator answers)
LO read at 519be9d0: HeaderFooterWin.cxx whole class, hffrm.cxx SwHeadFootFrame and PrepareHeader / PrepareFooter, crstrvl.cxx GotoHeaderText / SetCursorInHdFt,
edtwin.cxx KeyInput and MouseButtonDown, txtcrsr.cxx end of ExecMove, viewsh.cxx ToggleHeaderFooterEdit, paintfrm.cxx PaintSubsidiaryLines, layact.cxx InternalAction / IsShortCut / SwLayIdle.

| Action | LibreOffice does | Ours | Work is proportional to |
|---|---|---|---|
| Show that a header is edited | paintfrm.cxx SwPageFrame::PaintSubsidiaryLines returns when IsHeaderFooterEdit, SwHeadFootFrame::PaintSubsidiaryLines only then: the corner marks go from the body to the header / footer. The body is NOT greyed (no other use of the flag in paint). Word greys it | as LO: one class on the view, marks by CSS | nothing laid out, nothing fetched |
| The label | HeaderFooterWin.cxx SetOffset: "Header", or First Page / Left Page / Right Page Header, with the page style's name; made only for pages on the screen (EnsureWin / IsOnScreen). IsEmptyHeaderFooter: a plus button (click = header on), else a menu | the same label; for the style's name: "Section n" when there are several (Word's data has sections, no page styles). Menu: format, border and background, delete; page number, page count (ExecuteCommand). Format and border only when those dialogs are there | pages on the screen |
| Enter | click in the area (edtwin.cxx 3080-3141); GotoHeaderText: first content frame of the header of the CURSOR'S page | the same page's header, never another page of the section, so nothing scrolls away | one page |
| Leave | Esc: SttPg from a header, EndPg from a footer, then toggle; click in the body; a cursor move that ends outside (txtcrsr.cxx: IsInHeaderFooter != IsHeaderFooterEdit) | the same three | one page |
| Type, height of the header the same | SwHeadFootFrame::FormatSize: nDiff 0, the loop ends, the body frame is not touched. The text node has one frame per page; each is invalid, those on the screen formatted now, the rest in SwLayIdle | the story's HTML and height once (one part, not one frame per page); the copies on the screen drawn again; no page laid out | the part + pages on the screen |
| Type, the header grows or shrinks | FormatSize Grow / Shrink, the page's body gets the rest; InternalAction starts at the first visible page, IsShortCut stops below the screen, SwLayIdle does the rest and stops for input | pages of the sections that show this story, from the first one on the screen; the rest idle, given up for a key, by the present idle pass. Page starts above the screen are corrected before the first one is drawn only when the user goes there | pages on the screen now; the sections' pages when idle |
| Height below the body's top margin | EatSpacing: the space under the header is eaten first (GrowFrame) | the same: max(top margin, distance + height), so ordinary headers never move the body | the part |
| Commands (on, off, first, odd / even, link) | SwDoc::ChgPageDesc, then PrepareHeader / PrepareFooter per page | the library says which sections changed; story ids set again, heights only of new stories; pages as in the line above | sections changed + pages on the screen |
| A page's number changes (page break put in, removed, undone) | CheckPageDescs, PrepareHeader: each page takes the header of its own number | a drawn page asks for its kind when drawn; drawn pages whose kind changed are drawn again; blank pages too | pages on the screen |

**What the layout files need (when they are open).**
1. `PagedHeaderFooters`: `storyChanged(id, html)` (drops that id's html and heights only, tells whether the height changed) and `setSections` (ids, w:titlePg, even-and-odd).
2. `bodyGeometry` takes the taller of the default and even header for every page. LO DIFFERS: each page has its own header frame (PrepareHeader), so an odd page with a
   low header has more text than an even one with a tall one. It is our present reading that is wrong, already without editing. Right: the kind by the page's number,
   known when the page before it is laid out. Only for sections where the two heights differ, the others stay as now. A layout version step; golden files with even headers move.
3. The keyboard and caret of the notes' editor used for a story drawn on several pages: one page is the edited one, the others are pictures of it, drawn again
   after the key's own paint.
**Key to paint** (VS Code: the key changes the lines shown, all other work after the paint): the edited copy changes in the DOM first; the other copies, the height and
the layout after that frame.

**Ribbon** (Word's places; LO's command beside it): Insert tab, group Header & Footer: Header, Footer (.uno:InsertPageHeader / InsertPageFooter), Page number
(.uno:PageNumberWizard). While in a header, a tab "Header & Footer": Page number, Number of pages, Date, Time (.uno:InsertPageNumberField, InsertPageCountField, InsertDateField,
InsertTimeField); Different first page, Different odd & even pages (LO: page style dialog, "same content on ..."); Link to previous (Word only, data); Go to header / footer
(GotoHeaderText / GotoFooterText); Close (Esc). Off is in the Header / Footer menu and asks first (DeleteHeaderDialog). Pages view only. he + en; shortcuts in shortcutRegistry.ts, scope docEditing.

**Open, for the coordinator:** a) grey body as Word or marks only as LO (this design: LO); b) point 2 is a change of layout for documents that exist: in this step or its own.

**Limit kept.** No code that puts in, removes or changes a section break.
