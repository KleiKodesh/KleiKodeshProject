using System;
using System.Collections.Generic;
using KitveiHakodesh.Core.SeforimDb;
using Microsoft.Data.Sqlite;

namespace KitveiHakodesh.Core.UserAnnotations;

/// <summary>
/// Translates a book/line id of one seforim library into the id of the same book/line in
/// another. Libraries (Otzaria, Zayit, our download, and Otzaria across releases) assign ids
/// independently, so the stable key is the book TITLE (must be unique in both libraries) plus
/// the line's lineIndex within the book. Either database missing or unreadable = nothing maps.
/// Notes-book (virtual) ids are decoded, translated by their source book/line, re-encoded.
/// Ids of an extra library's books (<see cref="SeforimDbLibraryId"/>) are of its own slot, whichever main library is in
/// use: they stay as they are.
/// </summary>
internal sealed class LibraryIdMap : IDisposable
{
    private readonly SeforimDbQueries.ReadSession? _from;
    private readonly SeforimDbQueries.ReadSession? _to;
    private readonly Dictionary<long, long?> _books = new();
    private readonly Dictionary<string, long?> _titles = new(StringComparer.Ordinal);

    public LibraryIdMap(string fromSeforimDbPath, string toSeforimDbPath)
    {
        _from = SeforimDbQueries.ReadSession.TryOpenProbe(fromSeforimDbPath);
        _to = SeforimDbQueries.ReadSession.TryOpenProbe(toSeforimDbPath);
    }

    /// <summary>Both libraries can be read: what was not mapped is really not there. Opening alone does not tell: SQLite reads
    /// the file only at the first query.</summary>
    public bool IsReadable => CanRead(_from) && CanRead(_to);

    private static bool CanRead(SeforimDbQueries.ReadSession? library)
    {
        try { return library?.ReadBookCountByTitle("") is not null; }
        catch (SqliteException) { return false; }
    }

    public static bool IsOfExtraLibrary(long book) => SeforimDbNoteIds.SourceBookOf(book) >= SeforimDbLibraryId.SmallIdBand;

    /// <summary>A line of the new library, by its book's title (unique there) and its lineIndex.</summary>
    public bool TryMapPlace(string title, long lineIndex, out long toBook, out long toLine)
    {
        toBook = toLine = 0;
        if (!_titles.TryGetValue(title, out long? book))
            _titles[title] = book = _to?.ReadBookCountByTitle(title) == 1 ? _to.ReadBookIdByTitle(title) : null;
        if (book is not long mapped || _to?.ReadLineIdAtIndex(mapped, lineIndex) is not long line) return false;
        (toBook, toLine) = (mapped, line);
        return true;
    }

    public bool TryMapBook(long fromBook, out long toBook)
    {
        toBook = fromBook;
        if (IsOfExtraLibrary(fromBook)) return true;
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
        toLine = fromLine;
        if (IsOfExtraLibrary(fromBook)) return true;
        toLine = 0;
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
