using global::FastDocView;
using global::FastDocView.Docx;
using KitveiHakodesh.Core.Common;
using MessagePack;

namespace KitveiHakodesh.Core.FastDocView;

/// <summary>
/// fastDocViewEdit: one edit of an open .docx (FastDocView docs/EDITING-PLAN.md). <see cref="Action"/>:
/// "start" (attach the crash journal; unsaved edits from a crash are replayed), "text" (replace <see cref="Length"/>
/// characters from <see cref="Offset"/> of paragraph <see cref="Block"/> with <see cref="Text"/>), "split" (Enter at
/// <see cref="Offset"/>), "join" (the paragraph and the next become one), "deleteBeside" (Backspace or Delete with nothing selected: right after, or right before, a field that is a range of text the field goes and its text stays, else the character there, whose length the document tells), "replace" (paste / typing over a selection: from
/// <see cref="Offset"/> of <see cref="Block"/> to <see cref="EndOffset"/> of <see cref="EndBlock"/> becomes <see cref="Lines"/>,
/// one paragraph per line, as one undo step; both offsets may be <see cref="DocxParagraphReplaceRange.DocumentEdge"/>), "revert" (the unsaved edits are dropped and the document closed: the user
/// took the file's version after it changed outside; the page opens it again), "deleted" (the same once
/// the user deleted the file: edits of other app versions go too), "undo", "redo", "flush" (the crash journal
/// forced to the disk: the page asks a moment after the last edit, as VS Code writes its backups 1 s after a change),
/// "format" (run formatting over <see cref="Offset"/> of <see cref="Block"/> to <see cref="EndOffset"/> of <see cref="EndBlock"/>:
/// each of <see cref="Bold"/> ... <see cref="FontSizeHalfPoints"/> that is set; one undo step), "style" (paragraph style
/// <see cref="StyleId"/> on paragraphs <see cref="Block"/>..<see cref="EndBlock"/>; null = Normal), "insertNote" (a footnote,
/// or an endnote when <see cref="NoteKind"/> is "endnote", at <see cref="Offset"/> of <see cref="Block"/>), "noteProperties"
/// (Word's "Footnote and Endnote" dialog: the <see cref="NoteKind"/> notes of every section get <see cref="NotePosition"/>,
/// <see cref="NoteFormat"/>, <see cref="NoteStart"/>, <see cref="NoteRestart"/>; one undo step), "noteText" (note reference <see cref="Ordinal"/> of <see cref="Block"/>
/// gets the plain text <see cref="Lines"/>), "note" (that note edited in place by <see cref="NoteEdits"/>, one undo step), "headerFooterText" (a header or footer the same way), "headerFooter", "linkHeaderFooter", "insertTable" (<see cref="Rows"/> x
/// <see cref="Columns"/> empty cells at <see cref="Offset"/> of <see cref="Block"/>), "splitCell" (the cell made <see cref="Rows"/> x <see cref="Columns"/> cells), "table" (<see cref="Command"/> on the innermost
/// table at <see cref="Offset"/>..<see cref="EndOffset"/> of table <see cref="Block"/>; one undo step each). A table block's text is its
/// cells' paragraphs (FastDocView DocxTableText): every place above may be in a cell.
/// </summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewEditArgs
{
    public string DocumentId { get; set; } = "";
    public string Action { get; set; } = "";
    /// <summary>"start" of a file the page had open when the service ended: the <see cref="FastDocViewEditResult.JournalPlace"/> of the last answer it had. The edits after it are not brought back: the page sends them again.</summary>
    public string? JournalPlace { get; set; }
    /// <summary>With <see cref="JournalPlace"/>: the <see cref="FastDocViewBlocks.Version"/> the page's blocks are of. The journal ends at that place: the copy holds those blocks, and the count goes on from there, as after a save.</summary>
    public int? Version { get; set; }
    /// <summary>"insertNote" / "noteProperties": "footnote" (default) or "endnote".</summary>
    public string? NoteKind { get; set; }
    /// <summary>"noteProperties": a footnote's "pageBottom" / "beneathText", an endnote's "sectEnd" / "docEnd" (ST_FtnPos / ST_EdnPos).</summary>
    public string? NotePosition { get; set; }
    /// <summary>"noteProperties": an ST_NumberFormat name ("decimal", "lowerRoman", "hebrew1", ...).</summary>
    public string? NoteFormat { get; set; }
    public int NoteStart { get; set; } = 1;
    /// <summary>"noteProperties": "continuous", "eachSect" or "eachPage".</summary>
    public string? NoteRestart { get; set; }
    public int Block { get; set; }
    public int Offset { get; set; }
    /// <summary>"deleteBeside": what ends at <see cref="Offset"/> goes; else what begins there.</summary>
    public bool Backward { get; set; }
    public int Length { get; set; }
    public string? Text { get; set; }
    /// <summary>"text": the typing goes on (same kind of edit as the last, same paragraph): one undo step takes both back.</summary>
    public bool ContinuesUndoStep { get; set; }
    /// <summary>What it takes out ("text" / "replace") or formats ("format", "paragraph", "style", "createStyle", "updateStyle") was selected, not beside a caret: its undo selects it again, and so does a format's redo.</summary>
    public bool OfSelection { get; set; }
    /// <summary>The blocks [ShownFirst, ShownEnd) the page shows, by the numbering before the edit: those of them it changed come back drawn (<see cref="FastDocViewEditResult.Drawn"/>). None: none do.</summary>
    public int ShownFirst { get; set; }
    public int ShownEnd { get; set; }
    /// <summary>With <see cref="OfSelection"/>: it was moved to its start, where its caret is. Over cells of a table a delete and Enter leave the caret there; an undo selects it again the same way round.</summary>
    public bool PointIsStart { get; set; }
    /// <summary>"replace": of a cut. Over every cell of a table it takes the table.</summary>
    public bool IsCut { get; set; }
    /// <summary>"replace": the range is one cell of a table, selected as a cell and not as its text.</summary>
    public bool IsCell { get; set; }
    /// <summary>"undo" / "redo": how many steps at once (a step picked in the undo list); 0: one.</summary>
    public int Steps { get; set; }
    /// <summary>"replace": where the range ends.</summary>
    public int EndBlock { get; set; }
    public int EndOffset { get; set; }
    /// <summary>How many of what counts no text and stands at <see cref="Offset"/> (a picture, a note's mark, a symbol, a content control) are before the caret, or before the range's start
    /// (<see cref="DocxParagraphEdit.PlacesBefore"/>); null: none stands there. Read of "text", "replace", "split", "deleteBeside", "insertNote", "insertTable" and "insertField".</summary>
    public int? PlacesBefore { get; set; }
    /// <summary>"text" / "replace": the same count at the range's end.</summary>
    public int? EndPlacesBefore { get; set; }
    /// <summary>"replace": the new text, one paragraph per line (at least one; '' for a delete).</summary>
    public string[]? Lines { get; set; }
    /// <summary>"replace" as a rich paste (Keep Source / Merge Formatting): the lines' paragraphs with their runs' formatting and styles (their texts are <see cref="Lines"/>).</summary>
    public FastDocViewPastedParagraph[]? Paragraphs { get; set; }
    /// <summary>"pasteTable": the cells the clipboard begins with, pasted in table <see cref="Block"/> from <see cref="Offset"/> to <see cref="EndOffset"/>.</summary>
    public FastDocViewPastedTable? Table { get; set; }
    /// <summary>"pasteBlocks": a clipboard with a table in it, over the range (<see cref="DocxPasteBlocks"/>).</summary>
    public FastDocViewPastedBlock[]? Blocks { get; set; }
    /// <summary>"format": true / false sets it on / off, null leaves it (the page toggles from what the selection shows).</summary>
    public bool? Bold { get; set; }
    public bool? Italic { get; set; }
    public bool? Underline { get; set; }
    /// <summary>"format": RRGGBB or "auto"; "" removes it.</summary>
    public string? Color { get; set; }
    /// <summary>"format": a Word highlight name (yellow, green, cyan, ... <see cref="DocxRunFormat.HighlightColors"/>); "" or "none" removes it.</summary>
    public string? Highlight { get; set; }
    /// <summary>"format": the size in half-points (24 = 12 pt); 0 removes it.</summary>
    public int? FontSizeHalfPoints { get; set; }
    /// <summary>"headerFooter": "header", "footer", "firstPage" or "oddEven", put on or off (<see cref="IsOn"/>) in the section of <see cref="Block"/> or in all
    /// (<see cref="WholeDocument"/>). "linkHeaderFooter": "header" or "footer", its <see cref="HeaderFooterKind"/> linked to the section before (<see cref="IsOn"/>) or not.</summary>
    public string? HeaderFooter { get; set; }
    /// <summary>"default" (or null), "first" or "even".</summary>
    public string? HeaderFooterKind { get; set; }
    public bool IsOn { get; set; }
    public bool WholeDocument { get; set; }
    /// <summary>"headerFooterText": the part edited by <see cref="NoteEdits"/> (<see cref="FastDocViewHeaderFooterText.PartName"/>).</summary>
    public string? PartName { get; set; }
    /// <summary>"insertField", a step of "headerFooterText" and "note": the field's code and what it shows until it is counted.</summary>
    public string? FieldCode { get; set; }
    public string? FieldResult { get; set; }
    /// <summary>"format", Home > Font (see <see cref="DocxRunFormat"/>): an ST_Underline value ("double", "wave", ...; "none" off).</summary>
    public string? UnderlineStyle { get; set; }
    public bool? Strike { get; set; }
    /// <summary>"format": "superscript", "subscript" or "baseline".</summary>
    public string? VertAlign { get; set; }
    /// <summary>"format": a font face for every script; "" removes it.</summary>
    public string? FontName { get; set; }
    /// <summary>"format": Word's Change Case - "lower", "upper", "sentence", "title", "toggle" (the text itself changes).</summary>
    public string? ChangeCase { get; set; }
    /// <summary>"format": Grow (+) / Shrink (-) Font steps; runs without their own size start from <see cref="GrowBaseHalfPoints"/>.</summary>
    public int? GrowSteps { get; set; }
    public int GrowBaseHalfPoints { get; set; } = 22;
    /// <summary>"format" of what is pasted in a note: as <see cref="FastDocViewPastedRun.SetsApart"/>.</summary>
    public bool SetsApart { get; set; }
    public bool? BidiBold { get; set; }
    public bool? BidiItalic { get; set; }
    public int? BidiFontSizeHalfPoints { get; set; }
    public string? BidiFontName { get; set; }
    /// <summary>
    /// "format": Word's "Clear character formatting" (Ctrl+Space) - every direct run property removed first
    /// (<see cref="DocxRunFormat.Clear"/>). "text": the new text has no direct run formatting (typed after Ctrl+Space at a caret).
    /// </summary>
    public bool ClearFormat { get; set; }
    /// <summary>"format": Word's "Clear All Formatting" - every paragraph the range touches reset to Normal too (<see cref="DocxParagraphFormatRange.ResetParagraphs"/>).</summary>
    public bool ResetParagraphs { get; set; }
    /// <summary>"format" and the edits of whole paragraphs ("style", "createStyle", "updateStyle", "paragraph"): the selection goes on to the document's end (Ctrl+A, Ctrl+Shift+End), its last paragraph mark included (<see cref="DocxParagraphFormatRange.ToDocumentEnd"/>).</summary>
    public bool ToDocumentEnd { get; set; }
    /// <summary>"style": "Normal" or "Heading1".."Heading6" (the notebook's styles, found in the document by their Word names, added when missing), or a document style's Word name (Home > Styles' gallery); null = Normal.</summary>
    public string? StyleId { get; set; }
    /// <summary>
    /// "createStyle": the new style's name (made from the look of the text at Offset). "renameStyle": the new name of the style whose id is
    /// <see cref="StyleId"/> ("deleteStyle" too takes the id). "updateStyle": <see cref="StyleId"/> as in "style".
    /// </summary>
    public string? StyleName { get; set; }
    /// <summary>
    /// "paragraph" (Home > Paragraph, the Paragraph dialog): paragraph properties on paragraphs <see cref="Block"/>..<see cref="EndBlock"/>,
    /// each null field not touched (see FastDocView's <see cref="DocxParagraphFormat"/>); one undo step. "sortParagraphs": Word's Sort
    /// over those paragraphs (<see cref="Descending"/>).
    /// </summary>
    public string? Alignment { get; set; }
    public bool? RightToLeft { get; set; }
    public int? IndentStart { get; set; }
    public int? IndentEnd { get; set; }
    public int? FirstLine { get; set; }
    public int IndentSteps { get; set; }
    /// <summary>"paragraph": <see cref="IndentSteps"/> for the range's list items alone (Tab / Shift+Tab over a selection).</summary>
    public bool ListItemsOnly { get; set; }
    public int? SpaceBefore { get; set; }
    public int? SpaceAfter { get; set; }
    public int? Line { get; set; }
    public string? LineRule { get; set; }
    public string? Shading { get; set; }
    public string? Borders { get; set; }
    public string? List { get; set; }
    /// <summary>"paragraph": this many characters at the first paragraph's start deleted in the same edit (a list marker typed as text, "1. ").</summary>
    public int DeleteTextStart { get; set; }
    /// <summary>"paragraph": a button pressed: what the format gives is taken away where it is there already (<see cref="DocxParagraphFormat.Toggle"/>).</summary>
    public string? Toggle { get; set; }
    public bool Descending { get; set; }
    /// <summary>"replaceMatches" (find / replace): what is found, as in <see cref="FastDocViewFindArgs"/>.</summary>
    public string? Query { get; set; }
    public int? MaxWordDistance { get; set; }
    public bool RequireOrdered { get; set; }
    /// <summary>"replaceMatches": the new text (<see cref="Text"/>); -1 every match in <see cref="Block"/>..<see cref="EndBlock"/>, else only match number <see cref="Occurrence"/> of <see cref="Block"/>.</summary>
    public int Occurrence { get; set; } = -1;
    /// <summary>"replaceEach" (the editor's own find / replace): four numbers a change - block, offset, end block, end offset - ascending, as the text was before any of them.</summary>
    public int[]? Places { get; set; }
    /// <summary>"replaceEach": the new text of each change, or one text for all of them; a '\n' in it starts a new paragraph, a U+2028 is a line break inside one.</summary>
    public string[]? Replacements { get; set; }
    /// <summary>"replacePlain" (the editor's own Replace All of a plain text or an expression): <see cref="Query"/> from <see cref="Offset"/> of <see cref="Block"/> to <see cref="EndOffset"/> of <see cref="EndBlock"/> becomes <see cref="Text"/>; its letter case as typed, whole words only.</summary>
    public bool MatchCase { get; set; }
    public bool WholeWord { get; set; }
    /// <summary>"replacePlain": <see cref="Query"/> is an expression, and <see cref="Text"/> may take its groups ($1) and change their case (\u \U \l \L), as in VS Code.</summary>
    public bool IsRegex { get; set; }
    /// <summary>"replacePlain": the characters of the expression's Unicode properties (<see cref="FastDocViewFindPlainArgs.PropertyNames"/>).</summary>
    public string[]? PropertyNames { get; set; }
    public int[][]? PropertyRanges { get; set; }
    /// <summary>"replacePlain": the new text takes the letter case of what it replaces (VS Code's "preserve case").</summary>
    public bool PreserveCase { get; set; }
    /// <summary>"replaceEach" / "replacePlain": places (the ends of the selection: block and offset for each) to be told where they are after it (<see cref="FastDocViewEditResult.Kept"/>).</summary>
    public int[]? Keep { get; set; }
    /// <summary>"replacePlain": only in the cells selected between these two places of the block (with <see cref="IsCell"/>), as <see cref="FastDocViewFindPlainArgs.Cells"/>.</summary>
    public int[]? Cells { get; set; }
    /// <summary>"replacePlain": the page's id for this Replace All: <see cref="FastDocViewOpenDocuments.CancelOpen"/> with it stops it while it searches, nothing changed (refused, "Stopped").</summary>
    public string? StopId { get; set; }
    /// <summary>"noteText" / "note": which note reference of paragraph <see cref="Block"/> (body order, from 0).</summary>
    public int Ordinal { get; set; }
    /// <summary>"noteText" / "note": the note the editor was opened on (<see cref="FastDocViewNoteText.NoteId"/>), its <see cref="NoteKind"/> with it (each kind counts its own ids); refused when the
    /// reference now points elsewhere. -1: not checked.</summary>
    public int NoteId { get; set; } = -1;
    /// <summary>
    /// "note": the edits made in order inside the note <see cref="Ordinal"/> of paragraph <see cref="Block"/>: "replace" (<see cref="Lines"/>),
    /// "format" or "paragraph", their blocks counting the note's own paragraphs from 0.
    /// </summary>
    public FastDocViewEditArgs[]? NoteEdits { get; set; }
    /// <summary>"insertTable": the new table's size; "splitCell": the cells to make of the one at [Offset, EndOffset).</summary>
    public int Rows { get; set; }
    public int Columns { get; set; }
    /// <summary>"table": "deleteTable", "insertRowBelow", "insertRowsAbove" / "insertRowsBelow", "insertColumnsBefore" / "insertColumnsAfter", "deleteRows" / "deleteColumns", "mergeCells" (<see cref="DocxTableCommand"/>).</summary>
    public string? Command { get; set; }
}

