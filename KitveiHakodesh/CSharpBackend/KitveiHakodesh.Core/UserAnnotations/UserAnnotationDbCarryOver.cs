using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using Microsoft.Data.Sqlite;

namespace KitveiHakodesh.Core.UserAnnotations;

/// <summary>
/// The user's highlights, notes, bookmarks and editions live in <c>Settings\user_settings.db</c>
/// NEXT TO the seforim database (<see cref="UserAnnotationStore.DeriveDatabasePath"/>), so
/// switching libraries would leave them behind in the old folder. On a switch the old file's
/// rows are MERGED into the new library's file: rows the new file lacks are added, rows it
/// already has are left alone. Destination rows are never changed or deleted.
///
/// BOOK/LINE IDS DIFFER BETWEEN LIBRARIES. Otzaria, Zayit and our own download are generated
/// separately (and Otzaria's own ids move between releases), so a bookId/lineId from the old
/// library is translated through both seforim.db files: book by its title (unique in both),
/// line by its lineIndex in that book. A row that cannot be translated is skipped and counted.
/// Notes-book (virtual) ids are decoded to their source book/line, translated, re-encoded. Rows on an extra library's
/// books are copied as they are.
///
/// Beside Otzaria's library the notes are in Otzaria's own file (<see cref="OtzariaPersonalNotes"/>): they are copied from
/// there too, and one that Otzaria's file of the NEW library already has is not copied beside it. Otzaria's file does not keep
/// our offsets, so a note from there is known by its line, text and words (<see cref="IsThere"/>).
/// </summary>
public static class UserAnnotationDbCarryOver
{
    /// <summary>Per table: rows added, rows the destination already had, rows whose book/line
    /// could not be found in the new library.</summary>
    public readonly record struct TableCount(string Table, int Merged, int AlreadyThere, int Unmatched);

    public sealed record Result(string Source, string Destination, IReadOnlyList<TableCount> Tables)
    {
        /// <summary>False = one of the two libraries could not be opened, so nothing could be translated.</summary>
        public bool LibrariesRead { get; init; }

        public override string ToString()
        {
            var parts = new List<string>(Tables.Count);
            foreach (var t in Tables)
                parts.Add($"{t.Table}: {t.Merged} merged, {t.AlreadyThere} already there, {t.Unmatched} unmatched");
            return string.Join("; ", parts);
        }
    }

    /// <summary>Merges the previous library's user database into the new library's (creating
    /// it when missing). Null when there is nothing to do (no source file, same file). Throws on
    /// an IO/SQLite failure; the merge is one transaction, so a failure adds nothing. Only when Otzaria's notes file cannot be
    /// read, all the rest is merged before it throws.</summary>
    public static Result? MergeInto(string? previousSeforimDbPath, string? newSeforimDbPath) =>
        MergeInto(previousSeforimDbPath, newSeforimDbPath, OtzariaPersonalNotes.Locate);

    internal static Result? MergeInto(string? previousSeforimDbPath, string? newSeforimDbPath, Func<string, OtzariaPersonalNotes?> otzariaNotesOf)
    {
        if (string.IsNullOrWhiteSpace(previousSeforimDbPath) || string.IsNullOrWhiteSpace(newSeforimDbPath)) return null;

        string source = UserAnnotationStore.DeriveDatabasePath(previousSeforimDbPath!);
        string destination = UserAnnotationStore.DeriveDatabasePath(newSeforimDbPath!);
        if (string.Equals(Path.GetFullPath(source), Path.GetFullPath(destination), StringComparison.OrdinalIgnoreCase)) return null;
        var fromOtzaria = otzariaNotesOf(previousSeforimDbPath!);
        if (!File.Exists(source))
        {
            if (fromOtzaria is null) return null;
            new UserAnnotationStore(source).EnsureCreated(); // nothing of ours there yet, but Otzaria's notes are
        }

        new UserAnnotationStore(destination).EnsureCreated();

        using var ids = new LibraryIdMap(previousSeforimDbPath!, newSeforimDbPath!);
        using var session = new UserAnnotationCarryOverSession(destination, source);
        var sourceTables = session.SourceTableNames;
        Exception? unread = null;
        var notesThere = NotesInOtzariasFile(Placed(otzariaNotesOf(newSeforimDbPath!)), ids);
        var notes = sourceTables.Contains("user_notes") ? MergeNotes(session, ids, notesThere) : new TableCount("user_notes", 0, 0, 0);
        notes = MergeOtzariasNotes(session, ids, notesThere, Placed(fromOtzaria), notes);
        var tables = new List<TableCount>(4)
        {
            sourceTables.Contains("user_highlights") ? MergeHighlights(session, ids) : new TableCount("user_highlights", 0, 0, 0),
            notes,
            sourceTables.Contains("user_bookmarks") ? MergeBookmarks(session, ids) : new TableCount("user_bookmarks", 0, 0, 0),
            sourceTables.Contains("user_editions") ? MergeEditions(session, ids) : new TableCount("user_editions", 0, 0, 0),
        };
        session.Commit();
        if (unread is not null) throw new IOException("Otzaria's notes could not be read; the rest was copied", unread);
        return new Result(source, destination, tables) { LibrariesRead = ids.IsReadable };

        List<(string Title, long LineIndex, UserNote Note)> Placed(OtzariaPersonalNotes? file)
        {
            try { return file?.ReadPlacedNotes() ?? new(); }
            catch (SqliteException ex) { unread = ex; return new(); }
        }
    }

