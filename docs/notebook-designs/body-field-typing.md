# Typing in body paragraphs that hold a w:fldChar field (design, nothing built)

Base: wip/land-fidelity-master (FastDocView 1c7fca8a, app 7706c14a0). Today `DocxRunEditor.Segments` refuses every run with w:fldChar / w:instrText, so a
caption typed by Word cannot be edited. Notes already have it (`DocxNoteFields`, NOTES "Fields in an edited note"): the body gets the same rules from the same class, no second set.

LibreOffice source read now (local copies): ndtxt.cxx, delete.cxx, findtxt.cxx, DocumentContentOperationsManager.cxx (CalcBreaks), docbm.cxx, DomainMapper_Impl.cxx (lcl_GetFieldConversion).
Read for the notes work, not again by me: docxattributeoutput.cxx.

| Action | LibreOffice does: file:function | Ours in the body |
|---|---|---|
| What a field is | a text field = one character: DomainMapper_Impl.cxx lcl_GetFieldConversion; a name not there (ADDIN, ...) = field mark over its text; HYPERLINK = attribute | as notes: `ShapeOf`. PAGE, SEQ, REF, DATE, IF = 1 character U+FFFC |
| Type before / after | the text goes in at the index, the field's hint moves with its character: ndtxt.cxx SwTextNode::InsertText, Update | the run beside it, the field whole |
| Enter beside it | the paragraph is split at the index, the character is on one side: ndtxt.cxx SwTextNode::SplitContentNode | the same; the field never cut |
| Backspace / Delete at it | the one character is selected and deleted: delete.cxx SwWrtShell::DelLeft, DelRight | the field goes in one key; bookmark ends in it stay when their other end is outside |
| Backspace right after / Delete right before a field mark | its code and its marks go, its text stays: DelLeft, DelRight -> docbm.cxx IDocumentMarkAccess::DeleteFieldmarkCommand, deleteMark | the same, for ranges other than links. NEW: notes do not have it, so it is added there too |
| Delete a range over one end of a field mark | around the end, which stays: DocumentContentOperationsManager.cxx sw::CalcBreaks | as notes. A one-character field cannot be cut |
| Paste / type over a selection with a field in it | delete, then insert | the same |
| Format over it | the character has the format; written on each run of the field | `Formatted`: code runs too (the body's format does so today) |
| Copy as text | the shown text: ndtxt.cxx SwTextNode::GetExpandText | the shown text (as drawn), never U+FFFC |
| Copy and paste inside the editor | the field stays a field | not in this step: pasted as its text, as today. Said in UNSUPPORTED |
| Find | a field is a separator (0x7f), its text not found: findtxt.cxx lcl_CleanStr | DIFFERENT: Find goes on finding what is shown (as Word, as now). Replace leaves out a match that touches a one-character field, and counts it as not replaced |

How
1. `DocxNoteFields` becomes `DocxEditFields`, used by both. One object per edit: the block's XML goes through `Without` when an edit reads it, `Restored` when it writes it, at the
   few places where edits read and put a block (Editing, Paragraphs, Tables, FindReplace, NextStyle); the paragraph editors stay as they are. A paragraph without "fldChar" / "fldSimple" costs one IndexOf.
   A table: each cell paragraph by itself.
2. Text the page and service compare: `ParagraphText`, `DocxTableText` give U+FFFC for such a field. w:fldSimple goes from 0 to 1 with it.
3. Drawing: the renderer itself puts `<span class="field-object">` around a one-character field of a body block as it draws (not the notes' second pass over the HTML with marks).
4. Page: `notebookDomText.ts` counts `field-object` as U+FFFC already; a key right beside one is made by the service, as in notes. Both views.
5. After the edit the counters work: SEQ taken out or put back = one record, the captions after it told when idle.

Refused still: a block that holds only a field's begin or only its end (a TOC's first and last paragraph; a field over several body paragraphs).
Journal: offsets change (fldSimple 0 -> 1, codes no longer refused), so `DocxEditJournal.FormatVersion` rises: one number needed. Index: no change.

Checks: harness `--field-typing`: each row of the table, w:fldChar / w:fldSimple / nested / in a link / in a cell, random edits against a model (as `RunRandom` for notes), undo, journal replay,
"as before" for paragraphs without fields; vitest for the offsets; one live check (type in a Word caption, Backspace over its number, both views); docx-package-save: Word opens it, its fields whole.
Speed: key-to-paint in the existing typing scenario with captions in it.

To decide: Find's row (I propose: as now).

## Coordinator's answers (to build AFTER the counters are handed back; base = tip of wip/land-fidelity-master then, merge before handing back)
1. Journal: one above the base's (landing 5 -> 6), final number at landing. A version 5 journal is replayed with the OLD count (w:fldSimple = 0), never thrown away; say so and test it.
2. Find: no change here. A match touching a one-character field is not replaced and counted as not replaced. (User's choice pending.)
a. Read DelLeft / DelRight up to :251 / :407; write the exact condition for the field mark command (hidden shown or not, cursor in/out, selection); do that.
b. Copy + paste inside the editor keeping the field = the NEXT piece, not a lasting UNSUPPORTED entry.
c. Checks, a row each, saved and opened in real Word: IF, field in a field, picture or note in a result, locked, dirty, inside w:ins / w:del.
d. Caret at a one-character field: Left/Right one step, Shift+arrows, double click, click on its left/right half (LO GetModelPositionForViewPoint), at a line's end, right to left too.
e. Block with only a begin or end (TOC): refusal seen by the user as today; say what LibreOffice does.
f. Cost: a letter and an Enter in a paragraph with 100 fields beside a plain one.

### a. read (delete.cxx 139-284, 288-423)
Field mark command goes only when: nothing is selected (a selection is plain Delete, through CalcBreaks) AND, DelLeft: the caret is not at the paragraph's start and
getFieldmarkAt(caret - 1) ends exactly at the caret (= just past CH_TXT_ATR_FIELDEND); DelRight: a mark starts exactly at the caret (= just before CH_TXT_ATR_FIELDSTART).
Neither asks whether fields are shown or hidden. A caret inside, before the end character, deletes one letter. LibreOffice has two caret places at each end; our page has one:
which one it is must be decided from what was typed / where the caret came from, or one rule taken and said in NOTES.

## Counters: left to do when a8360's new wip/list-numbers tip comes (NOT typing)
- merge its app + FastDocView tips; drop foldNumbers / numbersToFold / foldNumbersWhenIdle / FoldNumbersMs / my 'numbers' branch; keep renumbersFrom, withoutBlock (move to the refetchOnly branch of
  useFastDocViewPagedEditing.ts: theirs tells ranges as refetchOnly, without pairs), selftest (use CountNumbers), live check.
- test: a held (typed-in) caption gets its number when let go (useFastDocViewEditor.ts:639/661 refetchBlocks -> refetchOnly change -> laid out).
- a8360 answered: yes to both; do NOT merge until it writes the new app sha (FastDocView a7328da0 stays unless harness 51540006719 fails). Drop my withoutBlock (theirs leaves the held block out, both sides told). No test covers the guard: write it. Look at the loop calling refetch once per pair (numbersChanged). adoptSaved tells from the first edit on: check the reopened copy has all fields counted.
