# Comments in the docx: design, second version (2026-12-23, after the checker's points and the coordinator's rulings; the commands wait for the checker)
File = as Word writes and reads it. Commands = LibreOffice's code.
Word = measured in real Word, run 51419015314 (68 edits, 13 damaged files; scripts/word-comments-probe.ps1 on wip/comments; log cmt/w1.log, files cmt/word1).
LO = LibreOffice master, read today. Ours today = harness `--comment-marks` (cmt/ours1.txt). (cmt = scratchpad/cmt)

## 1. What is in the file (Word)
- Body: `commentRangeStart`, text, `commentRangeEnd`, a run (rStyle CommentReference) with `commentReference`. An answer has marks of its own over the same text. New: S E R per comment, after those there.
- comments.xml: id, author, date (LOCAL wall clock, written with "Z", seconds 00), initials; paragraphs CommentText, first run annotationRef.
- commentsExtended: one per comment, keyed by the paraId of its LAST paragraph; paraIdParent, done. commentsIds: that paraId -> durableId. commentsExtensible: durableId -> dateUtc. people.xml: author, provider "None".
- LO writes fewer: DocxAttributeOutput::WritePostItFieldsResolved only resolved ones and answers, WritePostItFieldsIds / ..Extensible only those with a UTC date. We follow Word: all four parts for a new comment. Missing parts are not added to a file for other edits.
- Word REFUSES a file whose marks name a comment that is not there. A comment without its reference is dropped on opening (its answers become comments). So: body marks and part elements change in one step; on doubt the element stays, never the mark.