/// <summary>
/// A rich paste's paragraph: its runs, its mark's style ("Heading1".."Heading6", "Normal", or any style's Word name; null keeps the destination's) and its
/// list (<see cref="ListKind"/> "bullet" / "number", null: not a list item; <see cref="ListLevel"/> 0-8).
/// </summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewPastedParagraph
{
    public FastDocViewPastedRun[] Runs { get; set; } = [];
    public string? StyleId { get; set; }
    /// <summary>The look of the style <see cref="StyleId"/> names, for a document that lacks it: on one paragraph of the paste, for all of that style.</summary>
    public FastDocViewPastedStyle? Style { get; set; }
    public string? ListKind { get; set; }
    public int ListLevel { get; set; }
}

/// <summary>A copied table, or copied cells of one (<see cref="DocxPastedTable"/>).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewPastedTable
{
    public FastDocViewPastedRow[] Rows { get; set; } = [];
    /// <summary>Its look (<see cref="DocxPastedTable.Properties"/>): w:tblPr, its columns' widths and its style's definitions; null: a new table's.</summary>
    public string? Properties { get; set; }
    public int[]? Widths { get; set; }
    public string[]? Styles { get; set; }
    /// <summary>The rows' and cells' own properties, each once.</summary>
    public string[]? Looks { get; set; }
    internal string? LookOf(int? look) => look is { } at && at >= 0 && at < Looks?.Length ? Looks[at] : null;
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewPastedRow
{
    /// <summary>The columns left out before its first cell.</summary>
    public int Before { get; set; }
    /// <summary>Its w:trPr: which of the table's <see cref="FastDocViewPastedTable.Looks"/>.</summary>
    public int? Look { get; set; }
    public FastDocViewPastedCell[] Cells { get; set; } = [];
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewPastedCell
{
    public int Span { get; set; } = 1;
    /// <summary>The cell above goes down over it.</summary>
    public bool IsCovered { get; set; }
    /// <summary>Its w:tcPr: which of the table's <see cref="FastDocViewPastedTable.Looks"/>.</summary>
    public int? Look { get; set; }
    public FastDocViewPastedBlock[] Content { get; set; } = [];
}

/// <summary>A paragraph in a pasted cell, or a table there.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewPastedBlock
{
    public FastDocViewPastedParagraph? Paragraph { get; set; }
    public FastDocViewPastedTable? Table { get; set; }
}

/// <summary>A paragraph style a paste brings: its Word name and what of its look differs from Normal's (twips, half-points, RRGGBB; <see cref="Alignment"/> as w:jc).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewPastedStyle
{
    public string Name { get; set; } = "";
    /// <summary>Shown in Home > Styles (w:qFormat).</summary>
    public bool Gallery { get; set; }
    /// <summary>Of the Latin letters; the Bidi ones: of the right-to-left ones.</summary>
    public bool? Bold { get; set; }
    public bool? BidiBold { get; set; }
    public bool? Italic { get; set; }
    public bool? BidiItalic { get; set; }
    public bool? Underline { get; set; }
    public string? Color { get; set; }
    public string? Shading { get; set; }
    public string? FontName { get; set; }
    public string? BidiFontName { get; set; }
    public int? SizeHalfPoints { get; set; }
    public int? BidiSizeHalfPoints { get; set; }
    public string? Alignment { get; set; }
    public int? SpaceBefore { get; set; }
    public int? SpaceAfter { get; set; }
    public int? IndentStart { get; set; }
    public int? IndentEnd { get; set; }
    public int? FirstLine { get; set; }
    public int? Line { get; set; }
    public string? LineRule { get; set; }
    /// <summary>0-8: a heading of level 1-9.</summary>
    public int? OutlineLevel { get; set; }
}

/// <summary>A rich paste's run: its text and formatting (as "format"; <see cref="ClearFormat"/>: the direct formatting it joins dropped first).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewPastedRun
{
    public string Text { get; set; } = "";
    public bool? Bold { get; set; }
    public bool? Italic { get; set; }
    public bool? Underline { get; set; }
    public string? Color { get; set; }
    public string? Highlight { get; set; }
    public int? FontSizeHalfPoints { get; set; }
    public string? FontName { get; set; }
    /// <summary>The Latin letters' and the right-to-left ones' apart (<see cref="DocxRunFormat.SetsApart"/>): the Bidi ones are the second set's.</summary>
    public bool SetsApart { get; set; }
    public bool? BidiBold { get; set; }
    public bool? BidiItalic { get; set; }
    public int? BidiFontSizeHalfPoints { get; set; }
    public string? BidiFontName { get; set; }
    public bool ClearFormat { get; set; }

    internal DocxRunFormat? Format =>
        ClearFormat || SetsApart || Bold is not null || Italic is not null || Underline is not null || Color is not null || Highlight is not null || FontSizeHalfPoints is not null || FontName is not null
            ? new DocxRunFormat(Bold, Italic, Underline, Color, Highlight, FontSizeHalfPoints, ClearFormat)
            {
                FontName = FontName, SetsApart = SetsApart, BidiBold = BidiBold, BidiItalic = BidiItalic, BidiFontSizeHalfPoints = BidiFontSizeHalfPoints, BidiFontName = BidiFontName,
            } : null;
}

/// <summary>A note's plain text (one line per note paragraph) and its id, for the page's note editor.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewNoteText
{
    public int NoteId { get; set; }
    /// <summary>"footnote" or "endnote": each kind counts its own ids.</summary>
    public string NoteKind { get; set; } = "";
    /// <summary>The note as it is drawn, to edit in place.</summary>
    public string Html { get; set; } = "";
    /// <summary>The note's own paragraphs' texts as the "note" edit's offsets count them; null for one that is not edited (it holds a field's code or a tracked deletion).</summary>
    public string?[] Paragraphs { get; set; } = [];
}

/// <summary>fastDocViewHeaderFooterText: the header or footer <see cref="Id"/> (a section's story id) to edit in place.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewHeaderFooterTextArgs
{
    public string DocumentId { get; set; } = "";
    public int Id { get; set; }
}

/// <summary>A header or footer as it is drawn, to edit in place, and its paragraphs' texts as the edit's offsets count them (null: that one is not edited).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewHeaderFooterText
{
    public string PartName { get; set; } = "";
    public string Html { get; set; } = "";
    public string?[] Paragraphs { get; set; } = [];
}

/// <summary>fastDocViewHeaderFooterState: the headers and footers of the section of <see cref="Block"/>.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewHeaderFooterStateArgs
{
    public string DocumentId { get; set; } = "";
    public int Block { get; set; }
}

/// <summary>What the header and footer buttons show. The lists: the default, first and even header, then the footers.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewHeaderFooterState
{
    public int Section { get; set; }
    public int SectionCount { get; set; }
    public bool HasDifferentFirstPage { get; set; }
    public bool HasDifferentOddAndEven { get; set; }
    /// <summary>The story ids shown, the section's own or the one before's; 0: none.</summary>
    public int[] Shown { get; set; } = [];
    public bool[] IsLinked { get; set; } = [];
}

/// <summary>One note kind's properties as the document's last section has them (Word's "Footnote and Endnote" dialog).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewNoteKindProperties
{
    public string Position { get; set; } = "";
    public string Format { get; set; } = "";
    public int Start { get; set; } = 1;
    /// <summary>"continuous", "eachSect" or "eachPage".</summary>
    public string Restart { get; set; } = "continuous";
}

/// <summary>fastDocViewNoteProperties: the footnote and endnote properties the dialog shows.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewNoteProperties
{
    public FastDocViewNoteKindProperties Footnote { get; set; } = new();
    public FastDocViewNoteKindProperties Endnote { get; set; } = new();
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewNotePropertiesArgs
{
    public string DocumentId { get; set; } = "";
}

/// <summary>fastDocViewParagraphLooks: paragraph <see cref="Block"/>'s resolved look (in a table: its cell paragraph at <see cref="Offset"/>).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewParagraphLooksArgs
{
    public string DocumentId { get; set; } = "";
    public int Block { get; set; }
    public int Offset { get; set; }
    /// <summary>A paragraph of a note: the note's reference in <see cref="Block"/>, and <see cref="Offset"/> the paragraph's number in it. -1: the body's.</summary>
    public int NoteOrdinal { get; set; } = -1;
    /// <summary>A paragraph of this header or footer, its number <see cref="Offset"/>; null: not of one.</summary>
    public string? PartName { get; set; }
}

/// <summary>A paragraph's look in twips (alignment logical: left = start; borders by side name; list kind bullet / number or null).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewParagraphLooks
{
    public string Alignment { get; set; } = "left";
    public bool RightToLeft { get; set; }
    public int IndentStart { get; set; }
    public int IndentEnd { get; set; }
    public int FirstLine { get; set; }
    public int SpaceBefore { get; set; }
    public int SpaceAfter { get; set; }
    public int Line { get; set; } = 240;
    public string LineRule { get; set; } = "auto";
    public string? Shading { get; set; }
    public string[] Borders { get; set; } = [];
    public string? ListKind { get; set; }
    public string? ListFormat { get; set; }
    public string? ListText { get; set; }
    public int ListLevel { get; set; }
    /// <summary>The paragraph's style id (w:pStyle; the default paragraph style when it has none): Home > Styles' lit entry.</summary>
    public string? StyleId { get; set; }
}

/// <summary>fastDocViewEditHistory: the undo and redo steps, for the ribbon's Undo and Redo drop-downs.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewEditHistoryArgs
{
    public string DocumentId { get; set; } = "";
}

/// <summary>The next step first in both lists.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewEditHistory
{
    public FastDocViewEditStep[] Undo { get; set; } = [];
    public FastDocViewEditStep[] Redo { get; set; } = [];
}

/// <summary>One step: <see cref="Kind"/> a FastDocView DocxEditStepKind name, <see cref="Text"/> what was typed.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewEditStep
{
    public string Kind { get; set; } = "";
    public string Text { get; set; } = "";
}

/// <summary>fastDocViewQuickStyles: Home > Styles' gallery of the document.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewQuickStylesArgs
{
    public string DocumentId { get; set; } = "";
}

/// <summary>
/// A gallery entry: <see cref="Apply"/> is what the "style" edit takes (the Word name; HeadingN / Title / Subtitle for a notebook style the document
/// does not define yet - the edit adds it); <see cref="Id"/> the style id a paragraph's look names (null until the style exists).
/// Look: size in half-points (0 = the default), color RRGGBB or null, font or null.
/// </summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewQuickStyle
{
    public string? Id { get; set; }
    public string Name { get; set; } = "";
    public string Apply { get; set; } = "";
    public bool IsDefault { get; set; }
    public int SizeHalfPoints { get; set; }
    public bool Bold { get; set; }
    public bool Italic { get; set; }
    public bool Underline { get; set; }
    public bool AllCaps { get; set; }
    public string? Color { get; set; }
    public string? FontName { get; set; }
    /// <summary>The user's own style (w:customStyle): it can be renamed and deleted.</summary>
    public bool IsCustom { get; set; }
}

/// <summary>fastDocViewNoteText: the plain text of the note referenced <see cref="Ordinal"/>-th in paragraph <see cref="Block"/>.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewNoteTextArgs
{
    public string DocumentId { get; set; } = "";
    public int Block { get; set; }
    public int Ordinal { get; set; }
}

/// <summary>fastDocViewFind: one bounded find step of find / replace over the paragraphs (as the edit offsets count their text).
/// <see cref="Query"/> is read as the in-document search reads it: one plain word a substring, several words or operator signs the
/// library search's query language (within <see cref="MaxWordDistance"/> words and in order when asked).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewFindArgs
{
    public string DocumentId { get; set; } = "";
    public string Query { get; set; } = "";
    public int? MaxWordDistance { get; set; }
    public bool RequireOrdered { get; set; }
    public int FromBlock { get; set; }
    public int MaxBlocks { get; set; }
}

/// <summary>fastDocViewFindTexts: the texts of up to <see cref="MaxBlocks"/> blocks from <see cref="FromBlock"/>, for the page's own find.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewFindTextsArgs
{
    public string DocumentId { get; set; } = "";
    public int FromBlock { get; set; }
    public int MaxBlocks { get; set; }
    /// <summary>A text every match holds (case aside): blocks without it are answered null, their texts not sent. Null: every text.</summary>
    public string? Containing { get; set; }
}

/// <summary>The texts of consecutive blocks (FastDocView DocxFindTexts): null for a block without text to edit; its note marks as [start, end, ...], null for none; and what stands at its ends (DocxFindEdges).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewFindTexts
{
    public string?[] Texts { get; set; } = [];
    public int[]?[] Marks { get; set; } = [];
    public int[] Edges { get; set; } = [];
    public int NextBlock { get; set; }
    public bool ReachedEnd { get; set; }
}

/// <summary>fastDocViewFindPlain: one step of the page's own find for a plain text or an expression, searched here (FastDocView DocxTextFind) from <see cref="FromOffset"/> of <see cref="FromBlock"/> to <see cref="EndOffset"/> of <see cref="EndBlock"/>.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewFindPlainArgs
{
    public string DocumentId { get; set; } = "";
    public string Query { get; set; } = "";
    public bool MatchCase { get; set; }
    public bool WholeWord { get; set; }
    public bool IsRegex { get; set; }
    /// <summary>Each \p{...} and \P{...} of the expression, as written there, and in <see cref="PropertyRanges"/> its characters, first and last of each range: the page asks its own engine (DocxExpressionFind).</summary>
    public string[]? PropertyNames { get; set; }
    public int[][]? PropertyRanges { get; set; }
    /// <summary>An expression sees the text before the first place on its line, and past the last (find next); else that part is all there is (find in a selection).</summary>
    public bool SeesLines { get; set; }
    /// <summary>For an expression with a line end in it: where the range searched begins (a step may begin after it, and a match sees what stands before), and that a match ended where this step begins (<see cref="DocxFindStart"/>).</summary>
    public int StartBlock { get; set; }
    public int StartOffset { get; set; }
    public bool IsGoingOn { get; set; }
    /// <summary>What each match would become is told too (<see cref="FastDocViewPlainMatches.Texts"/>), when it depends on the match.</summary>
    public string? ReplaceText { get; set; }
    public bool PreserveCase { get; set; }
    /// <summary>Who asks, step after step (one view's find): a search that is not over when its step ends goes on for the next one (<see cref="DocxWindowedDocument.FindPlain"/>).</summary>
    public string Finder { get; set; } = "";
    /// <summary>The two places of a selection of cells in the one block searched: only the matches in those cells (<see cref="DocxFindCells"/>); <see cref="IsCell"/>: it is one cell, selected as a cell.</summary>
    public int[]? Cells { get; set; }
    public bool IsCell { get; set; }
    public int FromBlock { get; set; }
    public int FromOffset { get; set; }
    public int EndBlock { get; set; }
    public int EndOffset { get; set; }
    public int Limit { get; set; }
}

/// <summary>fastDocViewCellPlaces: a selection of cells by its two places in table <see cref="Block"/>, for a find in them.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewCellPlacesArgs
{
    public string DocumentId { get; set; } = "";
    public int Block { get; set; }
    public int[] Cells { get; set; } = [];
    public bool IsCell { get; set; }
}

/// <summary>Start and end of each stretch of the block's text that is in the cells (<see cref="DocxWindowedDocument.CellPlaces"/>).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewCellPlaces
{
    public int[] Places { get; set; } = [];
}

/// <summary>The matches found: block and start for each, ascending; where the next step goes on (-1: the end reached).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewPlainMatches
{
    public int[] Places { get; set; } = [];
    /// <summary>Where the next step begins, -1: the end is reached; the step's own first block when it was ended before it got past it.</summary>
    public int NextBlock { get; set; }
    /// <summary>Each match's length; null: all as long as the plain text.</summary>
    public int[]? Lengths { get; set; }
    /// <summary>For an expression with a line end in it, where each match ends: block and offset (no <see cref="Lengths"/> then).</summary>
    public int[]? Ends { get; set; }
    /// <summary>A match ended at this offset of <see cref="NextBlock"/>: the next step begins there and is told so (<see cref="FastDocViewFindPlainArgs.IsGoingOn"/>); -1: it begins at the block's start.</summary>
    public int NextOffset { get; set; } = -1;
    /// <summary>What each match becomes; null: not asked, or one text for all.</summary>
    public string[]? Texts { get; set; }
    /// <summary>Nothing was searched: "FindNotRead" (the page searches this expression itself).</summary>
    public string? Refused { get; set; }
}

/// <summary>fastDocViewFindPlaces: the places of a find's matches in the paragraphs the page shows (<see cref="Blocks"/>, at most <see cref="FastDocViewOpenDocuments.MaxBlocksPerFindPlaces"/>).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewFindPlacesArgs
{
    public string DocumentId { get; set; } = "";
    public string Query { get; set; } = "";
    public int? MaxWordDistance { get; set; }
    public bool RequireOrdered { get; set; }
    public int[] Blocks { get; set; } = [];
}

/// <summary>One paragraph's matches: [start, length, ...] as offsets in <see cref="Text"/>, the paragraph's text as the edit offsets count it.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewFoundPlaces
{
    public int Block { get; set; }
    public string Text { get; set; } = "";
    public int[] StartsAndLengths { get; set; } = [];
}

/// <summary>The document after an edit: the page lays it out again from <see cref="BlockCount"/> and puts the caret in <see cref="CaretBlock"/>.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewEditResult
{
    public int BlockCount { get; set; }
    /// <summary>The copy's version with this edit in it (<see cref="FastDocViewBlocks.Version"/>).</summary>
    public int Version { get; set; }
    /// <summary>The block the change is in (undo / redo: where it was undone), -1 when nothing changed.</summary>
    public int CaretBlock { get; set; } = -1;
    /// <summary>"insertTable" / "table" / "splitCell" / "deleteBeside": the caret's place in <see cref="CaretBlock"/>'s text; "join": where the two paragraphs met (the other views' places move with their letters).</summary>
    public int CaretOffset { get; set; }
    /// <summary>"undo" / "redo" / "deleteBeside" / "join": on which side of what counts no text there the caret is (<see cref="FastDocViewEditArgs.PlacesBefore"/>); null: not told.</summary>
    public int? CaretPlacesBefore { get; set; }
    /// <summary>"undo" of an edit <see cref="FastDocViewEditArgs.OfSelection"/>, or "redo" of a format: where the selection put back starts (it ends at the caret); null: a bare caret.</summary>
    public int? SelectionStartBlock { get; set; }
    public int? SelectionStartOffset { get; set; }
    public int? SelectionStartPlacesBefore { get; set; }
    /// <summary>"undo" / "redo": the change of text it made, in a table one for each cell; empty: none, only looks; null: at several places (<see cref="DocxStepText"/>).</summary>
    public FastDocViewStepChange[]? StepText { get; set; }
    /// <summary>The edit was over cells of a table: the caret goes to <see cref="CaretOffset"/> of <see cref="CaretBlock"/>, not to the end of what was put in.</summary>
    public bool IsOfCells { get; set; }
    /// <summary>What an edit over cells, or over several paragraphs of one, did to the text of its table, a change for each cell (<see cref="DocxEditOutcome.TextChanges"/>); null: not told.</summary>
    public FastDocViewCellsTextChange[]? TextChanges { get; set; }
    /// <summary>"pasteTable": copied cells there was no column for.</summary>
    public int CellsLeftOut { get; set; }
    public bool HasEdits { get; set; }
    public bool CanUndo { get; set; }
    public bool CanRedo { get; set; }
    /// <summary>"start": unsaved edits of an earlier session were recovered (draw the whole document again).</summary>
    public bool Recovered { get; set; }
    /// <summary>"start": unsaved edits of an earlier session could not be applied (the file was changed outside since) and were dropped.</summary>
    public bool DroppedEdits { get; set; }
    /// <summary>"start": unsaved edits of an earlier session whose file was changed outside since were saved as this separate file.</summary>
    public string? RescuedPath { get; set; }
    /// <summary>"start": the file the copy reads (<see cref="FastDocViewSummary.FileStamp"/>), its index complete now.</summary>
    public string? FileStamp { get; set; }
    /// <summary>Where the journal of unsaved edits ends (DocxWindowedDocument.JournalPlace), for a "start" after the service ended.</summary>
    public string JournalPlace { get; set; } = "";
    /// <summary>"start": the other versions of the document kept beside it (DocxSetAside.KeptFilesOf: a save cut short, or another program saving just then),
    /// newest first, until the page says the user was told (<see cref="FastDocViewKeptVersions"/>).</summary>
    public string[] KeptVersionPaths { get; set; } = [];
    /// <summary>"format": runs left unformatted (inside links, content controls, ...: not formatted yet); the page tells the user.</summary>
    public int UnformattedRuns { get; set; }
    /// <summary>"format": tables in the range, left unformatted (not formatted yet); the page tells the user.</summary>
    public int SkippedTables { get; set; }
    /// <summary>"replaceMatches": how many matches were replaced (0: nothing changed, no undo step).</summary>
    public int Replaced { get; set; }
    /// <summary>What an edit, an undo or a redo changed: the block ranges, in the order they were made, and which blocks outside them read otherwise
    /// (<see cref="DocxEditOutcome.Told"/>; VS Code tells an edit and its undo by the same events too, textModel.ts _applyUndo -> _doApplyEdits). Empty: nothing.</summary>
    public FastDocViewBlocksChange[] BlocksChanged { get; set; } = [];
    /// <summary>The changed blocks the page shows (<see cref="FastDocViewEditArgs.ShownFirst"/>), as they are drawn now: it does not ask for them again. Null: none told.</summary>
    public FastDocViewBlocks? Drawn { get; set; }
    /// <summary>Which headers and footers the sections show may be others now: the page asks for the sections again. No block is drawn otherwise.</summary>
    public bool HasOtherHeaders { get; set; }
    /// <summary>The headers and footers whose text changed (their ids), drawn again where they are shown; null: any may have.</summary>
    public int[]? HeaderStories { get; set; } = [];
    /// <summary>"undo" / "redo" of which headers are shown, or of a header's text: the body's caret stays, and <see cref="CaretBlock"/> is a block of the section it was made from.</summary>
    public bool KeepsCaret { get; set; }
    /// <summary>"undo" / "redo" of a header's or footer's text: what is selected in it now, [paragraph, offset, end paragraph, end offset, places before the start, before the end (<see cref="FastDocViewEditArgs.PlacesBefore"/>)] over the paragraphs of
    /// <see cref="FastDocViewHeaderFooterText.Paragraphs"/>, the same place twice for a caret (<see cref="DocxUndoneChange.InStory"/>); null: the step names no place there.</summary>
    public int[]? StorySelection { get; set; }
    /// <summary>"replacePlain": the range replaced holds no match any more, so the page does not search it again; false: it may.</summary>
    public bool HasNoMatchLeft { get; set; }
    /// <summary>"replaceEach" / "replacePlain": where the places of <see cref="FastDocViewEditArgs.Keep"/> are now; null: none asked for.</summary>
    public int[]? Kept { get; set; }
    /// <summary>"replaceEach" / "replacePlain": matches left as they were, in content controls whose text is not the user's to change, or over the end of a section; the page tells the user.</summary>
    public int LeftOutMatches { get; set; }
    /// <summary>"paragraph" with indent steps: the range holds a list item (changed, or at its first / last level already).</summary>
    public bool HasListItem { get; set; }
    /// <summary>"deleteBeside": how much of the paragraph's text the key took: a character's length; 0: a field that is a range of text went and its text stayed, or the place is a cell's edge.</summary>
    public int DeletedLength { get; set; }
    /// <summary>"deleteBeside": on which side of what counts no text the taken part ends (<see cref="DocxParagraphEdit.EndPlacesBefore"/>; it starts at <see cref="CaretPlacesBefore"/>); null: nothing was taken, or a field that is a range of text.</summary>
    public int? DeletedEndPlacesBefore { get; set; }
    /// <summary>"deleteBeside": nothing stands on that side of the caret, a paragraph's or a cell's edge: the page joins the paragraphs. False too for what is there and stays (a tracked insertion).</summary>
    public bool IsAtParagraphEdge { get; set; }
    /// <summary>Counts up when the notes may have changed (a reference came, went or moved, a number or a note's text changed): the page lists them again.</summary>
    public int NoteVersion { get; set; }
    /// <summary>"text": the paragraph is no heading and was none, so the page's outline holds and is not read again (a letter only moves its own length).</summary>
    public bool OutlineKept { get; set; }
    /// <summary>"insertNote": the new reference's place among the paragraph's note references (the note editor opens on it); else -1.</summary>
    public int NoteOrdinal { get; set; } = -1;
}

/// <summary>The text from <see cref="Offset"/> of <see cref="Block"/> to <see cref="EndOffset"/> of <see cref="EndBlock"/> became <see cref="Text"/>, or <see cref="Lines"/> paragraphs from it to <see cref="TextLast"/> (<see cref="DocxChangedText"/>).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewStepChange
{
    public int Block { get; set; }
    public int Offset { get; set; }
    public int EndBlock { get; set; }
    public int EndOffset { get; set; }
    public string Text { get; set; } = "";
    public int Lines { get; set; } = 1;
    public string? TextLast { get; set; }
    public int PlacesBefore { get; set; }
    public int EndPlacesBefore { get; set; }
    public int Things { get; set; }

    internal static FastDocViewStepChange[]? Of(DocxStepText step) => !step.IsKnown ? null : Array.ConvertAll(step.Changes ?? [], change => new FastDocViewStepChange
    {
        Block = change.Block, Offset = change.Offset, EndBlock = change.EndBlock, EndOffset = change.EndOffset, Text = change.Put, Lines = change.Lines, TextLast = change.PutLast,
        PlacesBefore = change.PlacesBefore, EndPlacesBefore = change.EndPlacesBefore, Things = change.Things,
    });
}

/// <summary>One change of a table's text (<see cref="DocxCellsTextChange"/>), counted by the text before the edit.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewCellsTextChange
{
    public int Offset { get; set; }
    public int Length { get; set; }
    public string Text { get; set; } = "";
    /// <summary>Rows put in after a cell: a caret at that cell's end stays in it.</summary>
    public bool IsBehind { get; set; }
    /// <summary>How many of what counts no text (a picture, a note's mark) are before its start and its end there, and how many were put in at the end of <see cref="Text"/>.</summary>
    public int PlacesBefore { get; set; }
    public int EndPlacesBefore { get; set; }
    public int Things { get; set; }

    internal static FastDocViewCellsTextChange Of(DocxCellsTextChange change) =>
        new() { Offset = change.Offset, Length = change.Length, Text = change.Text, IsBehind = change.IsBehind, PlacesBefore = change.PlacesBefore, EndPlacesBefore = change.EndPlacesBefore, Things = change.Things };
}

/// <summary>Blocks [First, OldLast] are [First, NewLast] now, and what else reads otherwise, by the numbering after it (<see cref="DocxBlocksChange"/>).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewBlocksChange
{
    public int First { get; set; }
    public int OldLast { get; set; }
    public int NewLast { get; set; }
    /// <summary>The lists that count otherwise after the range, each with where; null: none.</summary>
    public FastDocViewListRenumbered[]? Renumbered { get; set; }
    /// <summary>The notes of the blocks from this one on have another number; null: none.</summary>
    public int? NotesFrom { get; set; }
    /// <summary>The counted fields (SEQ, AUTONUM, LISTNUM) of these blocks, [first, end), may show another number; null: none.</summary>
    public FastDocViewBlockSpan? Counted { get; set; }
    /// <summary>Every block from this one on may read otherwise (a field going on past the range); null: none.</summary>
    public int? RenumbersFrom { get; set; }
    /// <summary>What a field elsewhere may read of the changed blocks is another now.</summary>
    public bool IsReadElsewhere { get; set; }
    /// <summary>The table cells that came and went (<see cref="DocxBlocksChange.Cells"/>); null: not known.</summary>
    public FastDocViewCellsMoved? Cells { get; set; }
    /// <summary>Any block may look otherwise (a style, a section): the document is drawn again.</summary>
    public bool IsWhole { get; set; }
    /// <summary>The blocks really changed, [first, last] pairs; null: the whole range.</summary>
    public int[]? ChangedBlocks { get; set; }

    internal static FastDocViewBlocksChange Of(DocxBlocksChange change) => new()
    {
        First = change.First, OldLast = change.OldLast, NewLast = change.NewLast,
        Renumbered = change.Renumbered is { } lists ? Array.ConvertAll(lists, one => new FastDocViewListRenumbered { List = one.List, Levels = one.Levels, First = one.First, End = one.End }) : null,
        NotesFrom = change.NotesFrom, Counted = change.Counted is { } counted ? new FastDocViewBlockSpan { First = counted.First, End = counted.End } : null,
        RenumbersFrom = change.RenumbersFrom, IsReadElsewhere = change.IsReadElsewhere,
        IsWhole = change.IsWhole, ChangedBlocks = change.ChangedBlocks, Cells = change.Cells is { } cells ? new FastDocViewCellsMoved { Added = cells.Added, Removed = cells.Removed } : null,
    };
}

/// <summary>Table cells that came and went by a change, each counted for itself (<see cref="DocxCellsMoved"/>).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewCellsMoved
{
    public int Added { get; set; }
    public int Removed { get; set; }
}

/// <summary>Blocks [First, End).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewBlockSpan
{
    public int First { get; set; }
    public int End { get; set; }
}

/// <summary>The items of a list (null: of any) in blocks [First, End) whose label shows one of the levels (a bit each) count otherwise (<see cref="DocxListRenumbered"/>).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewListRenumbered
{
    public int? List { get; set; }
    public int Levels { get; set; }
    public int First { get; set; }
    public int End { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewSaveEditsArgs
{
    public string DocumentId { get; set; } = "";
    /// <summary>Keep this version over a file changed outside since it was opened (the user chose so).</summary>
    public bool Overwrite { get; set; }
}

/// <summary>A save: the saved file opened again, or <see cref="ChangedOutside"/> (nothing written; the edits are kept).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewSaveResult
{
    public FastDocViewSummary? Summary { get; set; }
    /// <summary>The file changed outside since it was opened: the page asks whether to overwrite it or take it.</summary>
    public bool ChangedOutside { get; set; }
    /// <summary>Keeping this version was refused: the file's other parts (images, lists, styles) changed too. Nothing written.</summary>
    public bool CannotOverwrite { get; set; }
    /// <summary>The undo history went on to the saved file's copy (false: the reopened file differed; undo starts anew).</summary>
    public bool HistoryKept { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewSaveCopyArgs
{
    public string DocumentId { get; set; } = "";
    /// <summary>Save As: the .docx to write (one already there is replaced); null = a free name beside the file.</summary>
    public string? TargetPath { get; set; }
    /// <summary>Beside the file as a kept version (<see cref="DocxSetAside.KeptFilesOf"/>): the page has nobody to tell now, the next "start" does.</summary>
    public bool AsKept { get; set; }
}

/// <summary>The rescue copy written beside the file: its path; <see cref="TextOnly"/> when only the text could be kept.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewSaveCopyResult
{
    public string Path { get; set; } = "";
    /// <summary>The file changed outside so this body no longer fits its other parts: the copy holds the text, without formatting, pictures or notes.</summary>
    public bool TextOnly { get; set; }
    /// <summary>A big document, its file changed outside: the rest of its text was in the file, so the copy holds the text of the edited paragraphs alone.</summary>
    public bool EditedTextOnly { get; set; }
    /// <summary>The same, and there is no text in what was changed (paragraphs deleted whole, or emptied): no file was written, <see cref="Path"/> is empty.</summary>
    public bool NothingToKeep { get; set; }
    /// <summary>Save As: the new file starts with no undo, because the old text it needs could not be kept (a full disk) or only the text was.</summary>
    public bool UndoDropped { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewSelectionCopy
{
    public string Text { get; set; } = "";
    public string Html { get; set; } = "";
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewSelectionCopyArgs
{
    public string DocumentId { get; set; } = "";
    public int Block { get; set; }
    public int Offset { get; set; }
    public int EndBlock { get; set; }
    public int EndOffset { get; set; }
    /// <summary>How many of what counts no text and stands at <see cref="Offset"/> are before the selection (<see cref="FastDocViewEditArgs.PlacesBefore"/>); null: none.</summary>
    public int? PlacesBefore { get; set; }
    /// <summary>How many of those at <see cref="EndOffset"/> are before its end, and so taken; null: not told, taken at the paragraph's end only.</summary>
    public int? EndPlacesBefore { get; set; }
    /// <summary>The range is one cell of a table, selected as a cell and not as its text.</summary>
    public bool IsCell { get; set; }
    /// <summary>It is for a cut, whose "replace" will have these offsets: refused where that edit would be. Null: a copy.</summary>
    public int? CutOffset { get; set; }
    public int? CutEndOffset { get; set; }
    /// <summary>The note, header or footer it is in, whose own paragraphs <see cref="Block"/> and <see cref="EndBlock"/> then are; null: the document's text.</summary>
    public FastDocViewSelectionStory? Story { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewSelectionStory
{
    /// <summary>The note referenced <see cref="Ordinal"/>-th in block <see cref="Block"/>, <see cref="NoteId"/> and <see cref="NoteKind"/> as in <see cref="FastDocViewEditArgs"/>.</summary>
    public int Block { get; set; }
    public int Ordinal { get; set; }
    public int NoteId { get; set; }
    public string NoteKind { get; set; } = "";
    /// <summary>A header's or footer's part (<see cref="FastDocViewHeaderFooterText.PartName"/>); null: it is a note.</summary>
    public string? PartName { get; set; }
    /// <summary>What the selected paragraphs' fields show (<see cref="DocxStorySelection.ShownFields"/>).</summary>
    public string?[][]? ShownFields { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewParagraphTextArgs
{
    public string DocumentId { get; set; } = "";
    public int Block { get; set; }
    /// <summary>For an edit of the look: a paragraph holding a field or a tracked deletion is told too (those count no text), not refused.</summary>
    public bool KeepsCodes { get; set; }
}

/// <summary>A paragraph's text, and whether text in it is edited: reading it is no edit, so an answer, never an error.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewParagraphText
{
    public string Text { get; set; } = "";
    /// <summary>Why an edit of its text is refused (<see cref="global::FastDocView.Docx.DocxEditRefusal"/>), as the edit itself would be; null: it is edited.</summary>
    public string? RefusedReason { get; set; }
    /// <summary>ChangedOutside: the journal the unsaved edits are kept in (<see cref="DocxEditRefusedException.KeptAt"/>).</summary>
    public string? RefusedKeptAt { get; set; }
    public string? RefusedMessage { get; set; }
}

public sealed partial class FastDocViewOpenDocuments
{
    /// <summary>Crash journals of unsaved edits, beside the app (AppFileLocator), one per edited document.</summary>
    public static string EditJournalDirectory => Path.Combine(AppFileLocator.DataRoot, "FastDocViewEditJournals");

    /// <summary>The run properties a caret format set (null: none).</summary>
    private static DocxRunFormat? CaretFormatOf(FastDocViewEditArgs args) =>
        args.Bold is not null || args.Italic is not null || args.Underline is not null || args.Color is not null
                                     || args.Highlight is not null || args.FontSizeHalfPoints is not null || args.Strike is not null
                                     || args.VertAlign is not null || args.UnderlineStyle is not null || args.FontName is not null
            ? new DocxRunFormat(args.Bold, args.Italic, args.Underline, args.Color, args.Highlight, args.FontSizeHalfPoints)
            {
                UnderlineStyle = args.UnderlineStyle, Strike = args.Strike, VertAlign = args.VertAlign, FontName = args.FontName,
            }
            : null;

    /// <summary>The format pending at the caret as part of a style's look (null: none).</summary>
    private static DocxRunFormat? PendingLookOf(FastDocViewEditArgs args) =>
        (CaretFormatOf(args) ?? (args.ClearFormat ? new DocxRunFormat() : null)) is { } look ? look with { Clear = args.ClearFormat } : null;

    /// <summary>A new style's name; refused when it is an id the page names a notebook style by ("Heading1"): picking it would give that one.</summary>
    private static string NewStyleNameOf(FastDocViewEditArgs args) =>
        string.Equals(Notebooks.NotebookTemplate.StyleName(args.StyleName), args.StyleName, StringComparison.Ordinal) ? args.StyleName!
            : throw new DocxEditRefusedException($"\"{args.StyleName}\" names a style of the notebook.", DocxEditRefusal.StyleName);

    /// <summary>What FastDocView refuses goes to the page as <see cref="FastDocViewEditRefusedException"/> (its reason readable): an answer to what was asked, not a failure.
    /// What FastDocView itself got wrong (<see cref="DocxEditRefusal.Inconsistent"/>) is a failure, and goes as one.</summary>
    private static T Refusable<T>(Func<T> asked)
    {
        try { return asked(); }
        catch (DocxEditRefusedException exception) when (exception.Reason != DocxEditRefusal.Inconsistent) { throw new FastDocViewEditRefusedException(exception); }
    }

    /// <summary>
    /// "start" runs one at a time per file: closing the other editing copies and attaching the journal are one step, so two starts
    /// on two copies of a file (two windows) never both try the journal - the later one takes the file over.
    /// </summary>
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, object> _startGates = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>Blocks one index step scans under the document's lock: a reader's fetches on a shared copy go between steps.</summary>
    private const int StartScanStepBlocks = 2000;

    public FastDocViewEditResult Edit(FastDocViewEditArgs args)
    {
        if (args.Action != "start") return ApplyEditAction(args);
        // A copy shared with a reader tab may still be scanning its index: start finishes it (edits need the whole index)
        // in steps, the document's lock let go between them, instead of refusing.
        string path = "";
        while (!Use(args.DocumentId, document =>
        {
            DocxWindowedDocument docx = Editable(document);
            path = Path.GetFullPath(docx.FilePath);
            if (!docx.IsIndexComplete) docx.ScanAhead(StartScanStepBlocks);
            return docx.IsIndexComplete;
        })) { }
        lock (_startGates.GetOrAdd(path, _ => new object()))
        {
            // a copy a reader tab opened before the file was written over (a Save As onto it): told, so the page opens the file as it is now
            Use(args.DocumentId, document => { Editable(document).ThrowIfChangedOutsideUnedited(); return 0; });
            // A page that reloaded (or a window that went away) left its copy open with the journal attached: the newest
            // copy takes the document over, and the journal brings back what the old one had not saved. Only copies being
            // edited are closed: read-only copies of the file belong to other views (shared tabs) and stay open.
            _documents.CloseOtherEditingCopiesOf(args.DocumentId, other => KeepWhatIsOnlyHere(other, path));
            bool unreadable = false;
            bool isEditing = Use(args.DocumentId, document => Editable(document).IsEditing);
            string? rescued = isEditing ? null : RescueEdits(path, out unreadable);
            if (!isEditing) TakeSavedAsHistory(args.DocumentId, path);
            FastDocViewEditResult started = ApplyEditAction(args);
            started.RescuedPath = rescued;
            started.DroppedEdits |= unreadable;
            started.KeptVersionPaths = FastDocViewKeptVersions.Untold(path);
            return started;
        }
    }

    /// <summary>
    /// Before an editing copy is closed for another one: its unsaved edits are on the journal's disk, or stand beside the file as a kept version, which the start told by it
    /// tells the user of. Neither: the start fails, and the copy stays.
    /// </summary>
    private static void KeepWhatIsOnlyHere(DocxWindowedDocument copy, string path)
    {
        if (!copy.HasEdits) return;
        try { copy.FlushJournalToDisk(); }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            HandledErrorLog.Report("The edits of a copy about to be closed are not in its journal: kept beside the file", exception);
            SaveEditsBeside(copy, Path.GetDirectoryName(path)!, path, asKept: true);
        }
    }

    /// <summary>
    /// The undo history of the file the last Save As wrote, until that file is opened for editing: the document goes on in it, undo too
    /// (LibreOffice objstor.cxx SfxObjectShell::DoSaveCompleted). One only: the page opens the file right after its Save As, so one still
    /// here at the next was not opened. Closed with the service, or by the next Save As.
    /// </summary>
    private SavedAsHistory? _savedAsHistory;

    private sealed record SavedAsHistory(string Path, DocxEditHistory History);

    private void KeepSavedAsHistory(string path, DocxEditHistory? history) =>
        Interlocked.Exchange(ref _savedAsHistory, history is null ? null : new SavedAsHistory(path, history))?.History.Dispose();

    /// <summary>The copy that starts being edited goes on with the history its file was written with (before its journal is attached); a file changed since has none.</summary>
    private void TakeSavedAsHistory(string documentId, string path)
    {
        if (_savedAsHistory is not { } kept || !string.Equals(kept.Path, path, StringComparison.OrdinalIgnoreCase)
            || Interlocked.CompareExchange(ref _savedAsHistory, null, kept) != kept) return;
        DocxEditHistory history = kept.History;
        try { Use(documentId, document => { Editable(document).AdoptEditHistory(history); return 0; }); }
        catch (DocxEditRefusedException exception) { HandledErrorLog.Report("Save As: the file changed since, its undo is not taken over", exception); }
        catch { history.Dispose(); throw; }
    }

    private void DisposeSavedAsHistory() => KeepSavedAsHistory("", null);

    /// <summary>Where a rescued version goes when the document's own folder cannot be written.</summary>
    private static string RescuedEditsDirectory => Path.Combine(AppFileLocator.DataRoot, "FastDocViewRescuedEdits");

    /// <summary>
    /// Unsaved edits of an earlier session whose file was changed outside since (in Word, after a crash): made again from the
    /// original kept with the journal and saved beside the document; the new file's path, null when there was nothing to
    /// rescue. <paramref name="unreadable"/>: the edits cannot be made again (a damaged original), they are dropped. Any other
    /// failure (the copy cannot be written, no memory) stops the start, with everything kept for the next one.
    /// </summary>
    private static string? RescueEdits(string path, out bool unreadable)
    {
        string? written = null;
        unreadable = false;
        try
        {
            DocxWindowedDocument.RescueEdits(EditJournalDirectory, path, docx =>
            {
                try { written = SaveEditsBeside(docx, Path.GetDirectoryName(path)!, path).Path; }
                catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or FastDocViewFileBusyException)
                {
                    HandledErrorLog.Report("Rescued edits: the document's folder cannot be written", exception);
                    Directory.CreateDirectory(RescuedEditsDirectory);
                    written = SaveEditsBeside(docx, RescuedEditsDirectory, path).Path;
                }
            }, new WordIndexPolicy { CacheDirectory = IndexCacheDirectory });
        }
        // the version is saved, only the journal's files could not be deleted: told all the same
        catch (Exception exception) when (written is not null) { HandledErrorLog.Report("Rescued edits: deleting the journal", exception); }
        catch (InvalidDataException exception)
        {
            HandledErrorLog.Report("Rescued edits", exception);
            unreadable = true;
        }
        return written;
    }

    private FastDocViewEditResult ApplyEditAction(FastDocViewEditArgs args)
    {
        try { return Refusable(() => ApplyEditActionCore(args)); }
        // a place past a paragraph (the page's place and the file disagree): told to the page as a typed error with its block
        catch (global::FastDocView.Docx.DocxPlaceOutsideParagraphException exception) { throw new FastDocViewPlaceOutsideParagraphException(exception); }
    }

    /// <summary>The "format" edit of <paramref name="args"/> (the body's blocks, or a note's paragraphs).</summary>
    private static DocxParagraphFormatRange FormatEditOf(FastDocViewEditArgs args) => new(args.Offset, args.EndBlock, args.EndOffset,
        new DocxRunFormat(args.Bold, args.Italic, args.Underline, args.Color, args.Highlight, args.FontSizeHalfPoints, args.ClearFormat)
        {
            UnderlineStyle = args.UnderlineStyle, Strike = args.Strike, VertAlign = args.VertAlign, FontName = args.FontName,
            ChangeCase = args.ChangeCase, GrowSteps = args.GrowSteps, GrowBaseHalfPoints = args.GrowBaseHalfPoints,
            SetsApart = args.SetsApart, BidiBold = args.BidiBold, BidiItalic = args.BidiItalic, BidiFontSizeHalfPoints = args.BidiFontSizeHalfPoints, BidiFontName = args.BidiFontName,
        },
        args.ResetParagraphs, args.ToDocumentEnd) { OfSelection = args.OfSelection, PointIsStart = args.PointIsStart, PlacesBefore = args.PlacesBefore, EndPlacesBefore = args.EndPlacesBefore };

    /// <summary>The end of an edit of whole paragraphs: int.MaxValue takes the last one whole, though the selection only comes to its start (an empty last line and Ctrl+A).</summary>
    private static int WholeEndOf(FastDocViewEditArgs args) => args.ToDocumentEnd ? int.MaxValue : args.EndOffset;

    /// <summary>The "paragraph" edit of <paramref name="args"/> (the body's blocks, or a note's paragraphs).</summary>
    private static DocxParagraphSetFormat ParagraphEditOf(FastDocViewEditArgs args) => new(args.EndBlock, new DocxParagraphFormat
    {
        Alignment = args.Alignment, RightToLeft = args.RightToLeft, IndentStart = args.IndentStart, IndentEnd = args.IndentEnd,
        FirstLine = args.FirstLine, IndentSteps = args.IndentSteps, ListItemsOnly = args.ListItemsOnly, SpaceBefore = args.SpaceBefore, SpaceAfter = args.SpaceAfter,
        Line = args.Line, LineRule = args.LineRule, Shading = args.Shading, Borders = args.Borders, List = args.List,
        DeleteTextStart = args.DeleteTextStart, Toggle = args.Toggle,
    }, args.Offset, WholeEndOf(args)) { OfSelection = args.OfSelection, PointIsStart = args.PointIsStart, PlacesBefore = args.PlacesBefore, EndPlacesBefore = args.EndPlacesBefore };

    /// <summary>The live test's timing log (notebook-live.yml sets it): each edit's stages in the service, on the service's stderr.</summary>
    private static readonly bool LogsEditTimings = Environment.GetEnvironmentVariable("KH_EDIT_TIMINGS") == "1";

    /// <summary>
    /// Runs one edit action under the copy's lock and counts it in the copy's version when it changed the copy: every action does but a
    /// flush, a revert (it drops the journal, then closes the copy: the blocks stay as they are), a start that brought nothing back, an undo or redo with nothing to take, and an edit refused (nothing is made then). One
    /// that failed otherwise may have changed the copy before it did, so it counts: the page asks what the file holds now.
    /// </summary>
    private FastDocViewEditResult UseCounted(FastDocViewEditArgs args, Func<IWordWindowedDocument, FastDocViewEditResult> edit) =>
        Use(args.DocumentId, document =>
        {
            int version = _versions.GetValueOrDefault(args.DocumentId);
            bool isChanged = args.Action is not ("flush" or "revert");
            FastDocViewEditResult edited;
            try
            {
                edited = edit(document);
                isChanged = args.Action switch { "flush" or "revert" => false, "start" => edited.Recovered, "undo" or "redo" => edited.BlocksChanged.Length > 0, _ => true };
                if (args is { Action: "start", Version: { } shown } && edited.JournalPlace == args.JournalPlace) (isChanged, _versions[args.DocumentId]) = (false, version = shown);
                edited.Version = isChanged ? version + 1 : version;
            }
            catch (Exception exception) when (exception is DocxEditRefusedException or global::FastDocView.Docx.DocxPlaceOutsideParagraphException)
            {
                isChanged = false;
                throw;
            }
            finally { if (isChanged) _versions[args.DocumentId] = version + 1; }
            // the edit is made: its drawing failing is not told as the edit's failure (the page asks for the blocks, and is told of theirs)
            try
            {
                if (isChanged && DrawnSpan(args, edited, document.BlockCount) is var (first, count) && count > 0) edited.Drawn = RenderBlocks(document, edited.Version, first, count);
            }
            catch (Exception exception) { HandledErrorLog.Report("Fast doc view: drawing the blocks of an edit that was made", exception); }
            return edited;
        }, args.Action);

    /// <summary>The span of the blocks <paramref name="edited"/> changed that the page shows. None when any block may look otherwise, or the page's numbers
    /// can't be told after it (several changes that moved blocks): the page asks for what it shows then.</summary>
    private static (int First, int Count) DrawnSpan(FastDocViewEditArgs args, FastDocViewEditResult edited, int blockCount)
    {
        FastDocViewBlocksChange[] changes = edited.BlocksChanged;
        if (args.ShownEnd <= args.ShownFirst || changes.Length == 0 || Array.Exists(changes, one => one.IsWhole)) return default;
        if (changes.Length > 1 && Array.Exists(changes, one => one.NewLast != one.OldLast)) return default;
        int shownLast = Math.Min(blockCount, args.ShownEnd + Math.Max(0, changes[0].NewLast - changes[0].OldLast)) - 1, first = int.MaxValue, last = -1;
        foreach (FastDocViewBlocksChange change in changes)
        {
            int[] pairs = change.ChangedBlocks ?? [change.First, change.NewLast];
            for (int i = 0; i + 1 < pairs.Length; i += 2)
            {
                int from = Math.Max(pairs[i], args.ShownFirst), to = Math.Min(pairs[i + 1], shownLast);
                if (to < from) continue;
                first = Math.Min(first, from);
                last = Math.Max(last, to);
            }
        }
        return last < first ? default : (first, Math.Min(last - first + 1, MaxBlocksPerRequest));
    }

    private FastDocViewEditResult ApplyEditActionCore(FastDocViewEditArgs args)
    {
        var total = System.Diagnostics.Stopwatch.StartNew();
        double waited = -1;
        DocxWindowedDocument? flushed = null;
        FastDocViewEditResult edited = UseCounted(args, document =>
        {
            waited = total.Elapsed.TotalMilliseconds;
            DocxWindowedDocument docx = Editable(document);
            // nothing unsaved and the file is another now (Word saved it): the page opens it again (VS Code reloads a model that is not dirty)
            if (args.Action is not ("start" or "flush" or "revert")) docx.ThrowIfChangedOutsideUnedited();
            int caret = -1;
            DocxUndoneChange? undone = null;      // an undo / redo: what its steps changed, together where they touch
            bool recovered = false, dropped = false, outlineKept = false, otherHeaders = false;
            string[] headerParts = [];
            int deletedLength = 0;
            int? deletedEndPlaces = null;      // "deleteBeside": where the taken part ends among them
            int? caretPlaces = null;      // "deleteBeside" and "join": the caret's side of what counts no text there
            bool atParagraphEdge = false;
            DocxEditOutcome outcome = default;
            // the timing log only: whether a one-step undo / redo takes back a Replace All, and the block count before it
            bool replaceStep = LogsEditTimings && (args.Action is "replacePlain" or "replaceEach"
                || args.Action is "undo" or "redo" && args.Steps <= 1 && (args.Action == "undo" ? docx.EditSteps(1).Undo : docx.EditSteps(1).Redo) is [{ Kind: DocxEditStepKind.Replace }]);
            int countBefore = replaceStep ? docx.BlockCount : -1;
            switch (args.Action)
            {
                case "start":
                    // A copy already editing (the notebook reopened while a reader tab kept the copy) attaches nothing
                    // again: Empty comes back, nothing is replayed, the held edits stay.
                    DocxEditJournalState state = docx.AttachJournal(EditJournalDirectory, args.JournalPlace);
                    // Edits of another version of the file (it was changed outside, in Word, after a crash): the file wins.
                    // Told to the page: the user learns their old unsaved edits are gone (they cannot apply to another file).
                    if (state == DocxEditJournalState.ChangedOutside) docx.DiscardJournal();
                    // the journal may hold only notes kept for an undo, no edit: nothing to tell
                    recovered = state == DocxEditJournalState.Recoverable && docx.HasEdits;
                    // those of another app version are not shown either, but stay beside for the version that reads them
                    dropped = state is DocxEditJournalState.ChangedOutside || docx.KeptOtherVersionsEdits;
                    break;
                case "revert":
                    docx.DiscardJournal();
                    break;
                case "deleted":
                    docx.DiscardJournal(withOtherVersions: true);
                    break;
                case "text":
                    // a caret format (Word: Bold pressed at a caret): the typed text gets it in the same edit
                    // (the Font group's run properties too: strike, sub/superscript, underline style, font)
                    DocxRunFormat? typedFormat = CaretFormatOf(args);
                    outlineKept = !docx.IsHeadingBlock(args.Block);
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphReplaceText(args.Offset, args.Length, args.Text ?? "", args.ContinuesUndoStep, args.ClearFormat, typedFormat) { OfSelection = args.OfSelection, PointIsStart = args.PointIsStart, PlacesBefore = args.PlacesBefore, EndPlacesBefore = args.EndPlacesBefore });
                    outlineKept = outlineKept && !docx.IsHeadingBlock(args.Block);
                    caret = args.Block;
                    break;
                case "replace":
                    string[] lines = args.Lines is { Length: > 0 } given ? given : [""];
                    if (args.Paragraphs is { Length: > 0 } pastedParagraphs)
                    {
                        DocxPastedParagraph[] pasted = Array.ConvertAll(pastedParagraphs, PastedAs(docx, pastedParagraphs));
                        lines = Array.ConvertAll(pasted, paragraph => paragraph.Text);
                        outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphReplaceRangeFormatted(args.Offset, args.EndBlock, args.EndOffset, pasted) { OfSelection = args.OfSelection, PointIsStart = args.PointIsStart, PlacesBefore = args.PlacesBefore, EndPlacesBefore = args.EndPlacesBefore });
                    }
                    // (LibreOffice swdtflvr.cxx SwTransferable::DeleteSelection)
                    else if (args.IsCut && args.EndBlock == args.Block && docx.IsWholeTable(args.Block, args.Offset, args.EndOffset, args.IsCell))
                    {
                        outcome = docx.ApplyParagraphEdit(args.Block, new DocxTableEdit(args.Offset, args.EndOffset, DocxTableCommand.DeleteTable) { OfSelection = true, PointIsStart = args.PointIsStart, PlacesBefore = args.PlacesBefore, EndPlacesBefore = args.EndPlacesBefore }) with { IsOfCells = true };
                        caret = outcome.CaretBlock;
                        break;
                    }
                    // Enter with a look chosen at the caret (Bold, then Enter)
                    else if (lines is ["", ""] && args.EndBlock == args.Block && args.EndOffset == args.Offset && args.EndPlacesBefore == args.PlacesBefore && PendingLookOf(args) is { } chosen)
                        outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphEnter(args.Offset, chosen) { PlacesBefore = args.PlacesBefore });
                    else outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphReplaceRange(args.Offset, args.EndBlock, args.EndOffset, lines) { OfSelection = args.OfSelection, PointIsStart = args.PointIsStart, PlacesBefore = args.PlacesBefore, EndPlacesBefore = args.EndPlacesBefore });
                    caret = args.Block + lines.Length - 1;
                    break;
                case "pasteTable":
                    FastDocViewPastedTable table = args.Table ?? throw new ArgumentException("A paste of cells without them.", nameof(args));
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxPasteTable(args.Offset, args.EndBlock, args.EndOffset, PastedTableOf(table, PastedAs(docx, ParagraphsOf(table)))) { OfSelection = args.OfSelection, PointIsStart = args.PointIsStart });
                    caret = args.Block;
                    break;
                case "pasteBlocks":
                    FastDocViewPastedBlock[] blocks = args.Blocks is { Length: > 0 } sent ? sent : throw new ArgumentException("A paste of blocks without them.", nameof(args));
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxPasteBlocks(args.Offset, args.EndBlock, args.EndOffset, PastedBlocksOf(blocks, PastedAs(docx, ParagraphsOf(blocks)))) { OfSelection = args.OfSelection, PointIsStart = args.PointIsStart });
                    caret = outcome.CaretBlock;
                    break;
                case "format":
                    outcome = docx.ApplyParagraphEdit(args.Block, FormatEditOf(args));
                    caret = outcome.Changed ? args.Block : -1;
                    break;
                case "style":
                    // found by its Word name (a localized Word gives built-in styles other ids); one of Word's own that the document
                    // has not is made as Word makes it, with the edit (FastDocView, DocxWindowedDocument.BuiltInStyles.cs)
                    string? styleName = Notebooks.NotebookTemplate.StyleName(args.StyleId);
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphSetStyle(args.EndBlock, styleName, null, args.Offset, WholeEndOf(args)) { OfSelection = args.OfSelection, PointIsStart = args.PointIsStart, PlacesBefore = args.PlacesBefore, EndPlacesBefore = args.EndPlacesBefore });
                    caret = outcome.Changed ? args.Block : -1;
                    break;
                case "createStyle":
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphCreateStyle(args.EndBlock, NewStyleNameOf(args), args.Offset, WholeEndOf(args),
                        PendingLookOf(args)) { OfSelection = args.OfSelection, PointIsStart = args.PointIsStart, PlacesBefore = args.PlacesBefore, EndPlacesBefore = args.EndPlacesBefore });
                    caret = outcome.Changed ? args.Block : -1;
                    break;
                case "updateStyle":
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphUpdateStyle(args.EndBlock, Notebooks.NotebookTemplate.StyleName(args.StyleId)!, args.Offset, WholeEndOf(args),
                        null, PendingLookOf(args)) { OfSelection = args.OfSelection, PointIsStart = args.PointIsStart, PlacesBefore = args.PlacesBefore, EndPlacesBefore = args.EndPlacesBefore });
                    caret = outcome.Changed ? args.Block : -1;
                    break;
                case "renameStyle":
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxRenameStyle(args.StyleId ?? "", NewStyleNameOf(args)));
                    caret = -1;
                    break;
                case "deleteStyle":
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxDeleteStyle(args.StyleId ?? ""));
                    caret = -1;
                    break;
                case "paragraph":
                    outcome = docx.ApplyParagraphEdit(args.Block, ParagraphEditOf(args));
                    caret = outcome.Changed ? args.Block : -1;
                    break;
                case "sortParagraphs":
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphSort(args.EndBlock, args.Descending));
                    caret = outcome.Changed ? args.Block : -1;
                    break;
                case "replaceMatches":
                {
                    DocxParagraphSearch find = ParagraphSearch(args.DocumentId, args.Query, args.MaxWordDistance, args.RequireOrdered, out _);
                    int endBlock = args.Occurrence >= 0 ? args.Block : args.EndBlock;
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphReplaceFound(endBlock, find, args.Text ?? "", args.Occurrence));
                    caret = outcome.Changed ? args.Block : -1;
                    break;
                }
                case "replaceEach":
                {
                    int[] places = args.Places ?? [];
                    string[] texts = args.Replacements ?? [""];
                    if (places.Length % 4 != 0 || (texts.Length != 1 && texts.Length != places.Length / 4) || Array.IndexOf(texts, null) >= 0)
                        throw new ArgumentException("replaceEach: the places and the texts do not match.", nameof(args));
                    var changes = new DocxTextChange[places.Length / 4];
                    for (int i = 0; i < changes.Length; i++)
                        changes[i] = new DocxTextChange(places[4 * i], places[4 * i + 1], places[4 * i + 2], places[4 * i + 3], texts.Length == 1 ? texts[0] : texts[i]);
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphReplaceEach(args.EndBlock, changes) { Keep = args.Keep });
                    caret = outcome.Changed ? args.Block : -1;
                    break;
                }
                case "replacePlain":
                {
                    using var stop = new CancellationTokenSource();
                    var replaceAll = new DocxParagraphReplacePlain(args.Offset, args.EndBlock, args.EndOffset,
                        TextFind(args.Query ?? "", args.IsRegex, args.MatchCase, args.WholeWord, args.PropertyNames, args.PropertyRanges), new DocxReplaceText(args.Text ?? "", args.IsRegex, args.PreserveCase)) { Stop = stop.Token, Keep = args.Keep, Cells = FindCells(args.Cells, args.IsCell) };
                    outcome = Cancellable(args.StopId, stop, () => docx.ApplyParagraphEdit(args.Block, replaceAll));
                    caret = outcome.Changed ? args.Block : -1;
                    break;
                }
                case "insertNote":
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphInsertNote(args.Offset, NoteKindOf(args.NoteKind)) { PlacesBefore = args.PlacesBefore });
                    caret = args.Block;
                    break;
                case "noteProperties":
                {
                    WordDocumentNoteRestart restart = args.NoteRestart switch
                    {
                        "eachSect" => WordDocumentNoteRestart.EachSection, "eachPage" => WordDocumentNoteRestart.EachPage,
                        "continuous" or null => WordDocumentNoteRestart.Continuous,
                        _ => throw new ArgumentException($"Unknown note restart '{args.NoteRestart}'.", nameof(args)),
                    };
                    WordDocumentNoteKind kind = NoteKindOf(args.NoteKind);
                    var properties = new DocxSetNoteProperties(kind, args.NotePosition ?? DocxSetNoteProperties.DefaultPosition(kind),
                                                               args.NoteFormat ?? "decimal", args.NoteStart, restart);
                    outcome = docx.ApplyParagraphEdit(0, properties);
                    caret = -1;
                    break;
                }
                case "noteText":
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphSetNoteText(args.Ordinal, args.Lines is { Length: > 0 } noteLines ? noteLines : [""], ExpectedNoteOf(args)));
                    caret = outcome.Changed ? args.Block : -1;
                    break;
                case "note":
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphEditNote(args.Ordinal, NoteStepsOf(args), ExpectedNoteOf(args)));
                    caret = outcome.Changed ? args.Block : -1;
                    break;
                case "headerFooter":
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxSwitchHeaderFooter(args.HeaderFooter switch
                    {
                        "header" => DocxHeaderFooterSwitch.Header, "footer" => DocxHeaderFooterSwitch.Footer,
                        "firstPage" => DocxHeaderFooterSwitch.DifferentFirstPage, "oddEven" => DocxHeaderFooterSwitch.DifferentOddAndEven,
                        _ => throw new ArgumentException($"Unknown header or footer switch '{args.HeaderFooter}'.", nameof(args)),
                    }, args.IsOn, args.WholeDocument));
                    caret = -1;
                    otherHeaders = outcome.Changed;
                    break;
                case "linkHeaderFooter":
                    if (args.HeaderFooter is not ("header" or "footer")) throw new ArgumentException($"Unknown header or footer '{args.HeaderFooter}'.", nameof(args));
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxLinkHeaderFooter(args.HeaderFooterKind switch
                    {
                        "default" or null => DocxHeaderFooterKind.Default, "first" => DocxHeaderFooterKind.First, "even" => DocxHeaderFooterKind.Even,
                        _ => throw new ArgumentException($"Unknown header or footer kind '{args.HeaderFooterKind}'.", nameof(args)),
                    }, args.HeaderFooter == "footer", args.IsOn));
                    caret = -1;
                    otherHeaders = outcome.Changed;
                    break;
                case "headerFooterText":
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxEditHeaderFooter(args.PartName ?? "", NoteStepsOf(args), args.ContinuesUndoStep));
                    caret = -1;
                    if (outcome.Changed) headerParts = [args.PartName!];
                    break;
                case "insertTable":
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxInsertTable(args.Offset, args.Rows, args.Columns) { PlacesBefore = args.PlacesBefore });
                    caret = outcome.CaretBlock;
                    break;
                case "splitCell":
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxSplitCell(args.Offset, args.EndOffset, args.Rows, args.Columns));
                    caret = outcome.Changed ? outcome.CaretBlock : -1;
                    break;
                case "table":
                {
                    DocxTableCommand command = args.Command switch
                    {
                        "deleteTable" => DocxTableCommand.DeleteTable,
                        "insertRowBelow" => DocxTableCommand.InsertRowBelow,
                        "insertRowsAbove" => DocxTableCommand.InsertRowsAbove,
                        "insertRowsBelow" => DocxTableCommand.InsertRowsBelow,
                        "insertColumnsBefore" => DocxTableCommand.InsertColumnsBefore,
                        "insertColumnsAfter" => DocxTableCommand.InsertColumnsAfter,
                        "deleteRows" => DocxTableCommand.DeleteRows,
                        "deleteColumns" => DocxTableCommand.DeleteColumns,
                        "mergeCells" => DocxTableCommand.MergeCells,
                        _ => throw new ArgumentException($"Unknown table command '{args.Command}'.", nameof(args)),
                    };
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxTableEdit(args.Offset, args.EndOffset, command));
                    caret = outcome.Changed ? outcome.CaretBlock : -1;
                    break;
                }
                case "split" when args.PlacesBefore is not null:
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphReplaceRange(args.Offset, args.Block, args.Offset, ["", ""]) { PlacesBefore = args.PlacesBefore, EndPlacesBefore = args.PlacesBefore });
                    caret = args.Block + 1;
                    break;
                case "split":
                    int run, offset;
                    // the place is read here, before the document's edit: the refusal is told with its block as the document's own are
                    try { (run, offset) = DocxParagraphEditor.RunAt(docx.BlockXml(args.Block), args.Offset); }
                    catch (global::FastDocView.Docx.DocxPlaceOutsideParagraphException exception) when (exception.Block < 0) { throw exception.AtBlock(args.Block); }
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphSplit(run, offset));
                    caret = args.Block + 1;
                    break;
                case "join":
                    int joinedAt = docx.ParagraphText(args.Block, keepsCodes: true).Length;
                    caretPlaces = docx.ThingsAt(args.Block, joinedAt);
                    outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphJoinNext()) with { CaretOffset = joinedAt };
                    caret = args.Block;
                    break;
                case "deleteBeside":
                    outlineKept = !docx.IsHeadingBlock(args.Block);
                    outcome = new DocxEditOutcome(false) { CaretOffset = args.Offset };
                    if (args.PlacesBefore is { } before) caretPlaces = Math.Min(before, docx.ThingsAt(args.Block, args.Offset));
                    int besides = caretPlaces ?? 0;
                    switch (docx.ThingBeside(args.Block, args.Offset, ref besides, args.Backward))
                    {
                        // a picture, a symbol, a note's mark: one press takes it, as a letter (LibreOffice delete.cxx SwWrtShell::DelLeft / DelRight: it is a character)
                        case DocxThingBeside.Deleted:
                            caretPlaces = besides - (args.Backward ? 1 : 0);
                            deletedEndPlaces = caretPlaces + 1;
                            outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphReplaceRange(args.Offset, args.Block, args.Offset, [""]) { PlacesBefore = caretPlaces, EndPlacesBefore = deletedEndPlaces }) with { CaretOffset = args.Offset };
                            break;
                        case DocxThingBeside.Control: break;
                        case DocxThingBeside.Kept:
                            throw new DocxEditRefusedException("What stands beside the caret holds text that is not edited.");
                        case DocxThingBeside.Nothing:
                            outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphRemoveField(args.Offset, args.Backward)) with { CaretOffset = args.Offset };
                            if (outcome.Changed || (deletedLength = docx.CharacterLengthBeside(args.Block, args.Offset, args.Backward)) == 0) { atParagraphEdge = !outcome.Changed; break; }
                            int deletedFrom = args.Backward ? args.Offset - deletedLength : args.Offset;
                            // the letter alone: its start is behind what stands there, and what draws nothing between it and the caret stays
                            caretPlaces = args.Backward ? docx.ThingsAt(args.Block, deletedFrom) : besides;
                            deletedEndPlaces = args.Backward ? besides : 0;
                            outcome = docx.ApplyParagraphEdit(args.Block, new DocxParagraphReplaceText(deletedFrom, deletedLength, "") { PlacesBefore = caretPlaces, EndPlacesBefore = deletedEndPlaces }) with { CaretOffset = deletedFrom };
                            break;
                    }
                    outlineKept = outlineKept && !docx.IsHeadingBlock(args.Block);
                    caret = args.Block;
                    break;
                case "undo": caret = StepThrough(docx, args.Steps, docx.Undo, out undone); break;
                case "redo": caret = StepThrough(docx, args.Steps, docx.Redo, out undone); break;
                case "flush": flushed = docx; break;      // written to the disk below, outside the document's lock
                default: throw new ArgumentException($"Unknown edit action '{args.Action}'.", nameof(args));
            }
            DocxBlocksChange[] told = args.Action is "undo" or "redo" ? undone?.Blocks ?? [] : outcome.Told;
            // the parts a step beside the body changed: a header's text, or what says which headers are shown (the settings)
            headerParts = undone?.Parts ?? (headerParts.Length > 0 ? headerParts : outcome.Parts);
            (int[]? stories, bool othersShown) = docx.HeaderFootersOf(headerParts);
            otherHeaders = otherHeaders || told.Any(change => change.HasOtherHeaders) || othersShown;
            // why the page lays out a whole range after a Replace All (or its undo / redo, journal-replayed steps alike): no block list told
            if (replaceStep && told is [{ ChangedBlocks: null }, ..])
                Console.Error.WriteLine($"[edit-timing] service {args.Action}: no changed blocks told ({(docx.BlockCount != countBefore ? $"paragraphs added or removed: {countBefore} -> {docx.BlockCount}" : args.Action is "undo" or "redo" ? $"the step holds no block list (it changed more than {DocxEditOutcome.MaxChangedBlockRanges} block ranges)" : $"more than {DocxEditOutcome.MaxChangedBlockRanges} changed block ranges")}): the page lays out the whole range");
            bool isOfCells = undone is null && outcome.IsOfCells;
            return new FastDocViewEditResult
            {
                BlockCount = docx.BlockCount, CaretBlock = isOfCells ? outcome.CaretBlock : caret, CaretOffset = undone?.Caret.Offset ?? outcome.CaretOffset, IsOfCells = isOfCells, CellsLeftOut = outcome.CellsLeftOut,
                CaretPlacesBefore = undone is null ? caretPlaces : undone.Caret.PlacesBefore, IsAtParagraphEdge = atParagraphEdge,
                TextChanges = undone is null && outcome.TextChanges is { } ofCells ? Array.ConvertAll(ofCells, FastDocViewCellsTextChange.Of) : null, StepText = undone is null ? null : FastDocViewStepChange.Of(undone.Text),
                SelectionStartBlock = undone?.SelectedFrom?.Block ?? (isOfCells && outcome.SelectedFrom >= 0 ? outcome.CaretBlock : null), SelectionStartOffset = undone?.SelectedFrom?.Offset ?? (isOfCells && outcome.SelectedFrom >= 0 ? outcome.SelectedFrom : null),
                SelectionStartPlacesBefore = undone?.SelectedFrom?.PlacesBefore, HasEdits = docx.HasEdits,
                CanUndo = docx.CanUndo, CanRedo = docx.CanRedo, Recovered = recovered, DroppedEdits = dropped,
                UnformattedRuns = outcome.UnformattedRuns, SkippedTables = outcome.SkippedTables, Replaced = outcome.Replaced, HasNoMatchLeft = outcome.HasNoMatchLeft, Kept = outcome.Kept, LeftOutMatches = outcome.LeftOutMatches,
                BlocksChanged = Array.ConvertAll(told, FastDocViewBlocksChange.Of),
                HasListItem = outcome.HasListItem, DeletedLength = deletedLength, DeletedEndPlacesBefore = deletedEndPlaces, HasOtherHeaders = otherHeaders, HeaderStories = stories, KeepsCaret = undone?.KeepsCaret ?? false,
                StorySelection = undone?.InStory is ({ } storyCaret, var storyFrom) ? [(storyFrom ?? storyCaret).Block, (storyFrom ?? storyCaret).Offset, storyCaret.Block, storyCaret.Offset, (storyFrom ?? storyCaret).PlacesBefore ?? 0, storyCaret.PlacesBefore ?? 0] : null,
                OutlineKept = outlineKept, NoteVersion = docx.NoteVersion, NoteOrdinal = args.Action == "insertNote" ? outcome.NoteOrdinal : -1,
                FileStamp = args.Action == "start" ? docx.FileStamp : null, JournalPlace = docx.JournalPlace,
            };
        });
        if (flushed is not null)
        {
            // the journal, then the original, outside the document's lock: the calls after the flush (an undo, a block fetch) do not wait
            // for the disk - as VS Code's backups run on their own IO queue (workingCopyBackupService.ts ioOperationQueues), never in the
            // model's edit path. An edit made meanwhile is the next flush's: the page asks for one after every edit
            long flushStart = System.Diagnostics.Stopwatch.GetTimestamp();
            try { flushed.FlushJournalToDisk(); }
            catch (ObjectDisposedException) { throw new FastDocViewSourceChangedException("the document was closed"); }
            double journalMs = (System.Diagnostics.Stopwatch.GetTimestamp() - flushStart) * 1000.0 / System.Diagnostics.Stopwatch.Frequency;
            if (LogsEditTimings) Console.Error.WriteLine(FormattableString.Invariant($"[edit-timing] service flush: journalToDisk={journalMs:0.0}ms"));
            KeepOriginalMeanwhile(flushed);
        }
        if (args.Action is "revert" or "deleted") Close(args.DocumentId);
        if (LogsEditTimings && args.Action is "replacePlain" or "replaceEach" or "undo" or "redo")
            Console.Error.WriteLine(FormattableString.Invariant($"[edit-timing] service {args.Action}: total={total.Elapsed.TotalMilliseconds:0.0}ms lockWait={waited:0.0}ms {LastStagesOf(args.DocumentId)}"));
        return edited;
    }

    /// <summary>
    /// The original copied beside the journal, by itself: the flush is answered once the journal is on the disk (the edits are safe then), so a
    /// save, a close or the next edits wait for no copy. VS Code's edits and saves do not wait for a backup either
    /// (workingCopyBackupTracker.ts scheduleBackup: on a timer of its own, its error logged).
    /// </summary>
    private void KeepOriginalMeanwhile(DocxWindowedDocument document)
    {
        var keeping = new Task(() =>
        {
            try
            {
                BeforeOriginalForTest?.Invoke();
                DocxWindowedDocument.OriginalTimes original = document.KeepOriginal();
                if (LogsEditTimings) Console.Error.WriteLine(FormattableString.Invariant($"[edit-timing] service keepOriginal: look={original.LookMs:0.0}ms copy={original.CopyMs:0.0}ms move={original.MoveMs:0.0}ms"));
            }
            // tried again at the next flush; nobody waits for this task, so any failure is told here
            catch (Exception exception) { HandledErrorLog.Report("Keeping the original of an edited document", exception); }
        });
        lock (_originalsUnderWay) _originalsUnderWay.Add(keeping);
        _ = keeping.ContinueWith(done => { lock (_originalsUnderWay) _originalsUnderWay.Remove(done); }, TaskScheduler.Default);
        keeping.Start(TaskScheduler.Default);
    }

    private readonly HashSet<Task> _originalsUnderWay = [];
    /// <summary>Test hook: runs before an original is copied, and holds it up.</summary>
    internal Action? BeforeOriginalForTest;

    /// <summary>The service's end: a copy under way is waited for, not for ever (one left half written is deleted by the next).</summary>
    private void WaitForOriginals()
    {
        Task[] underWay;
        lock (_originalsUnderWay) underWay = [.. _originalsUnderWay];
        Task.WaitAll(underWay, TimeSpan.FromSeconds(5));
    }

    private string LastStagesOf(string documentId)
    {
        try { return Use(documentId, document => (document as DocxWindowedDocument)?.LastEditStages ?? ""); }
        catch (Exception exception) when (exception is not OutOfMemoryException) { return ""; }
    }

    private delegate int? UndoStep(out DocxUndoneChange? change);

    /// <summary>Undoes or redoes <paramref name="steps"/> steps, what they changed in <paramref name="undone"/> (null: nothing); the block the last one leaves the caret in, -1 when there was none.</summary>
    private static int StepThrough(DocxWindowedDocument docx, int steps, UndoStep step, out DocxUndoneChange? undone)
    {
        DocxUndoneChange? all = null;
        bool isMade = Made();
        for (int done = 1; done < steps && isMade; done++)
        {
            int countBefore = docx.BlockCount;
            // the steps before are made: the page is told of them, the failure is logged. The step that failed may have changed the body
            // before it did (the index after it could not be made), so the whole document is drawn again
            try { isMade = Made(); }
            catch (Exception exception)
            {
                HandledErrorLog.Report("Undoing several steps", exception);
                var whole = new DocxUndoneChange([new DocxBlocksChange(0, Math.Max(0, countBefore - 1), Math.Max(0, docx.BlockCount - 1)) { IsWhole = true }], []) { Caret = all!.Caret };      // the caret where the last step made left it
                all = all.Then(whole);
                break;
            }
        }
        undone = all;
        return all?.Caret.Block ?? -1;

        bool Made()
        {
            step(out DocxUndoneChange? change);
            if (change is not null) all = all?.Then(change) ?? change;
            return change is not null;
        }
    }

    /// <summary>Steps the undo list shows at most, as Word's.</summary>
    private const int MaxListedSteps = 100;

    /// <summary>The undo and redo lists of the ribbon's drop-downs.</summary>
    public FastDocViewEditHistory EditHistory(FastDocViewEditHistoryArgs args) =>
        Use(args.DocumentId, document =>
        {
            DocxWindowedDocument docx = Editable(document);
            docx.ThrowIfChangedOutsideUnedited();      // as every edit: the page opens the file again
            (DocxEditStep[] undo, DocxEditStep[] redo) = docx.EditSteps(MaxListedSteps);
            return new FastDocViewEditHistory { Undo = Array.ConvertAll(undo, Listed), Redo = Array.ConvertAll(redo, Listed) };

            static FastDocViewEditStep Listed(DocxEditStep step) => new() { Kind = step.Kind.ToString(), Text = step.Text ?? "" };
        });

    /// <summary>
    /// One bounded step of find / replace: up to <see cref="FastDocViewOpenDocuments.MaxBlocksPerSearch"/> blocks from
    /// <see cref="FastDocViewFindArgs.FromBlock"/>, each paragraph's text as the edit offsets count it (FastDocView
    /// FindInParagraphs): hit blocks and counts only, as the library search's steps.
    /// </summary>
    public FastDocViewSearchResult Find(FastDocViewFindArgs args) =>
        Use(args.DocumentId, document =>
        {
            DocxParagraphSearch search = ParagraphSearch(args.DocumentId, args.Query, args.MaxWordDistance, args.RequireOrdered, out UserSpace.UserSpaceFolderSearchQuery? words);
            DocxFindStep step = Editable(document).FindInParagraphs(args.FromBlock, Math.Min(Math.Max(0, args.MaxBlocks), MaxBlocksPerSearch), search);
            return new FastDocViewSearchResult { HitBlocks = step.HitBlocks, HitCounts = step.HitCounts, NextBlock = step.NextBlock, ReachedEnd = step.ReachedEnd,
                                                 ProvisionalBlocks = [], Words = words?.TakeWords() ?? [], Language = words is not null };
        });

    /// <summary>One bounded step of the page's own find (VS Code's matching runs there): the blocks' texts, nothing searched here.</summary>
    public FastDocViewFindTexts FindTexts(FastDocViewFindTextsArgs args) =>
        Use(args.DocumentId, document =>
        {
            DocxFindTexts found = Editable(document).FindTexts(args.FromBlock, Math.Min(Math.Max(0, args.MaxBlocks), MaxBlocksPerSearch), args.Containing is { Length: > 0 } containing ? containing : null);
            return new FastDocViewFindTexts { Texts = found.Texts, Marks = found.Marks, Edges = Array.ConvertAll(found.Edges, edges => (int)edges), NextBlock = found.NextBlock, ReachedEnd = found.ReachedEnd };
        });

    /// <summary>How long one step of <see cref="FindPlain"/> searches: an edit made meanwhile waits for it.</summary>
    private const int PlainStepMilliseconds = 50;

    private static DocxTextFind TextFind(string query, bool isRegex, bool matchCase, bool wholeWord, string[]? propertyNames, int[][]? propertyRanges)
    {
        if (!isRegex) return new DocxPlainFind(query, matchCase, wholeWord);
        Dictionary<string, int[]>? properties = null;
        for (int i = 0; i < propertyNames?.Length; i++) (properties ??= [])[propertyNames[i]] = propertyRanges![i];
        return new DocxExpressionFind(query, matchCase, wholeWord, properties);
    }

    private static DocxFindCells? FindCells(int[]? cells, bool isCell) => cells is [int offset, int endOffset] ? new DocxFindCells(offset, endOffset, isCell) : null;

    /// <summary>Where the text of the selected cells stands in their table.</summary>
    public FastDocViewCellPlaces CellPlaces(FastDocViewCellPlacesArgs args) =>
        Use(args.DocumentId, document => new FastDocViewCellPlaces { Places = Editable(document).CellPlaces(args.Block, FindCells(args.Cells, args.IsCell) ?? throw new ArgumentException("cellPlaces: two places are needed.", nameof(args))) });

    /// <summary>One bounded step of the page's own find for a plain text or an expression: the places only (and the new texts asked for), no text sent.</summary>
    public FastDocViewPlainMatches FindPlain(FastDocViewFindPlainArgs args) =>
        Use(args.DocumentId, document =>
        {
            try
            {
                DocxPlainMatches found = Editable(document).FindPlain(TextFind(args.Query, args.IsRegex, args.MatchCase, args.WholeWord, args.PropertyNames, args.PropertyRanges), args.FromBlock, args.FromOffset, args.EndBlock, args.EndOffset, args.Limit,
                    PlainStepMilliseconds, args.ReplaceText is null ? null : new DocxReplaceText(args.ReplaceText, args.IsRegex, args.PreserveCase), args.SeesLines, args.Finder, new DocxFindStart(args.StartBlock, args.StartOffset, args.IsGoingOn), FindCells(args.Cells, args.IsCell));
                return new FastDocViewPlainMatches { Places = found.Places, NextBlock = found.NextBlock, NextOffset = found.NextOffset, Lengths = found.Lengths, Ends = found.Ends, Texts = found.Texts };
            }
            catch (DocxEditRefusedException exception) when (exception.Reason is DocxEditRefusal.FindNotRead)
            {
                return new FastDocViewPlainMatches { NextBlock = -1, Refused = exception.Reason.ToString() };
            }
        });

    /// <summary>Paragraphs one <see cref="FindPlaces"/> call takes at most: the rows a page shows.</summary>
    public const int MaxBlocksPerFindPlaces = 500;

    /// <summary>Where the matches of a find are in the paragraphs listed - the very matches <see cref="Find"/> counts and a replace changes.</summary>
    public List<FastDocViewFoundPlaces> FindPlaces(FastDocViewFindPlacesArgs args) =>
        Use(args.DocumentId, document =>
        {
            int[] blocks = args.Blocks.Length > MaxBlocksPerFindPlaces ? args.Blocks[..MaxBlocksPerFindPlaces] : args.Blocks;
            DocxFoundPlaces[] found = Editable(document).FindPlacesInParagraphs(blocks, ParagraphSearch(args.DocumentId, args.Query, args.MaxWordDistance, args.RequireOrdered, out _));
            var places = new List<FastDocViewFoundPlaces>(blocks.Length);
            for (int i = 0; i < blocks.Length; i++)
            {
                var startsAndLengths = new int[found[i].Spans.Count * 2];
                for (int j = 0; j < found[i].Spans.Count; j++) (startsAndLengths[2 * j], startsAndLengths[2 * j + 1]) = (found[i].Spans[j].Start, found[i].Spans[j].Length);
                places.Add(new FastDocViewFoundPlaces { Block = blocks[i], Text = found[i].Text, StartsAndLengths = startsAndLengths });
            }
            return places;
        });

    /// <summary>The find's reading of <paramref name="query"/>: the query language as the in-document search compiles it (<paramref name="words"/>, kept per document), or null and a substring.</summary>
    private DocxParagraphSearch ParagraphSearch(string documentId, string? query, int? maxWordDistance, bool requireOrdered, out UserSpace.UserSpaceFolderSearchQuery? words)
    {
        words = CompiledQuery(documentId, "find", query ?? "", maxWordDistance ?? int.MaxValue, requireOrdered);
        return new DocxParagraphSearch(query ?? "", words);
    }

    private static (WordDocumentNoteKind Kind, int NoteId)? ExpectedNoteOf(FastDocViewEditArgs args) =>
        args.NoteId < 0 ? null : (NoteKindOf(args.NoteKind ?? throw new ArgumentException("The note's kind is missing beside its id.", nameof(args))), args.NoteId);

    private static WordDocumentNoteKind NoteKindOf(string? kind) => kind switch
    {
        null or "footnote" => WordDocumentNoteKind.Footnote,
        "endnote" => WordDocumentNoteKind.Endnote,
        _ => throw new ArgumentException($"Unknown note kind '{kind}'."),
    };

    /// <summary>The footnote and endnote properties of the document's last section (Word's "Footnote and Endnote" dialog opens on them).</summary>
    public FastDocViewNoteProperties NoteProperties(FastDocViewNotePropertiesArgs args) =>
        Use(args.DocumentId, document =>
        {
            DocxWindowedDocument docx = Editable(document);
            static FastDocViewNoteKindProperties Of(DocxNoteProperties properties) => new()
            {
                Position = properties.Position, Format = properties.Format, Start = properties.Start,
                Restart = properties.Restart switch { WordDocumentNoteRestart.EachSection => "eachSect", WordDocumentNoteRestart.EachPage => "eachPage", _ => "continuous" },
            };
            return new FastDocViewNoteProperties { Footnote = Of(docx.NoteProperties(WordDocumentNoteKind.Footnote)), Endnote = Of(docx.NoteProperties(WordDocumentNoteKind.Endnote)) };
        });

    /// <summary>The steps of an edit inside a note, a header or a footer.</summary>
    private static DocxNoteStep[] NoteStepsOf(FastDocViewEditArgs args) =>
        Array.ConvertAll(args.NoteEdits ?? [], step => new DocxNoteStep(step.Block, step.Action switch
        {
            "replace" => new DocxParagraphReplaceRange(step.Offset, step.EndBlock, step.EndOffset, step.Lines is { Length: > 0 } typed ? typed : [""]) { PlacesBefore = step.PlacesBefore, EndPlacesBefore = step.EndPlacesBefore },
            // one press beside a picture or the like (the texts tell the page of every letter)
            "deleteBeside" => new DocxParagraphReplaceRange(step.Offset, step.Block, step.Offset, [""]) { PlacesBefore = (step.PlacesBefore ?? 0) - (step.Backward ? 1 : 0), EndPlacesBefore = (step.PlacesBefore ?? 0) + (step.Backward ? 0 : 1) },
            "format" => FormatEditOf(step),
            "paragraph" => ParagraphEditOf(step),
            "insertField" => new DocxInsertField(step.Offset, step.FieldCode ?? "", step.FieldResult ?? "", step.EndBlock, step.EndOffset) { PlacesBefore = step.PlacesBefore, EndPlacesBefore = step.EndPlacesBefore },
            _ => throw new ArgumentException($"A note, header or footer does not take the edit '{step.Action}'.", nameof(args)),
        }) { IsOfOneThing = step.Action == "deleteBeside" });

    /// <summary>A header or footer to edit in place.</summary>
    public FastDocViewHeaderFooterText HeaderFooterText(FastDocViewHeaderFooterTextArgs args) =>
        Use(args.DocumentId, document =>
        {
            (string html, string?[] paragraphs, string partName) = Editable(document).HeaderFooterForEditing(args.Id);
            return new FastDocViewHeaderFooterText { PartName = partName, Html = html, Paragraphs = paragraphs };
        });

    /// <summary>The headers and footers of a block's section, for the buttons.</summary>
    public FastDocViewHeaderFooterState HeaderFooterState(FastDocViewHeaderFooterStateArgs args) =>
        Use(args.DocumentId, document =>
        {
            DocxWindowedDocument docx = Editable(document);
            DocxHeaderFooterState state = docx.HeaderFooterState(args.Block);
            WordDocumentHeaderFooterSet shown = state.Shown;
            return new FastDocViewHeaderFooterState
            {
                Section = state.Section, SectionCount = docx.Sections.Count, HasDifferentFirstPage = state.HasDifferentFirstPage, HasDifferentOddAndEven = state.HasDifferentOddAndEven,
                Shown = [shown.HeaderDefault, shown.HeaderFirst, shown.HeaderEven, shown.FooterDefault, shown.FooterFirst, shown.FooterEven], IsLinked = state.IsLinked,
            };
        });

    /// <summary>The plain text of a note (one line per note paragraph), for the page's note editor.</summary>
    public FastDocViewNoteText NoteText(FastDocViewNoteTextArgs args) =>
        Use(args.DocumentId, document =>
        {
            DocxWindowedDocument docx = Editable(document);
            (string html, string?[] paragraphs, int noteId, WordDocumentNoteKind kind) = docx.NoteForEditing(args.Block, args.Ordinal);
            return new FastDocViewNoteText { NoteId = noteId, NoteKind = kind == WordDocumentNoteKind.Endnote ? "endnote" : "footnote", Html = html, Paragraphs = paragraphs };
        });

    /// <summary>
    /// A paragraph's resolved look (Home > Paragraph's lit buttons, Home > Styles' lit style, the Paragraph dialog's values); null
    /// for a block that has no paragraph to edit (a note drawn after the text): the caret's row may be one, no error.
    /// </summary>
    public FastDocViewParagraphLooks? ParagraphLooks(FastDocViewParagraphLooksArgs args) =>
        Use(args.DocumentId, document =>
        {
            DocxParagraphLooks looks;
            try { looks = args.PartName is { } part ? Editable(document).HeaderFooterParagraphLooks(part, args.Offset) : args.NoteOrdinal >= 0 ? Editable(document).NoteParagraphLooks(args.Block, args.NoteOrdinal, args.Offset) : Editable(document).ParagraphLooks(args.Block, args.Offset); }
            catch (DocxEditRefusedException) { return null; }
            return new FastDocViewParagraphLooks
            {
                Alignment = looks.Alignment, RightToLeft = looks.RightToLeft, IndentStart = looks.IndentStart, IndentEnd = looks.IndentEnd,
                FirstLine = looks.FirstLine, SpaceBefore = looks.SpaceBefore, SpaceAfter = looks.SpaceAfter, Line = looks.Line, LineRule = looks.LineRule,
                Shading = looks.Shading, Borders = looks.Borders, ListKind = looks.ListKind, ListFormat = looks.ListFormat, ListText = looks.ListText,
                ListLevel = looks.ListLevel, StyleId = looks.StyleId,
            };
        });

    /// <summary>Word's built-in styles the gallery always offers.</summary>
    private static readonly string[] GalleryStyles = ["heading 1", "heading 2", "heading 3", "Title", "Subtitle"];

    /// <summary>
    /// Home > Styles' gallery: the document's Quick Styles (styles.xml only), then those of <see cref="GalleryStyles"/> the document lacks (Word's
    /// gallery offers them from its built-in styles; applying one adds its definition, as the formatting bar's heading keys do).
    /// </summary>
    public FastDocViewQuickStyle[] QuickStyles(FastDocViewQuickStylesArgs args) =>
        Use(args.DocumentId, document =>
        {
            var styles = new List<FastDocViewQuickStyle>();
            foreach (DocxQuickStyle style in Editable(document).QuickStyles())
                styles.Add(new FastDocViewQuickStyle
                {
                    Id = style.Id, Name = style.Name, Apply = style.Name, IsDefault = style.IsDefault, SizeHalfPoints = style.SizeHalfPoints,
                    Bold = style.Bold, Italic = style.Italic, Underline = style.Underline, AllCaps = style.AllCaps, Color = style.Color, FontName = style.FontName,
                    IsCustom = style.IsCustom,
                });
            // each after the one above it (else after Normal), as Word's gallery has them: Normal, Heading 1, Heading 2...
            IReadOnlyList<DocxQuickStyle> missing = Editable(document).MissingBuiltInStyles(GalleryStyles);
            int at = styles.FindIndex(style => style.IsDefault) + 1;
            foreach (string name in GalleryStyles)
            {
                int found = styles.FindIndex(style => string.Equals(style.Name, name, StringComparison.OrdinalIgnoreCase));
                if (found >= 0) { at = found + 1; continue; }
                if (missing.FirstOrDefault(style => style.Name == name) is { } look)
                    styles.Insert(at++, new FastDocViewQuickStyle
                    {
                        Name = name, Apply = look.Id, SizeHalfPoints = look.SizeHalfPoints, Bold = look.Bold, Italic = look.Italic, Underline = look.Underline, AllCaps = look.AllCaps,
                        Color = look.Color, FontName = look.FontName,
                    });
            }
            return styles.ToArray();
        });

    /// <summary>The paragraph's text as the edit offsets count it; the page edits a paragraph only when it shows this text and it is not refused (a table the editor does not model, a field that goes on in another paragraph).</summary>
    public FastDocViewParagraphText ParagraphText(string documentId, int block, bool keepsCodes = false) =>
        Use(documentId, document =>
        {
            try { return new FastDocViewParagraphText { Text = Editable(document).ParagraphText(block, keepsCodes) }; }
            catch (DocxEditRefusedException exception) when (exception.Reason != DocxEditRefusal.Inconsistent)
            {
                var refused = new FastDocViewEditRefusedException(exception);
                return new FastDocViewParagraphText { RefusedReason = refused.ErrorData["reason"], RefusedMessage = refused.Message, RefusedKeptAt = exception.KeptAt };
            }
        });

    /// <summary>
    /// Writes the edits into the file (a new package swapped in), then opens the saved file: the reply is the new
    /// document (a new id; the old one is closed).
    /// </summary>
    public FastDocViewSaveResult SaveEdits(FastDocViewSaveEditsArgs args)
    {
        DocxEditHistory? history = null;
        int version = 0;
        string? path = Use(args.DocumentId, document =>
        {
            DocxWindowedDocument docx = Editable(document);
            try { docx.SaveEdits(args.Overwrite); }
            catch (WordDocumentSourceChangedException) { return null; }      // kept open with its edits: the page asks
            catch (DocxOverwriteRefusedException) { return ""; }  // told to the page: CannotOverwrite
            catch (IOException exception) when (FastDocViewFileBusyException.IsBusy(exception))
            {
                throw new FastDocViewFileBusyException(exception.Message, exception);      // the page tries again
            }
            history = docx.TakeEditHistory();
            version = _versions.GetValueOrDefault(args.DocumentId);
            return docx.FilePath;
        });
        if (path is null) return new FastDocViewSaveResult { ChangedOutside = true };
        if (path.Length == 0) return new FastDocViewSaveResult { ChangedOutside = true, CannotOverwrite = true };
        bool kept = false;
        try
        {
            Close(args.DocumentId);
            FastDocViewSummary summary = Open(path);
            // the same blocks under a new id: the count goes on, so a reply read before the save still tells which edits it holds
            _versions[summary.DocumentId] = summary.Version = version;
            if (history is not null)
            {
                // Undo goes on across the save (VS Code): the saved file's copy takes the history over when it holds the same body.
                try
                {
                    Use(summary.DocumentId, document => { Editable(document).AdoptEditHistory(history); return 0; });
                    kept = true;
                }
                catch (DocxEditRefusedException) { kept = false; }       // reported to the page: HistoryKept false
            }
            return new FastDocViewSaveResult { Summary = summary, HistoryKept = kept };
        }
        finally { if (!kept) history?.Dispose(); }       // no copy took it (the saved file did not open): its file goes
    }

    /// <summary>
    /// The rescue when this version cannot be saved over the file (CannotOverwrite): the held edited version is written to
    /// a new file beside the notebook, "&lt;name&gt; (my version).docx" (a number added when that name is taken); the
    /// original file is not touched and the edits stay held. Of a big document whose file changed, the edited paragraphs' text alone
    /// (<see cref="FastDocViewSaveCopyResult.EditedTextOnly"/>). User content, so it goes in the notebook's own folder.
    /// </summary>
    public FastDocViewSaveCopyResult SaveEditsAsCopy(FastDocViewSaveCopyArgs args) =>
        Use(args.DocumentId, document =>
        {
            DocxWindowedDocument docx = Editable(document);
            string path = Path.GetFullPath(docx.FilePath);
            if (args.TargetPath is { Length: > 0 } target) return SaveAs(docx, path, Path.GetFullPath(target));
            return SaveEditsBeside(docx, Path.GetDirectoryName(path)!, path, args.AsKept);
        });

    /// <summary>The held edited version as a new file in <paramref name="folder"/>, named after <paramref name="path"/>.</summary>
    /// <param name="asKept">Named as a version kept there, for the next opening to tell of.</param>
    private static FastDocViewSaveCopyResult SaveEditsBeside(DocxWindowedDocument docx, string folder, string path, bool asKept = false)
    {
        string name = Path.GetFileNameWithoutExtension(path);
        string extension = Path.GetExtension(path);
        for (int number = 1; ; number++)
        {
            string copy = asKept ? DocxSetAside.NewKeptPathFor(path) : Path.Combine(folder, name + (number == 1 ? " (my version)" : $" (my version {number})") + extension);
            if (File.Exists(copy)) continue;
            try
            {
                bool textOnly = docx.SaveEditsAsCopy(copy);
                if (textOnly && asKept) copy = NamedTextOnly(copy, path);
                return new FastDocViewSaveCopyResult { Path = copy, TextOnly = textOnly };
            }
            catch (DocxEditRefusedException refused) when (refused.Reason == global::FastDocView.Docx.DocxEditRefusal.ChangedOutside)
            {
                if (!docx.SaveEditedTextAsCopy(copy)) return new FastDocViewSaveCopyResult { EditedTextOnly = true, NothingToKeep = true };
                return new FastDocViewSaveCopyResult { Path = asKept ? NamedTextOnly(copy, path) : copy, EditedTextOnly = true };
            }
            catch (IOException exception) when (FastDocViewFileBusyException.IsBusy(exception))
            {
                throw new FastDocViewFileBusyException(exception.Message, exception);      // the page tries again
            }
            catch (IOException) when (File.Exists(copy) && number < 1000) { }      // taken in between: the next name
        }
    }

    /// <summary>A kept version is told of by its path alone, maybe after a restart: that it holds text only stands in its name.</summary>
    private static string NamedTextOnly(string copy, string path)
    {
        string named = DocxSetAside.NewKeptPathFor(path, isTextOnly: true);
        try { File.Move(copy, named); }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) { return copy; }      // it stands, under the plain name
        return named;
    }

    /// <summary>For tests: runs when a Save As has just put its file in place.</summary>
    internal static Action<string>? SavedAsForTest;

    /// <summary>Save As: written beside the target first, then moved over it, so a failed write leaves a file there as it was.</summary>
    private FastDocViewSaveCopyResult SaveAs(DocxWindowedDocument docx, string path, string target)
    {
        if (!string.Equals(Path.GetExtension(target), ".docx", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Only a .docx is written: " + target);
        if (string.Equals(path, target, StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Save As needs another file than the one open.");
        string written = Path.Combine(Path.GetDirectoryName(target)!, "~" + Guid.NewGuid().ToString("N") + ".docx");
        try
        {
            bool textOnly = docx.SaveEditsAsCopy(written);
            // taken of the file written, before it stands where another program can write it too: its undo is never put over another's text
            DocxEditHistory? history = textOnly ? null : docx.CopyEditHistory(written);
            try { File.Move(written, target, overwrite: true); }
            catch { history?.Dispose(); throw; }
            SavedAsForTest?.Invoke(target);
            KeepSavedAsHistory(target, history);
            return new FastDocViewSaveCopyResult { Path = target, TextOnly = textOnly, UndoDropped = history is null && (docx.CanUndo || docx.CanRedo) };
        }
        finally
        {
            if (File.Exists(written)) File.Delete(written);
        }
    }

    /// <summary>
    /// A selection for the clipboard (copy / cut, select-all included): its plain text, paragraphs joined by '\n', as edit offsets count it, and its HTML
    /// (<see cref="DocxWindowedDocument.SelectionHtml"/>: Word-like paragraphs, headings and lists, each run's formatting inline), read in windows of blocks.
    /// </summary>
    public FastDocViewSelectionCopy SelectionCopy(FastDocViewSelectionCopyArgs args) =>
        Refusable(() => Use(args.DocumentId, document =>
        {
            DocxWindowedDocument docx = Editable(document);
            if (args.Story is { } story)
            {
                var selection = new DocxStorySelection(args.Block, args.Offset, args.EndBlock, args.EndOffset, args.PlacesBefore, args.EndPlacesBefore, story.ShownFields);
                (string text, string html) = story.PartName is { } part ? docx.HeaderFooterSelection(part, selection)
                    : docx.NoteSelection(story.Block, story.Ordinal, (NoteKindOf(story.NoteKind), story.NoteId), selection);
                return new FastDocViewSelectionCopy { Text = text, Html = html };
            }
            if (args is { CutOffset: { } from, CutEndOffset: { } to }) docx.CheckDelete(args.Block, from, args.EndBlock, to, args.PlacesBefore, args.EndPlacesBefore);
            (string bodyText, string bodyHtml) = docx.SelectionCopy(args.Block, args.Offset, args.EndBlock, args.EndOffset, args.PlacesBefore, args.EndPlacesBefore, args.IsCell);
            return new FastDocViewSelectionCopy { Text = bodyText, Html = bodyHtml };
        }));

    /// <summary>
    /// What makes the document's paragraphs of a paste's. The styles it brings, for a document that lacks them: each definition once, with its first paragraph (the document has the style
    /// from then on).
    /// </summary>
    private static Converter<FastDocViewPastedParagraph, DocxPastedParagraph> PastedAs(DocxWindowedDocument docx, IEnumerable<FastDocViewPastedParagraph> paragraphs)
    {
        var brought = new Dictionary<string, FastDocViewPastedStyle>(StringComparer.OrdinalIgnoreCase);
        foreach (FastDocViewPastedParagraph paragraph in paragraphs)
            if (paragraph is { StyleId: { } id, Style: { } look }) brought[id] = look;
        var defined = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string? DefinitionOf(string? id) => id is null || !defined.Add(id) ? null
            : brought.TryGetValue(id, out FastDocViewPastedStyle? look) ? Notebooks.PastedStyleDefinition.Of(Notebooks.NotebookTemplate.StyleName(id)!, look, docx.DefaultParagraphStyleId) : null;
        return paragraph => new DocxPastedParagraph(
            Array.ConvertAll(paragraph.Runs, run => new DocxPastedRun(run.Text, run.Format)),
            paragraph.StyleId is null ? null : Notebooks.NotebookTemplate.StyleName(paragraph.StyleId), DefinitionOf(paragraph.StyleId),
            paragraph.ListKind, paragraph.ListLevel);
    }

    private static IEnumerable<FastDocViewPastedParagraph> ParagraphsOf(FastDocViewPastedTable table) => table.Rows.SelectMany(row => row.Cells).SelectMany(cell => ParagraphsOf(cell.Content));
    private static IEnumerable<FastDocViewPastedParagraph> ParagraphsOf(FastDocViewPastedBlock[] blocks) =>
        blocks.SelectMany(block => block.Table is { } inner ? ParagraphsOf(inner) : block.Paragraph is { } paragraph ? [paragraph] : []);

    private static DocxPastedTable PastedTableOf(FastDocViewPastedTable table, Converter<FastDocViewPastedParagraph, DocxPastedParagraph> paragraphOf) =>
        new(Array.ConvertAll(table.Rows, row => new DocxPastedRow(Array.ConvertAll(row.Cells, cell => new DocxPastedCell(PastedBlocksOf(cell.Content, paragraphOf), cell.Span, cell.IsCovered) { Properties = table.LookOf(cell.Look) }), row.Before)
            { Properties = table.LookOf(row.Look) })) { Properties = table.Properties, Widths = table.Widths, Styles = table.Styles };

    private static DocxPastedBlock[] PastedBlocksOf(FastDocViewPastedBlock[] blocks, Converter<FastDocViewPastedParagraph, DocxPastedParagraph> paragraphOf) => Array.ConvertAll(blocks, block => new DocxPastedBlock(
        block.Paragraph is { } paragraph ? paragraphOf(paragraph) : null, block.Table is { } inner ? PastedTableOf(inner, paragraphOf) : null));

    private static DocxWindowedDocument Editable(IWordWindowedDocument document) =>
        document as DocxWindowedDocument ?? throw new DocxEditRefusedException("Only .docx documents are edited.");
}