    private static TableCount MergeHighlights(UserAnnotationCarryOverSession db, LibraryIdMap ids)
    {
        int merged = 0, there = 0, unmatched = 0;
        foreach (var row in db.SourceHighlights())
        {
            if (!ids.TryMapLine(Long(row[0]), Long(row[1]), out long book, out long line)) { unmatched++; continue; }
            // Same range on the same line = already there (the destination's colour wins).
            if (db.HighlightExists(book, line, row[2], row[3])) { there++; continue; }
            db.InsertHighlight(book, line, row);
            merged++;
        }
        return new TableCount("user_highlights", merged, there, unmatched);
    }

    /// <summary>The notes Otzaria's file of the new library shows there already, by their place, text and words.</summary>
    private static HashSet<(long Book, long Line, string Text, string Words)> NotesInOtzariasFile(
        List<(string Title, long LineIndex, UserNote Note)> notes, LibraryIdMap ids)
    {
        var there = new HashSet<(long, long, string, string)>();
        foreach (var (title, index, note) in notes)
            if (ids.TryMapPlace(title, index, out long book, out long line)) there.Add((book, line, note.Note, OtzariaPersonalNotes.AnchorOf(note.Quote)));
        return there;
    }

    /// <summary>The note is in the new library already: in Otzaria's file, or in ours with the same text at the same place.
    /// Offsets 0..0 (a note that came from Otzaria's file) say no place: then the words it is on decide.</summary>
    private static bool IsThere(UserAnnotationCarryOverSession db, HashSet<(long Book, long Line, string Text, string Words)> notesThere,
        long book, long line, object?[] row)
    {
        string words = OtzariaPersonalNotes.AnchorOf(row[5] as string);
        if (notesThere.Contains((book, line, row[4] as string ?? "", words))) return true;
        var (start, end) = (Long(row[2]), Long(row[3]));
        foreach (var other in db.NotesAt(book, line, row[4]))
        {
            var (otherStart, otherEnd) = (Long(other[0]), Long(other[1]));
            if (otherStart == start && otherEnd == end && end > 0) return true;
            if ((end == 0 || otherEnd == 0) && OtzariaPersonalNotes.AnchorOf(other[2] as string) == words) return true;
        }
        return false;
    }

    private static TableCount MergeOtzariasNotes(UserAnnotationCarryOverSession db, LibraryIdMap ids,
        HashSet<(long Book, long Line, string Text, string Words)> notesThere, List<(string Title, long LineIndex, UserNote Note)> from, TableCount ours)
    {
        var (_, merged, there, unmatched) = ours;
        foreach (var (title, index, note) in from)
        {
            if (!ids.TryMapPlace(title, index, out long book, out long line)) { unmatched++; continue; }
            var row = new object?[] { book, line, note.StartOffset, note.EndOffset, note.Note, note.Quote, note.CreatedAt, note.UpdatedAt };
            if (IsThere(db, notesThere, book, line, row)) { there++; continue; }
            db.InsertNote(book, line, row);
            merged++;
        }
        return new TableCount(ours.Table, merged, there, unmatched);
    }

    private static TableCount MergeNotes(UserAnnotationCarryOverSession db, LibraryIdMap ids,
        HashSet<(long Book, long Line, string Text, string Words)> notesThere)
    {
        int merged = 0, there = 0, unmatched = 0;
        foreach (var row in db.SourceNotes())
        {
            if (!ids.TryMapLine(Long(row[0]), Long(row[1]), out long book, out long line)) { unmatched++; continue; }
            if (IsThere(db, notesThere, book, line, row)) { there++; continue; }
            db.InsertNote(book, line, row);
            merged++;
        }
        return new TableCount("user_notes", merged, there, unmatched);
    }

    private static TableCount MergeBookmarks(UserAnnotationCarryOverSession db, LibraryIdMap ids)
    {
        int merged = 0, there = 0, unmatched = 0;
        foreach (var row in db.SourceBookmarks())
        {
            string owner = (string)row[0]!;
            object? lineId = row[2];
            // A library book's owner is its id as text; anything else ('pdf:<path>') is library-independent.
            if (long.TryParse(owner, NumberStyles.None, CultureInfo.InvariantCulture, out long srcBook)
                && !LibraryIdMap.IsOfExtraLibrary(srcBook))
            {
                if (!ids.TryMapLineByIndex(srcBook, Long(row[3]), out long book, out long line)) { unmatched++; continue; }
                owner = book.ToString(CultureInfo.InvariantCulture);
                lineId = line;
            }
            if (db.BookmarkExists(owner, row[1])) { there++; continue; }
            db.InsertBookmark(owner, lineId, row);
            merged++;
        }
        return new TableCount("user_bookmarks", merged, there, unmatched);
    }

    private static TableCount MergeEditions(UserAnnotationCarryOverSession db, LibraryIdMap ids)
    {
        int merged = 0, there = 0, unmatched = 0;
        foreach (var row in db.SourceEditions())
        {
            if (!ids.TryMapBook(Long(row[0]), out long book)) { unmatched++; continue; }
            // Same identity as UserEditionStore.Add: book + kind + file path / HebrewBooks id.
            if (db.EditionExists(book, row)) { there++; continue; }
            db.InsertEdition(book, row);
            merged++;
        }
        return new TableCount("user_editions", merged, there, unmatched);
    }

    private static long Long(object? v) => Convert.ToInt64(v, CultureInfo.InvariantCulture);
}