## 2. Where marks go when the text changes. p = text offset of the reference; edit range a..b
| edit | rule (Word) | ours today |
|---|---|---|
| text typed / pasted at the end of commented text | after the reference: not commented | goes in: comment grows |
| at its start, also paragraph start | before the range start | paragraph start: comment grows |
| at a comment left with no text | before it | goes in or before |
| Enter at the end | marks stay on the old line | reference moves to the new line, its small style on the typed text |
| Enter at the start | marks go with the text | range start stays on the old line |
| delete, a < p < b (paragraph marks count as one place) | comment goes, body marks and parts | stays, empty |
| delete, p = a or p = b | comment stays, range empty | the same |
| range start in a..b, reference after it | start moves to a | the same |
| copy, a < p < b | copied with new ids, same author, dates, answers linked among the copies | lost |
| cut + paste | the same: moved with new ids | lost |
| table row / column / table deleted | comment goes | marks go, element stays in comments.xml |
Several comments ending together: text goes after the LAST, as in LO: SwAnnotationWin::MoveCaret (AnnotationWin.cxx:432) leaves a comment past CountFollowing() of them. (Word: after the first.)
LO differs: its comment is a character of its own (SwPostItField in a SwTextAnnotationField) that the user can stand before or after; text typed at a mark's end does not grow it (SwTextNode::Update); MarkManager::isDeleteMark removes a mark wholly in the range, deleteMarks moves one partly in it; SwTextNode::CopyText copies comments and EstablishParentChildRelationsOfComments re-links answers, within one paragraph. p = a or p = b: in LO the user chooses, as the comment is a character to stand before or after and to select or not. Our text has no character for it, so the caret cannot say which: the comment stays (nothing is lost).
LO's DelRight takes only the comment's character; no code found that takes the range mark with it, except in tracked deletion (tdf#111524). We take both: Word refuses a mark that names a comment that is gone.
A reference deleted while its range start is in an earlier block: the start is looked for block by block backwards in the live body and removed in the same step.

## 3. Commands (each: LO's function; ours the same unless said)
- New (SwWrtShell::InsertPostIt, SwFieldMgr::InsertField): a selection is the range; at a caret NO range, only the reference (Word reads that: probe broken 3, scope empty). A comment already at the caret is opened, no second one made. Selected cells: the whole range. A selected picture: the comment is on it. Author from the app's setting (SwModule::GetRedlineAuthor), local and UTC time.
- Not in headers, footers, notes (textfld.cxx:1773; Word refuses) and text frames.
- Answer (SwAnnotationWin::ExecuteCommand FN_REPLY): parent = the comment ANSWERED, right behind it. Word reads such a file, resolves the thread through it and writes the same parents back (run 51424593983, answers 1-2). LO's quoted text (InitAnswer) is not taken: a .docx answer already hangs on its comment.
- Resolve this comment (ToggleResolved) and resolve the thread (the menu's FN_RESOLVE_NOTE_THREAD, AnnotationWin2.cxx:1160: root = not IsThreadResolved(), the answers follow; so one open comment -> all are resolved, reopened only when all were resolved): two commands.
- Delete (SwAnnotationWin::Delete): only this comment. Its answers stay; the file names no parent that is gone, so each answer to it is written without paraIdParent and is a comment of its own (Word reads it so: the same run, 6).
- Delete thread (DeleteThread): all of them. Difference: one undo step; LO posts one deletion after another ("We have no undo ID at the moment").
- Delete all, delete all by an author (SwPostItMgr::Delete): one undo step, the app asks first.
- Make an answer a comment of its own (SetAsRoot): paraIdParent taken away; its own answers stay with it (MoveSubthreadToRoot).
- With track changes on, deleting a comment is not tracked (ConfigureForCommentDelete: only LO's own format can keep that).
- Next / previous (SwCursorShell::MoveFieldType): every comment, answers too; stops at the first and last.
- An empty comment is deleted when left (the lost-focus code, AnnotationWin2.cxx:1071): the app's part, by the delete command.
- Edit text (UpdateData: one undo step per visit): the note engine (DocxNoteEditor) over the comment's paragraphs, annotationRef in the place of footnoteRef. The last paragraph keeps its paraId through splits and joins, because the other parts name it.
- Later: format all comments at once; hide all, hide those of one author.

## 4. Steps, undo, crash
- One edit = one step of the shared part-steps piece (wip/part-steps): body splices + SetElement on the parts; Add for missing parts. Undo and redo as one.
- Ids: w:id = highest + 1; paraId < 0x80000000 and durableId < 0x7FFFFFFF, random, not in use. Ids in the undo history are not used again.
- A new or pasted comment's ids and dates are in its journal record, so replay gives the same bytes: new record kinds, so FormatVersion must rise (the number is main's).
- Author name and initials come in as parameters (DocxRevisionAuthor.cs); "unknown author" text is the caller's.

## 5. Windowed
- The marks are sparse records in DocxBlockRecordTree, beside the bookmarks: (block, start / end / reference, comment id), read where the index already reads each block. No pass of their own, no table to move: an edit replaces its own block's records, the tree shifts the rest in O(log n). The index holds more, so its FormatVersion rises (number: the coordinator's).
- A row inside a range that starts above it: each piece of the tree holds the ids whose start, and those whose end, has no partner inside it (composed upwards, as the fields' effects; nearly always both empty). Open before block b = unpaired starts of what is before b that are also unpaired ends of what follows: O(log n) plus the ids open there. A start without an end, or an end without a start, in a damaged file is in no answer and costs nothing at the rows it does not touch.
- comments.xml and its companions: a DocxNotesPartIndex each, as footnotes.xml has (the part's place in the zip, restart points, id -> byte range; it is copied over a save when the part's bytes are, `At`), read with the index. One comment is read from the nearest restart point; many in one read, in the part's order. The companions are keyed by paraId / durableId (text), so the index gets text keys for them. Beside the ranges: last paraId, parent, done. The author is read when "delete all by an author" runs.
- An edited, new or deleted comment is held by the part-steps piece by its key, over the file's bytes: the offsets stay those of the file. Needed there: elements fetched through this table and in one read, and a lookup by key in DocxPartElements.With (its owner: aeba5a3e1bb4a3243).
- A save writes other bytes: the offsets and restart points of the new part are noted while it is written; no read.
- New ids: highest id and the set of paraIds and durableIds from that one read, added to as comments are made (with KeyValuesInHistory).
- Next / previous: the records' order in the tree, answers included. LO SwCursorShell::MoveFieldType collects and sorts all fields on each press; that is the difference, for speed.
- Measured in a GitHub run with 10,000 comments on 50,000 paragraphs, before and after: memory, first comment shown, one edit, one Enter above all of them, an edit of the LAST comment, delete all, then the save.

## 6. Not checked
Real Word UI (threads pane) only through automation; comments inside links, fields, content controls; LO import with ranges across cells. LO PostItMgr layout (CalcRects, LayoutByPage) and VS Code's comment widgets not read: both side by side before the app part.

Tracked deletion over a comment (settled, Word run 51424760737, the track changes worker's): marks and reference stay, inside the w:del; reject gives all back; accept removes the comment when all its text goes, in the same step ("remove this comment", ours, called by accept). LO keeps the comment's character in the deletion too and drops its range mark (tdf#111524): the file's rule is Word's, as reject must give the file before. Text inside a comment is never tracked.

No mark without its comment (Word calls such a file corrupted: run 51419015314):
- Checked over random edits, undos, redos and a save (harness --comment-edit); the same check runs over every command as it is built: delete, cut, paste (also from another file), join, table rows, Replace All, undo.
- Last guard, in the save, built with the first command that changes comments.xml (before that no edit changes the part or brings marks in: a paste holds text and formatting only): ids the edits took out of comments.xml, or marks put in, are looked up in the marks' records; a mark whose comment is not in the part to be written makes the save refuse, the edits kept. Work: the ids changed, never all comments. Marks damaged in the opened file itself are kept as they were.

## 7. What each action's work grows with (canon "a small change costs a small change")
| action | work |
|---|---|
| typing in a block without marks | nothing for comments |
| typing, Enter, paste at a comment's edge | the paragraph edited |
| new, answer, edit text, resolve one, delete one | its own marks and elements, O(log n) to find them |
| resolve or delete a thread; delete all | the comments of the thread; all comments |
| next / previous | O(log n) |
| showing | the rows on screen and their comments |
| opening a document | its comment parts once, with the index, as its notes' |
| save | the parts changed, written whole, as any save writes its parts |

## 8. The app part: comments beside the page (draft 2026-12-23; not checked, nothing built)
LO = PostItMgr.cxx CalcRects (784), LayoutPostIts (966), LayoutByPage (1446), Scroll (1317), AutoScroll (1369). VS Code (0126b8a3) = commentsController.ts, commentThreadZoneWidget.ts, viewZones.ts.
| | LO | VS Code | Ours |
|---|---|---|---|
| Where | a column beside each page (left or right: the page's), each note at its anchor's line, a line to the anchor | in the text: a zone of N lines under the range's last line, opened from a mark in the margin | LO's column beside the page; in the view without pages the same column beside the text. No row changes its height, so scrolling is untouched |
| What is made | a window for every comment of every page (GetOrCreateAnnotationWindow) | a widget for every thread, all in the DOM, `display: none` when out of view (viewZones.ts render) | only those whose anchor is on a page that is drawn; made and dropped with the page |
| When | every layout goes over all comments and sorts them (CalcRects) | setComments when the file opens; each zone placed again when lines are remapped (_recomputeWhitespacesProps) | the page drawn or changed: its comments asked for by its blocks |
| Overlap | on one page: if they need more than the page, each is cut to the average height; below the smallest height the column scrolls. Then, until nothing moves: a note over the next one goes up while there is room, else the next one goes down | none: zones are part of the text's height | LO's rule, on the notes of one page |
| Answers | under the one answered, no gap (IsFollow, ANCHORLINE_WIDTH) | one widget holds the thread | LO's |
| Long text in a note | the note scrolls | the widget grows (_refresh, _relayout) | LO's |
| A comment gone to | AutoScroll of the page's column | setScrollTop to the comment (_goToComment) | the row by the editor's own reveal, then the column |
| Moves with edits | field listeners | the glyph is a decoration, it follows the text; the widget is moved from it (show: distance) | the marks are in the text drawn: the note takes its place from its anchor element |
Work: a scroll = the notes of the pages that come in; typing = the notes of that page, and only when their anchor moved; opening or editing one = that one.
Differences from both: windowed notes (LO and VS Code hold all), so a search or "next comment" asks the service, not the page.
VS Code's second style, `floating` (experimental setting; commentThreadFloatingWidget.ts, ..Layout.ts, ..Room.ts, read whole 2026-12-23): an overlay over the text, a line to the outlined text (CommentThreadConnector). In the DOM only while expanded (_attach / _detach). Centred on its text beside the ends of the lines, else at the right edge; it goes to the nearest free place, widgets kept in the order of their text (computeFloatingWidgetPlacement, areOutOfOrder), and only the later ones in its way are placed again (_placeAmongOtherWidgets). Too narrow for 20 columns of text beside it: docked under its text in a view zone (shouldDockFloatingWidgets). Each open widget is placed again on every scroll (_attach, onDidScrollChange).
What we take from it: only the notes in the way are moved, in the order of their text; a note's height is measured before anything is written; a growing answer grows down, then up. What stays LO's: the place (its column, never over the text), the cut to an average height, the column's own scroll. On a scroll ours moves nothing: the column is in the page's own element.
Not decided: a window too narrow for page and column. LO keeps the column and scrolls sideways or zooms (not checked in its source); VS Code docks.
Not read: AnnotationWin's own painting, VS Code's CommentThreadWidget body, CommentThreadConnector, and its comments panel.
