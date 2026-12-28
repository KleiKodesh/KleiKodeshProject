# Edits refused in the notebook editor, and what LibreOffice does (for a piece of its own)

Read on 2026-12-28 in LibreOffice core master. Word was not asked. "Field" is one LibreOffice keeps as a mark in the text (sw::mark::Fieldmark); which of Word's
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
