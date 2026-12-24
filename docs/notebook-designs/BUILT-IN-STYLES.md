# Built-in styles: the one place (branch wip/docx-fidelity-2, FastDocView) - for home tab, comments, page headers, links, contents
- Use: `BuiltInStyleLocked(name, type)` in DocxWindowedDocument.BuiltInStyles.cs, inside an edit. `name` = Word's w:name ("List Paragraph", "annotation text", "Hyperlink", "heading 4"), type "paragraph" / "character" / "table".
  Returns the id to write. The document's own style is used as it is (found by name, so a Hebrew Word file too); a missing one is made as Word writes it, with its base, linked and next styles.
- The made styles go on the edit's own undo step by themselves (`_addedStyles`), and none stay when the edit changed nothing. Do not add them to `_addedStyles` again.
- Setting a style (`DocxParagraphSetStyle` with StyleDefinition null) on a built-in name makes it this way too: the gallery sends only the name.
- The definitions: FastDocView/Docx/wordBuiltInStyles.xml, taken from Word's own files (scripts/word-styles-probe.ps1). Never write one by hand or from memory.
- A test: FastDocView.Tests/DocxBuiltInStylesTest.cs, mode --built-in-styles.
- `isChosen: true` when the user puts the style on text (no w:semiHidden then); leave it false for one a command brings (note, comment).
- All of Word's paragraph and character styles are there now, Table Grid and Normal Table; List Bullet / List Number bring their list (numbering.xml).
- `MissingBuiltInStyles(names)`: the look of built-in styles the document has not, for a gallery; adds nothing. FastDocView 0e3c6cfa.
- The definitions file is made by scripts/make-word-built-in-styles.py from test-data/word-styles: never edit it by hand.
