using System;
using System.Collections.Generic;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodesh.Core.UserAnnotations;

/// <summary>
/// Translates a book/line id of one seforim library into the id of the same book/line in
/// another. Libraries (Otzaria, Zayit, our download, and Otzaria across releases) assign ids
/// independently, so the stable key is the book TITLE (must be unique in both libraries) plus
/// the line's lineIndex within the book. Either database missing or unreadable = nothing maps.
/// Notes-book (virtual) ids are decoded, translated by their source book/line, re-encoded.
/// </summary>
internal sealed class LibraryIdMap : IDisposable
{
    private readonly SeforimDbQueries.ReadSession? _from;
    private readonly SeforimDbQueries.ReadSession? _to;
    private readonly Dictionary<long, long?> _books = new();

    public LibraryIdMap(string fromSeforimDbPath, string toSeforimDbPath)
    {
        _from = SeforimDbQueries.ReadSession.TryOpenProbe(fromSeforimDbPath);
        _to = SeforimDbQueries.ReadSession.TryOpenProbe(toSeforimDbPath);
    }

    public bool TryMapBook(long fromBook, out long toBook)
    {
        toBook = 0;
        bool notesBook = SeforimDbNoteIds.TryDecodeBook(fromBook, out long real);
        if (!notesBook) real = fromBook;
        if (MapRealBook(real) is not long mapped) return false;
        toBook = notesBook ? SeforimDbNoteIds.EncodeBook(mapped) : mapped;
        return true;
    }

    /// <summary>Line by its id: looks up the line's lineIndex in the old library.</summary>
    public bool TryMapLine(long fromBook, long fromLine, out long toBook, out long toLine)
    {
        toBook = toLine = 0;
        if (!TryMapBook(fromBook, out toBook)) return false;
        bool note = SeforimDbNoteIds.TryDecodeLine(fromLine, out long realLine, out int noteIndex);
        if (!note) realLine = fromLine;
        long realBook = SeforimDbNoteIds.SourceBookOf(fromBook);
        long realToBook = SeforimDbNoteIds.SourceBookOf(toBook);

        if (_from?.ReadLineIndexOfLine(realLine, realBook) is not long index) return false;
        if (_to?.ReadLineIdAtIndex(realToBook, index) is not long mapped) return false;
        toLine = note ? SeforimDbNoteIds.EncodeLine(mapped, noteIndex) : mapped;
        return true;
    }

    /// <summary>Line by its lineIndex (bookmarks store it): only the book needs translating.</summary>
    public bool TryMapLineByIndex(long fromBook, long lineIndex, out long toBook, out long toLine)
    {
        toLine = 0;
        if (!TryMapBook(fromBook, out toBook)) return false;
        if (SeforimDbNoteIds.IsVirtual(toBook)) return false;   // bookmarks are on real books
        if (_to?.ReadLineIdAtIndex(toBook, lineIndex) is not long mapped) return false;
        toLine = mapped;
        return true;
    }

    private long? MapRealBook(long fromBook)
    {
        if (_books.TryGetValue(fromBook, out var cached)) return cached;
        long? result = null;
        if (_from is not null && _to is not null && _from.ReadBookTitleById(fromBook) is string title
            && _from.ReadBookCountByTitle(title) == 1 && _to.ReadBookCountByTitle(title) == 1)
            result = _to.ReadBookIdByTitle(title);
        _books[fromBook] = result;
        return result;
    }

    public void Dispose()
    {
        _from?.Dispose();
        _to?.Dispose();
    }
}
