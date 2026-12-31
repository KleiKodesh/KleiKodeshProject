using MessagePack;

namespace KitveiHakodesh.Core.FastDocView;

// The FastDocView wire types (vue-frontend/src/features/fast-doc-view/README.md is the contract).
// Every type here, nested ones included, is a [MessagePackObject] so the AOT service never
// falls back to reflection.

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewOpenArgs
{
    public string Path { get; set; } = "";
    /// <summary>The page's id for this open: fastDocViewCancelOpen with it stops the open's work (tab closed or another file opened).</summary>
    public string? OpenId { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewCancelOpenArgs
{
    public string OpenId { get; set; } = "";
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewDocumentArgs
{
    public string DocumentId { get; set; } = "";
}

/// <summary>fastDocViewNoteBlocks: the note -> block list from note <see cref="First"/> on (the notes the page does not know yet).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewNoteBlocksArgs
{
    public string DocumentId { get; set; } = "";
    public int First { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewBlocksArgs
{
    public string DocumentId { get; set; } = "";
    public int First { get; set; }
    public int Count { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewScanArgs
{
    public string DocumentId { get; set; } = "";
    public int Blocks { get; set; }
    /// <summary>The sections version the page holds (0 = none): the reply carries the sections only when it differs.</summary>
    public int SectionsVersion { get; set; }
}

/// <summary>What <c>fastDocViewOpen</c> returns. <see cref="BlockCount"/> is the blocks known so far:
/// while the index is still being built it only grows, it is never an estimate.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewSummary
{
    public string DocumentId { get; set; } = "";
    public int BlockCount { get; set; }
    public int KnownBlockCount { get; set; }
    public bool IsIndexComplete { get; set; }
    /// <summary>Blocks whose section is final while the index builds (.docx reads a section's page setup at its end).</summary>
    public int SettledBlockCount { get; set; }
    public bool IsRightToLeft { get; set; }
    public string Stylesheet { get; set; } = "";
    public int HeadingCount { get; set; }
    public int FootnoteCount { get; set; }
    public int EndnoteCount { get; set; }
    /// <summary>The title the file itself declares (a Torat Emet book name); null when it has none - the page then keeps the file name.</summary>
    public string? Title { get; set; }
    /// <summary>Page text width per section known so far, so the first paint already has the margins (grows with the index).</summary>
    public List<FastDocViewSection> Sections { get; set; } = [];
    /// <summary>The version of <see cref="Sections"/> (1 at the open); a scan takes it back to send only newer sections.</summary>
    public int SectionsVersion { get; set; }
    /// <summary>The copy's <see cref="FastDocViewBlocks.Version"/> now: 0 at an open, carried on by a save (the saved file's copy holds the same blocks).</summary>
    public int Version { get; set; }
    /// <summary>The file a .docx copy reads (<see cref="global::FastDocView.Docx.DocxWindowedDocument.FileStamp"/>): the same in another opening, the same file. Null: another format, or its index is not made yet.</summary>
    public string? FileStamp { get; set; }
    /// <summary>The page cancelled this open (<c>fastDocViewCancelOpen</c>) before it finished: nothing opened, and
    /// nothing else here is set. An answer the page asked for, not a failure.</summary>
    public bool Cancelled { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewNote
{
    /// <summary>"footnote" or "endnote".</summary>
    public string Kind { get; set; } = "";
    public int Number { get; set; }
    public string Label { get; set; } = "";
    public string Html { get; set; } = "";
    /// <summary>Drawn while the index was still building with something only the final index knows (a field, a
    /// numbering format): the notes pane fetches it again, and the notes search searches it again, once the index is complete.</summary>
    public bool Provisional { get; set; }
    /// <summary>A field in its text read the body (REF ...): the page reads it again after an edit that tells something elsewhere. Told with the text only (<c>fastDocViewNotes</c>).</summary>
    public bool ReadsOtherBlocks { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewBlock
{
    public int Index { get; set; }
    public string Kind { get; set; } = "";
    public string Html { get; set; } = "";
    public List<FastDocViewNote> Notes { get; set; } = [];
    /// <summary>Drawn before the index was final with something only the final index knows - fetch it again once the index is complete.</summary>
    public bool Provisional { get; set; }
    /// <summary>The list its label is counted in (null: no number), and the levels, a bit each, whose numbers the label shows.</summary>
    public int? List { get; set; }
    public int Levels { get; set; }
    /// <summary>A field in it read other blocks. With the list: what an edit elsewhere is checked against (<see cref="FastDocViewBlocksChange"/>).</summary>
    public bool ReadsOtherBlocks { get; set; }
    /// <summary>A counted field (SEQ, AUTONUM, LISTNUM) in it.</summary>
    public bool ShowsCounter { get; set; }
}

/// <summary>What <c>fastDocViewBlocks</c> returns.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewBlocks
{
    /// <summary>How many changes this open copy had when the blocks were read (VS Code: ITextModel.getVersionId): the blocks hold exactly
    /// the edits whose <see cref="FastDocViewEditResult.Version"/> is no higher.</summary>
    public int Version { get; set; }
    /// <summary>How many blocks the document had then (the ones known so far while its index builds).</summary>
    public int BlockCount { get; set; }
    public List<FastDocViewBlock> Blocks { get; set; } = [];
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewBookmarkArgs
{
    public string DocumentId { get; set; } = "";
    public string Name { get; set; } = "";
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewPictureArgs
{
    public string DocumentId { get; set; } = "";
    /// <summary>The id a rendered block's &lt;img data-word-picture&gt; carries (opaque, per open document).</summary>
    public string PictureId { get; set; } = "";
}

/// <summary>What <c>fastDocViewPicture</c> returns: one picture's bytes (null when the document has no such picture).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewPicture
{
    public string ContentType { get; set; } = "";
    public byte[] Bytes { get; set; } = [];
}

/// <summary>A plain search over the listed blocks only (ascending): the previous query's hit blocks, for a query typed on from it.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewSearchBlocksArgs
{
    public string DocumentId { get; set; } = "";
    public string Query { get; set; } = "";
    public bool MatchCase { get; set; }
    public int[] Blocks { get; set; } = [];
    /// <summary>As on <see cref="FastDocViewSearchArgs"/>.</summary>
    public bool Phrase { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewSearchArgs
{
    public string DocumentId { get; set; } = "";
    public string Query { get; set; } = "";
    public bool MatchCase { get; set; }
    public int FromBlock { get; set; }
    public int MaxBlocks { get; set; }
    /// <summary>Read the query in the library search's language (wildcards, fuzzy words, several words...) instead of as a
    /// substring - a folder search's hit opened with its query. A single plain word stays a substring either way.</summary>
    public bool Language { get; set; }
    /// <summary>Plain text of several words: in order, next to each other, whatever punctuation stands between them (the reader's
    /// search; false = the typed text literally, as the editing mode asks).</summary>
    public bool Phrase { get; set; }
    /// <summary>The language's word distance (null = no limit) and word order.</summary>
    public int? MaxWordDistance { get; set; }
    public bool RequireOrdered { get; set; }
}

/// <summary>The notes search's args: the same as <see cref="FastDocViewSearchArgs"/>, over notes (body order).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewSearchNotesArgs
{
    public string DocumentId { get; set; } = "";
    public string Query { get; set; } = "";
    public bool MatchCase { get; set; }
    public int FromNote { get; set; }
    public int MaxNotes { get; set; }
    /// <summary>As on <see cref="FastDocViewSearchArgs"/>.</summary>
    public bool Phrase { get; set; }
    /// <summary>As on <see cref="FastDocViewSearchArgs"/>: read the query in the library search's language.</summary>
    public bool Language { get; set; }
    public int? MaxWordDistance { get; set; }
    public bool RequireOrdered { get; set; }
}

/// <summary>One bounded search step: the hit blocks of the scanned range (ascending) with, parallel to them, how
/// many times the query occurs in each (the page steps match by match, as the book view does per line), where to
/// continue (-1 at the end), and whether the whole document was scanned. Numbers only - no text.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewSearchResult
{
    public int[] HitBlocks { get; set; } = [];
    public int[] HitCounts { get; set; } = [];
    public int NextBlock { get; set; }
    public bool ReachedEnd { get; set; }
    /// <summary>Scanned blocks whose text used what only the final index knows: the page searches them again once the
    /// index is complete and replaces their hits (empty on a complete index).</summary>
    public int[] ProvisionalBlocks { get; set; } = [];
    /// <summary>The words a query language matched in this step's hit blocks (the page marks them); empty for a substring search.</summary>
    public string[] Words { get; set; } = [];
    /// <summary>True when the step was matched by a query language (so the page marks <see cref="Words"/>, never the typed text); false for a substring search.</summary>
    public bool Language { get; set; }
}

/// <summary>The block holding a bookmark (an internal link's target), or null when there is none.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewBookmarkResult
{
    public int? BlockIndex { get; set; }
}

/// <summary>A Torat Emet cross-book link: the book it is in and the book name it names (ToratEmetLinkTargets).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class ToratEmetLinkTargetArgs
{
    public string FromPath { get; set; } = "";
    public string BookName { get; set; } = "";
    /// <summary>The book's UniqueId instead of its name (0 = look up by name).</summary>
    public int UniqueId { get; set; }
}

/// <summary>The file of the linked book, or null when the library has no book of that name.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class ToratEmetLinkTargetResult
{
    public string? Path { get; set; }
}

/// <summary>A run of blocks laid out at one page text width (a Word section): from
/// <see cref="FirstBlockIndex"/> to the next section's first block. Twips = 1/1440 inch.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewSection
{
    public int FirstBlockIndex { get; set; }
    public int TextWidthTwips { get; set; }
    /// <summary>The page's top / bottom margin in twips; -1 = not known.</summary>
    public int TopMarginTwips { get; set; } = -1;
    public int BottomMarginTwips { get; set; } = -1;
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewHeading
{
    public int BlockIndex { get; set; }
    public int Level { get; set; }
    public string Text { get; set; } = "";
}

/// <summary>What <c>fastDocViewWatch</c> returns: whether another program changed the file (else nothing for a while: the page asks again).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewWatchResult
{
    public bool Changed { get; set; }
    /// <summary>The changed file, for the next question's <see cref="FastDocViewWatchArgs.Seen"/>.</summary>
    public string Stamp { get; set; } = "";
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewWatchArgs
{
    public string DocumentId { get; set; } = "";
    /// <summary>A change told already for this copy (its file could not be opened): not told again.</summary>
    public string? Seen { get; set; }
}

/// <summary>What <c>fastDocViewScan</c> returns: the index state after one more step.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewScanResult
{
    public int KnownBlockCount { get; set; }
    public bool IsIndexComplete { get; set; }
    /// <summary>Blocks whose section is final while the index builds (.docx reads a section's page setup at its end).</summary>
    public int SettledBlockCount { get; set; }
    /// <summary>Note counts grow with the index, like the block count.</summary>
    public int FootnoteCount { get; set; }
    public int EndnoteCount { get; set; }
    /// <summary>Page text width per section known so far - a scan can find new sections. Empty when the caller already
    /// holds <see cref="SectionsVersion"/> (it keeps the sections it has).</summary>
    public List<FastDocViewSection> Sections { get; set; } = [];
    /// <summary>The version of the copy's current sections (each view of a shared copy keeps its own).</summary>
    public int SectionsVersion { get; set; }
}

/// <summary>What <c>fastDocViewProperties</c> returns: the document's own properties (FastDocView
/// WordDocumentProperties - absent values null) plus the file's size and file-system dates. Dates are ISO 8601 texts:
/// ending in "Z" when the moment is known, without a zone when the file stores only a wall-clock time.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewProperties
{
    public string? Title { get; set; }
    public string? Subject { get; set; }
    public string? Keywords { get; set; }
    public string? Category { get; set; }
    public string? Comments { get; set; }
    public string? ContentStatus { get; set; }
    public string? Author { get; set; }
    public string? LastModifiedBy { get; set; }
    public string? Company { get; set; }
    public string? Manager { get; set; }
    public string? Revision { get; set; }
    public string? Application { get; set; }
    public string? Template { get; set; }
    public string? Created { get; set; }
    public string? Modified { get; set; }
    public string? LastPrinted { get; set; }
    public int? Pages { get; set; }
    public int? Words { get; set; }
    public int? Characters { get; set; }
    public int? CharactersWithSpaces { get; set; }
    public int? Lines { get; set; }
    public int? Paragraphs { get; set; }
    public int? TotalEditingMinutes { get; set; }
    public long? FileSize { get; set; }
    public string? FileCreated { get; set; }
    public string? FileModified { get; set; }
}

/// <summary>
/// The paged view's page setup of one section (FastDocView WordDocumentSection, docs/paged-view/PAGINATION-CONTRACT.md in
/// the FastDocView repo): paper, margins, columns, how the section starts, direction, headers / footers. Twips; -1 = not known.
/// </summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewPageSection
{
    public int FirstBlockIndex { get; set; }
    public int TextWidthTwips { get; set; }
    public int ColumnLeftTwips { get; set; } = -1;
    public int TopMarginTwips { get; set; } = -1;
    public int BottomMarginTwips { get; set; } = -1;
    public int PageWidthTwips { get; set; } = -1;
    public int PageHeightTwips { get; set; } = -1;
    public int ColumnCount { get; set; } = 1;
    public int ColumnSpacingTwips { get; set; } = -1;
    public bool HasColumnSeparator { get; set; }
    /// <summary>Unknown, NextPage, Continuous, EvenPage, OddPage, NextColumn.</summary>
    public string Start { get; set; } = "Unknown";
    public bool IsRightToLeft { get; set; }
    public bool HasTitlePage { get; set; }
    public bool IsColumnBalanceOff { get; set; }
    public int HeaderDistanceTwips { get; set; } = -1;
    public int FooterDistanceTwips { get; set; } = -1;
    public int PageNumberStart { get; set; } = -1;
    public string? PageNumberFormat { get; set; }
    public FastDocViewHeaderFooterIds Headers { get; set; } = new();
    public bool HasEvenAndOddHeaders { get; set; }
    /// <summary>Even pages swap the left and right margins (.docx settings w:mirrorMargins).</summary>
    public bool HasMirrorMargins { get; set; }
    /// <summary>Two paragraphs the larger of space after / before apart (IWordDocumentWithParagraphSpacing).</summary>
    public bool UsesLargerParagraphSpacing { get; set; }
    /// <summary>Where the section's text sits between the margins (.docx w:vAlign): Top, Center, Bottom, Justified.</summary>
    public string VerticalAlignment { get; set; } = "Top";
    /// <summary>The page border (.docx w:pgBorders); null = none.</summary>
    public FastDocViewPageBorders? PageBorders { get; set; }
    /// <summary>Footnotes numbered again on every page (w:numRestart="eachPage"); null = the numbers the library drew.</summary>
    public FastDocViewPageFootnotes? PageFootnotes { get; set; }
}

/// <summary>A section's per-page footnote numbering: the number format (ST_NumberFormat) and the first number on each page.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewPageFootnotes
{
    public string Format { get; set; } = "decimal";
    public int Start { get; set; } = 1;
}

/// <summary>A section's header / footer story ids (0 = none), linked-to-previous resolved.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewHeaderFooterIds
{
    public int HeaderDefault { get; set; }
    public int HeaderFirst { get; set; }
    public int HeaderEven { get; set; }
    public int FooterDefault { get; set; }
    public int FooterFirst { get; set; }
    public int FooterEven { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewHeaderFooterArgs
{
    public string DocumentId { get; set; } = "";
    public int Story { get; set; }
}

/// <summary>One header / footer story rendered; Html is empty for an unknown story.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewHeaderFooterResult
{
    public string Html { get; set; } = "";
}

/// <summary>The Pages view's laid-out page index of one open document, saved beside the lines index (see
/// FastDocViewOpenDocuments.PagedLayoutLoad): the page starts the browser measured, as the page's own compact bytes (about 6 a page).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewPagedLayoutArgs
{
    public string DocumentId { get; set; } = "";
    /// <summary>The paginator's version: a layout made by another version is never read.</summary>
    public string Key { get; set; } = "";
    public byte[] Data { get; set; } = [];
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewPagedLayoutResult
{
    /// <summary>The saved layout; empty when none is saved for this file as it is now.</summary>
    public byte[] Data { get; set; } = [];
}

/// <summary>One side of a page border: line style (ST_Border), width in eighths of a point, colour (RRGGBB, null = auto), distance in points.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewPageBorderSide
{
    public string Style { get; set; } = "single";
    public int WidthEighths { get; set; }
    public string? Color { get; set; }
    public int SpacePoints { get; set; }
}

/// <summary>A section's page border, from the page edge or the text, on all / the first / all but the first of its pages.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewPageBorders
{
    public FastDocViewPageBorderSide? Top { get; set; }
    public FastDocViewPageBorderSide? Left { get; set; }
    public FastDocViewPageBorderSide? Bottom { get; set; }
    public FastDocViewPageBorderSide? Right { get; set; }
    public bool IsFromPageEdge { get; set; }
    public string Display { get; set; } = "AllPages";
}
