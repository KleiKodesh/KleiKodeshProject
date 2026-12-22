using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.FastDocView;
using global::FastDocView;
using KitveiHakodesh.Search;
using KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// The text of a FastDocView file for a folder index, by block and by note, through FastDocView's public text API
/// (<see cref="WordDocumentIndexing.IndexWithText"/> while indexing; <see cref="WordDocumentText.ReadBlockText"/> /
/// <see cref="WordDocumentText.ReadNoteText"/> for a shown hit's snippet): the text as written - Hebrew marks and
/// quote glyphs kept (the engine normalises for matching itself) - indexed by the same block / note-pane indexes the page opens at.
/// A block's or note's paragraphs (table cells, lines) are joined by one space. The same functions serve indexing and the snippets
/// at search time, so the engine always locates over the very text it indexed.
/// </summary>
public static class UserSpaceFolderIndexFastDocViewText
{
    private const int BlocksPerBatch = 1000;
    private const int NotesPerBatch = 200;

    /// <summary>
    /// Opens an indexed file for its hits' snippets, TOC paths and previews with its FULL FastDocView index, kept as a sidecar in
    /// <paramref name="sidecarDirectory"/> by <see cref="IndexFile"/> (reused as it is; FastDocView rebuilds a stale one).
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

    /// <summary>
    /// Indexes one file into <paramref name="writer"/> as the document <paramref name="enginePath"/>: FastDocView opens it with
    /// its FULL index kept as a sidecar in <paramref name="sidecarDirectory"/> (the folder index's own; a valid one is reused,
    /// a stale one rebuilt) and hands its text DURING that one pass (<see cref="WordDocumentIndexing.IndexWithText"/>: each
    /// part of the file read once). FAST and windowed: each batch of blocks goes straight into the engine
    /// (<see cref="UserSpaceWriter.AddDocumentLines"/>), never the whole document's text at once; notes (their locator needs
    /// the finished index's references) are added at the end. A failure part way removes the partial document again.
    /// </summary>
    public static void IndexFile(UserSpaceWriter writer, string filePath, string enginePath, string stamp, string sidecarDirectory, CancellationToken token)
    {
        Directory.CreateDirectory(sidecarDirectory);
        var policy = new WordIndexPolicy { CacheDirectory = sidecarDirectory, ForcedMode = WordIndexMode.Sidecar };
        writer.BeginDocument(enginePath, stamp, storeText: false);
        bool ended = false;
        try
        {
            var notes = new List<(int Index, string Text)>();
            var lines = new List<UserDocumentLine>();
            // the document's same-section scopes, over every batch in feed order: the body is one section (the heading
            // rule still starts a scope at each heading), each note its own
            var scopes = new DocumentSectionScopes();
            using (IWordWindowedDocument document = WordDocumentIndexing.IndexWithText(filePath, policy, batch =>
            {
                lines.Clear();
                foreach (WordDocumentIndexTextEntry entry in batch.Entries)
                {
                    if (entry.Kind == WordDocumentIndexTextKind.Note) notes.Add((entry.Index, entry.Text));
                    else lines.Add(new UserDocumentLine(entry.Text, UserSpaceFolderIndexLocator.Block(entry.Index), scopes.Next(entry.Text, 0)));
                }
                if (lines.Count > 0) writer.AddDocumentLines(lines);
            }, token))
            {
                // each note its own section, so no phrase runs from the body into a note or from one note into the next
                IReadOnlyList<WordDocumentNoteReference> references = document.NoteReferences;
                lines.Clear();
                foreach ((int index, string text) in notes)
                {
                    if (index >= references.Count) continue;
                    WordDocumentNoteReference reference = references[index];
                    lines.Add(new UserDocumentLine(text,
                        UserSpaceFolderIndexLocator.Note(index, reference.BlockIndex, reference.Kind == WordDocumentNoteKind.Endnote), scopes.Next(text, index + 1)));
                    if (lines.Count >= NotesPerBatch) { writer.AddDocumentLines(lines); lines.Clear(); }
                }
                if (lines.Count > 0) writer.AddDocumentLines(lines);
            }
            writer.EndDocument();
            ended = true;
        }
        finally
        {
            if (!ended)
            {
                // closed and taken out again: a document left open refuses the writer's commit, and a partial one would
                // stand under the file's stamp (never indexed again until it changes)
                try { writer.EndDocument(); } catch (Exception exception) when (exception is SeforimEngineException or InvalidOperationException) { }
                // never hides the error that got here (a read error, a cancel): this one is reported on its own
                try { writer.DeleteDocuments(new[] { enginePath }); }
                catch (Exception exception) { HandledErrorLog.Report($"Folder index: the partial document of {filePath} could not be taken out", exception); }
            }
        }
    }

    /// <summary>The text of one block, as <see cref="IndexFile"/> indexed it ("" when it has none now).</summary>
    public static string ReadBlock(IWordWindowedDocument document, int blockIndex)
        => WordDocumentText.ToIndexLine(WordDocumentText.ReadBlockText(document, blockIndex));

    /// <summary>The texts of blocks <paramref name="from"/> .. <paramref name="from"/> + <paramref name="count"/> - 1 (those the
    /// document has), as <see cref="IndexFile"/> indexed them; a block without text gives "".</summary>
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
                if (entry.Index >= from && entry.Index < end) texts[entry.Index - from] = WordDocumentText.ToIndexLine(entry.Text);
            if (batch.ReachedEnd || batch.Next <= at) break;
            at = batch.Next;
        }
        return texts;
    }

    /// <summary>
    /// The same range of a file no folder index holds: opened, read and closed. A big file's FastDocView index is finished on
    /// the first read and kept in the app's shared sidecar folder, so the next ranges (scrolling) do not scan the file again.
    /// </summary>
    public static (string[] Texts, int BlockCount) ReadUnindexedBlockRange(string filePath, int from, int count, CancellationToken token)
    {
        Directory.CreateDirectory(FastDocViewOpenDocuments.IndexCacheDirectory);
        var policy = new WordIndexPolicy { CacheDirectory = FastDocViewOpenDocuments.IndexCacheDirectory, IndexesOnDemand = false };
        using IWordWindowedDocument document = WordWindowedDocumentOpener.Open(filePath, policy, progress: null, cancellation: token);
        while (!document.IsIndexComplete)
        {
            token.ThrowIfCancellationRequested();
            document.ScanAhead(BlocksPerBatch);
        }
        return (ReadBlockRange(document, from, count), document.KnownBlockCount);
    }

    /// <summary>The text of one note, as <see cref="IndexFile"/> indexed it (read directly, no HTML render), and its mark; null
    /// when the document has no such note now. The mark comes from the note's display render (one note of a shown row).</summary>
    public static (string Text, string Label)? ReadNote(IWordWindowedDocument document, int noteIndex)
    {
        if (noteIndex < 0 || noteIndex >= document.NoteReferences.Count) return null;
        string text = WordDocumentText.ToIndexLine(WordDocumentText.ReadNoteText(document, noteIndex));
        IReadOnlyList<WordDocumentNoteHtml> notes = document.RenderNotesForDisplay(noteIndex, 1);
        return (text, notes.Count == 1 ? notes[0].Label : "");
    }
}
