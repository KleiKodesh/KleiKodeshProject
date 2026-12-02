namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// The locator a folder index keeps per engine line (the engine stores it and hands it back with each hit):
/// <list type="bullet">
/// <item>FastDocView body text: the block index the FastDocView page opens at.</item>
/// <item>FastDocView footnote / endnote: bit 62 set, bit 61 = endnote, bits 31-60 = the note's index among the document's notes
/// (body order: <c>NoteReferences</c>, the notes pane's rows), bits 0-30 = the block that refers to it (where the page opens).</item>
/// <item>PDF: the page number, 1-based (the document's lines are stored, so no FastDocView read is involved).</item>
/// </list>
/// A hit opens without reading the file: block, note and kind are all in the number.
/// </summary>
public static class UserSpaceFolderIndexLocator
{
    private const long NoteBit = 1L << 62;
    private const long EndnoteBit = 1L << 61;
    private const int NoteShift = 31;
    private const long BlockMask = (1L << NoteShift) - 1;
    private const long NoteMask = (1L << 30) - 1;

    public static long Block(int blockIndex) => blockIndex;

    public static long Note(int noteIndex, int referringBlock, bool isEndnote) =>
        NoteBit | (isEndnote ? EndnoteBit : 0) | (((long)noteIndex & NoteMask) << NoteShift) | ((long)referringBlock & BlockMask);

    public static long PdfPage(int pageNumber) => pageNumber;

    /// <summary>The block (or page) the hit opens at, the note's index (-1 for body text / a page) and whether it is an endnote.</summary>
    public static (int Block, int NoteIndex, bool IsEndnote) Decode(long locator) =>
        (locator & NoteBit) == 0
            ? ((int)locator, -1, false)
            : ((int)(locator & BlockMask), (int)((locator >> NoteShift) & NoteMask), (locator & EndnoteBit) != 0);
}
