using global::FastDocView;
using SeforimSearch.Engine;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// The text of a FastDocView file for a folder index, by block and by note, through FastDocView's public text API
/// (<see cref="WordDocumentText.ReadBlocks"/> / <see cref="WordDocumentText.ReadNotes"/>): the text as written - Hebrew marks and
/// quote glyphs kept (the engine normalises for matching itself) - indexed by the same block / note-pane indexes the page opens at.
/// A block's or note's paragraphs (table cells, lines) are joined by one space. The same functions serve indexing and the snippets
/// at search time, so the engine always locates over the very text it indexed.
/// </summary>
public static class UserSpaceFolderIndexFastDocViewText
{
    private const int BlocksPerBatch = 1000;
    private const int NotesPerBatch = 200;

    /// <summary>One indexed text: a block or a note, with its locator (<see cref="UserSpaceFolderIndexLocator"/>).</summary>
    public readonly record struct Entry(long Locator, string Text, long SectionId);

    /// <summary>
    /// Opens a file with its FULL FastDocView index (every block known, not the on-demand open), kept as a sidecar in
    /// <paramref name="sidecarDirectory"/> (the folder index's own, never the shared LRU cache). An existing sidecar for the file as
    /// it is now is reused; FastDocView rebuilds a stale one.
    /// </summary>
    public static IWordWindowedDocument OpenWithKeptIndex(string filePath, string sidecarDirectory, CancellationToken token)
    {
        Directory.CreateDirectory(sidecarDirectory);
        var policy = new WordIndexPolicy { CacheDirectory = sidecarDirectory, ForcedMode = WordIndexMode.Sidecar, IndexesOnDemand = false };
        IWordWindowedDocument document = WordWindowedDocumentOpener.Open(filePath, policy, progress: null, cancellation: token);
        try
        {
            while (!document.IsIndexComplete)
            {
                token.ThrowIfCancellationRequested();
                document.ScanAhead(BlocksPerBatch);
            }
            return document;
        }
        catch
        {
            document.Dispose();
            throw;
        }
    }

    /// <summary>Every non-empty block (section 0), then every non-empty note (each its own section, so no phrase runs from the body
    /// into a note or from one note into the next).</summary>
    public static List<UserDocumentLine> ReadAllLines(IWordWindowedDocument document, CancellationToken token)
    {
        // only final text is indexed: a building index can give provisional field text (OpenWithKeptIndex completes it)
        if (!document.IsIndexComplete) throw new InvalidOperationException("The FastDocView index must be complete before its text is indexed.");
        var lines = new List<UserDocumentLine>();
        for (int from = 0; ;)
        {
            token.ThrowIfCancellationRequested();
            WordDocumentTextBatch batch = WordDocumentText.ReadBlocks(document, from, BlocksPerBatch);
            foreach (WordDocumentEntryText entry in batch.Entries)
            {
                string text = OneLine(entry.Text);
                if (text.Length > 0) lines.Add(new UserDocumentLine(text, UserSpaceFolderIndexLocator.Block(entry.Index), sectionId: 0));
            }
            if (batch.ReachedEnd || batch.Next < 0 || batch.Next <= from) break;
            from = batch.Next;
        }
        IReadOnlyList<WordDocumentNoteReference> references = document.NoteReferences;
        for (int first = 0; first < references.Count; first += NotesPerBatch)
        {
            token.ThrowIfCancellationRequested();
            WordDocumentTextBatch batch = WordDocumentText.ReadNotes(document, first, NotesPerBatch);
            foreach (WordDocumentEntryText entry in batch.Entries)
            {
                string text = OneLine(entry.Text);
                if (text.Length == 0 || entry.Index >= references.Count) continue;
                WordDocumentNoteReference reference = references[entry.Index];
                long locator = UserSpaceFolderIndexLocator.Note(entry.Index, reference.BlockIndex, reference.Kind == WordDocumentNoteKind.Endnote);
                lines.Add(new UserDocumentLine(text, locator, sectionId: entry.Index + 1));
            }
        }
        return lines;
    }

    /// <summary>The text of one block, as <see cref="ReadAllLines"/> indexed it ("" when it has none now).</summary>
    public static string ReadBlock(IWordWindowedDocument document, int blockIndex)
    {
        WordDocumentTextBatch batch = WordDocumentText.ReadBlocks(document, blockIndex, 1);
        return batch.Entries.Count == 1 && batch.Entries[0].Index == blockIndex ? OneLine(batch.Entries[0].Text) : "";
    }

    /// <summary>The texts of blocks <paramref name="from"/> .. <paramref name="from"/> + <paramref name="count"/> - 1 (those the
    /// document has), as <see cref="ReadAllLines"/> indexed them; a block without text gives "".</summary>
    public static string[] ReadBlockRange(IWordWindowedDocument document, int from, int count)
    {
        from = Math.Max(0, from);
        int end = Math.Min(document.KnownBlockCount, from + Math.Max(0, count));
        if (end <= from) return [];
        var texts = new string[end - from];
        Array.Fill(texts, "");
        for (int at = from; at < end;)
        {
            WordDocumentTextBatch batch = WordDocumentText.ReadBlocks(document, at, end - at);
            foreach (WordDocumentEntryText entry in batch.Entries)
                if (entry.Index >= from && entry.Index < end) texts[entry.Index - from] = OneLine(entry.Text);
            if (batch.ReachedEnd || batch.Next <= at) break;
            at = batch.Next;
        }
        return texts;
    }

    /// <summary>The text and mark of one note, as <see cref="ReadAllLines"/> indexed it; null when the document has no such note now.</summary>
    public static (string Text, string Label)? ReadNote(IWordWindowedDocument document, int noteIndex)
    {
        IReadOnlyList<WordDocumentNoteHtml> notes = document.RenderNotesForDisplay(noteIndex, 1);
        return notes.Count == 1 ? (OneLine(WordDocumentText.NoteText(notes[0])), notes[0].Label) : null;
    }

    /// <summary>A block's / note's paragraphs (line-break separated) as one line: each trimmed, empty ones dropped, joined by one space.</summary>
    private static string OneLine(string text)
    {
        if (text.IndexOf('\n') < 0) return text.Trim();
        return string.Join(" ", text.Split('\n').Select(p => p.Trim()).Where(p => p.Length > 0));
    }
}
