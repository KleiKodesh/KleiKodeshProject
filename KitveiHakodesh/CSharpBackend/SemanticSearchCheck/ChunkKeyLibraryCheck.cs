using KitveiHakodesh.Semantic.ChunkKeys;

/// <summary>The real seforim.db, read book by book through the app's corpus (<c>SemanticRowsOfBook</c>: the rows the
/// full-text build hands <c>BookChunkKeys</c>).</summary>
internal static class ChunkKeyLibraryCheck
{
    public static int Run(string db, string refExe, string storePath)
    {
        using var corpus = new KitveiHakodesh.Core.SeforimDbFullTextSearch.SeforimDbFtsCorpus(db);
        var books = new List<long>();
        foreach (var (block, _) in corpus.BlocksInResultOrder())
            if (!KitveiHakodesh.Core.SeforimDb.SeforimDbNoteIds.TryDecodeBook(block, out _)) books.Add(block);
        IReadOnlyList<ChunkKeyRow> Rows(long book) =>
            (corpus.SemanticRowsOfBook(book) ?? []).Select(r => new ChunkKeyRow(r.LineId, r.Content,
                r.Notes.Select(n => new ChunkKeyNote(n.LineIndex, n.CharPos, n.HasMarker, n.Body)).ToList())).ToList();
        var info = new FileInfo(db);
        return ChunkKeyParityCheck.RunLibrary(new ChunkKeyParityCheck.Library(books, Rows), refExe, storePath,
            $"{info.Length}:{info.LastWriteTimeUtc.Ticks}");
    }
}
