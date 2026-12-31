# Edits refused in the notebook editor, and what LibreOffice does (for a piece of its own)

Read on 2026-12-28 in LibreOffice core master; Word was asked A3, A6 and A7 (below). "Field" is one LibreOffice keeps as a mark in the text (sw::mark::Fieldmark); which of Word's
fields it keeps so, and which it turns into a field of its own or a section (a table of contents), was not read (sw/source/writerfilter).

| | Case | LibreOffice | Here |
| --- | --- | --- | --- |
| A1 | a letter inside a field over two paragraphs | pam.cxx `SwPaM::HasReadonlySel`: refused where both ends are in one field it does not know (`ODF_UNHANDLED`); typed in a form's text field | refused, DocxNoteFields.cs:413 |
| A2 | Enter there | the same test (wrtsh1.cxx `SwWrtShell::SplitNode`: `CanInsert`); a mark over several paragraphs is ordinary to it (`CalcBreaks` walks from paragraph to paragraph) | refused, DocxNoteFields.cs:425 |
| A3 | Backspace right after a field | delete.cxx `SwWrtShell::DelLeft`: the field's command and its mark go in one undo step (`DeleteFieldmarkCommand`, `deleteMark`); whether its result stays was not read | one that begins in a paragraph before: refused, DocxNoteFields.cs:682 |
| A4 | a delete that takes one end of a field | `HasReadonlySel`: refused, with a message (eddel.cxx `SwEditShell::Delete`: `InfoReadOnlyDialog`), unless the end of the selection is just at the field's start. Below that, DocumentContentOperationsManager.cxx `CalcBreaks` and `lcl_DoWithBreaks` delete around the characters of the mark, so half a field never stays | refused, DocxRangeContent.cs:260, DocxTableEditor.cs:175, DocxWindowedDocument.Editing.cs:910 |
| A5 | a letter typed over such a selection | as A4 | refused |
| A6 | a delete over the end of a section | not refused: the paragraphs are joined (docedt.cxx `sw_JoinText`; where the first is empty the second's page style stays, else the first's paragraph), and a section whose end is in what goes is taken away (`DeleteRangeImplImpl`, `SectionUp`) | refused, DocxParagraphEditor.cs:948 and :981, DocxWindowedDocument.Editing.cs:908 |
| A7 | a letter typed over it | as A6, then the letter | refused |
| A8 | a letter in a content control | typed; only a check box, a picture and a drop-down list are read-only (end of `HasReadonlySel`), and a delete keeps the control's own end character (`CalcBreaks`) | not gone through again here |

So a field with one end in the selection is refused in LibreOffice too; the real differences are a section's end (A6, A7) and Backspace after a field (A3).

## Word's answers (FastDocView scripts/word-refused-edits-probe.ps1, Word 16.0.17932, run 52346606104, 2026-12-28; TypeText and TypeBackspace, not real key presses)

"one", "two", a section's end, "three", "four"; the first section 400 pt wide, the last 612; each paragraph with a space after of its own (1 to 4). The break at the end of "two", and
alone in a paragraph of its own.

- A6, from inside "two" to inside "three" deleted: made. One section is left, with the page of the LAST one (612). The paragraphs are NOT joined: "t" and "hree" stay two, each with its own
  space after. (LibreOffice joins them.) One undo brings all back.
- A7, a letter typed over the same: made. One section, the last one's page; here the paragraphs ARE joined, "tXhree". What the joined one keeps of the space after differs from both:
  after 1, 2, 4, so the first one's. One undo.
- Delete at the end of "two": the break at its end goes, one section with the last one's page. Where the break is alone in the next paragraph, the two are joined and the section's end stays.
- Backspace at the start of "three": the empty paragraph before it goes, or is joined to the one before; the section's end stays in both.
- A3, Backspace right after a field, in one paragraph or with a result over two: the first selects the whole field, the second deletes it, its result with it. Of a field over two paragraphs
  the paragraph's end stays ("before", then what stood after the field in a paragraph of its own).
