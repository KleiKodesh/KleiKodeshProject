using System;
using System.Collections.Generic;
using System.IO;

namespace KitveiHakodesh.Core.UserAnnotations
{
    /// <summary>
    /// The user's own annotations - highlights, notes and bookmarks - as a few plain commands.
    /// SQL text is in <see cref="UserAnnotationSqlStrings"/>, the calls in <see cref="UserAnnotationQueries"/>.
    ///
    /// NAME MISMATCH, deliberate: the file on disk is "user_settings.db" but this holds user
    /// CONTENT, not preferences - those live in the registry, see AppSettingsRegistry. The
    /// filename is frozen because existing installs hold real highlights under it and renaming
    /// it would orphan them. Do NOT "fix" the file name to match the class.
    /// </summary>
    public sealed class UserAnnotationStore
    {
        private readonly string _databasePath;
        private readonly UserAnnotationQueries _queries;
        private readonly object _createLock = new();
        private bool _created;

        /// <summary>
        /// Where the annotations live, given the seforim library path:
        /// <c>{libraryFolder}\Settings\user_settings.db</c>. Sitting beside the library means
        /// annotations follow it when the user points the app at a different one.
        /// </summary>
        public static string DeriveDatabasePath(string seforimDbPath)
        {
            if (string.IsNullOrWhiteSpace(seforimDbPath))
                throw new ArgumentException("seforimDbPath is required", nameof(seforimDbPath));

            string folder = Path.GetDirectoryName(seforimDbPath)
                ?? throw new ArgumentException("seforimDbPath has no directory", nameof(seforimDbPath));

            return Path.Combine(folder, "Settings", "user_settings.db");
        }

        public UserAnnotationStore(string databasePath)
        {
            if (string.IsNullOrWhiteSpace(databasePath))
                throw new ArgumentException("databasePath is required", nameof(databasePath));

            _databasePath = databasePath;
            _queries = new UserAnnotationQueries(databasePath);
        }

        public string DatabasePath => _databasePath;

        /// <summary>
        /// Creates the folder and schema if they are not there yet (once per instance; the lock
        /// keeps two concurrent calls from racing on a cold database). WAL is a persistent
        /// property of the file, so it applies to every later connection, from any process.
        /// </summary>
        public void EnsureCreated()
        {
            if (_created) return;
            lock (_createLock)
            {
                if (_created) return;
                Directory.CreateDirectory(Path.GetDirectoryName(_databasePath)!);
                _queries.CreateSchema();
                _created = true;
            }
        }

        /// <summary>The highlights of the given books, by line then start.</summary>
        public UserHighlightList GetHighlights(List<long> bookIds)
        {
            EnsureCreated();
            return new UserHighlightList { Highlights = _queries.ReadHighlights(bookIds ?? new()) };
        }

        /// <summary>The highlights on the given lines of the given books (line ids are global).</summary>
        public UserHighlightList GetHighlightsForLines(List<long> bookIds, List<long> lineIds)
        {
            EnsureCreated();
            return new UserHighlightList { Highlights = _queries.ReadHighlightsForLines(bookIds ?? new(), lineIds ?? new()) };
        }

        /// <summary>The notes and the highlights on the given lines of the given books, read together.</summary>
        public (List<UserNote> Notes, List<UserHighlight> Highlights) GetNotesAndHighlightsForLines(List<long> bookIds, List<long> lineIds)
        {
            EnsureCreated();
            return _queries.ReadNotesAndHighlightsForLines(bookIds ?? new(), lineIds ?? new());
        }

        /// <summary>The notes and highlights on the given lines, whatever their books.</summary>
        public (List<UserNote> Notes, List<UserHighlight> Highlights) GetNotesAndHighlightsOfLines(List<long> lineIds)
        {
            EnsureCreated();
            return _queries.ReadNotesAndHighlightsOfLines(lineIds ?? new());
        }

        /// <summary>Applies highlight edits in ONE transaction: all or none. Per edit, the new id
        /// of an insert, 0 otherwise.</summary>
        public List<long> ApplyHighlightEdits(List<UserHighlightEdit> edits)
        {
            EnsureCreated();
            return _queries.WriteHighlightEdits(edits ?? new());
        }

        /// <summary>The notes on the given lines of the given books (line ids are global).</summary>
        public UserNoteList GetNotes(List<long> bookIds, List<long> lineIds)
        {
            EnsureCreated();
            return new UserNoteList { Notes = _queries.ReadNotes(bookIds ?? new(), lineIds ?? new()) };
        }

        /// <summary>Every note of one book, in reading order (the side bar notes tab).</summary>
        public UserNoteList GetBookNotes(long bookId)
        {
            EnsureCreated();
            return new UserNoteList { Notes = _queries.ReadNotesOfBook(bookId) };
        }

        /// <summary>A new, empty note on a range of a line; returns it with its id and times.</summary>
        public UserNote AddNote(long bookId, long lineId, long startOffset, long endOffset, string quote)
        {
            EnsureCreated();
            long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var note = new UserNote
            {
                BookId = bookId, LineId = lineId, StartOffset = startOffset, EndOffset = endOffset,
                Note = "", Quote = quote ?? "", CreatedAt = now, UpdatedAt = now,
            };
            note.Id = _queries.InsertNote(note);
            return note;
        }

        /// <summary>Replaces a note's text; returns its new update time.</summary>
        public long UpdateNoteText(long id, string text)
        {
            EnsureCreated();
            long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            _queries.UpdateNoteText(id, text ?? "", now);
            return now;
        }

        public void DeleteNote(long id)
        {
            EnsureCreated();
            _queries.DeleteNote(id);
        }

        /// <summary>The bookmarks of one owner (a book id as text, or "pdf:&lt;path&gt;").</summary>
        public UserBookmarkList GetBookmarks(string owner)
        {
            EnsureCreated();
            return new UserBookmarkList { Bookmarks = _queries.ReadBookmarks(owner ?? "") };
        }

        /// <summary>Deletes and adds/replaces bookmarks of one owner in ONE transaction.</summary>
        public void ApplyBookmarkEdits(string owner, List<long> deleteIds, List<UserBookmark> upserts)
        {
            EnsureCreated();
            _queries.WriteBookmarkEdits(owner ?? "", deleteIds ?? new(), upserts ?? new());
        }

        /// <summary>What the user has on the books of one extra library (slot): shown before it is removed.</summary>
        public UserDataCounts CountOfLibrarySlot(int slot)
        {
            EnsureCreated();
            _queries.CreateEditionsSchema();   // the editions table is made on first use elsewhere; the counts and deletes read it
            var (lo, hi) = SlotRange(slot);
            var c = _queries.CountInBookRange(lo, hi);
            return new UserDataCounts { Highlights = c.Highlights, Notes = c.Notes, Bookmarks = c.Bookmarks, Editions = c.Editions };
        }

        /// <summary>Deletes the user's highlights, notes, bookmarks and editions on the books of one extra library.</summary>
        public void DeleteOfLibrarySlot(int slot)
        {
            EnsureCreated();
            _queries.CreateEditionsSchema();   // the editions table is made on first use elsewhere; the counts and deletes read it
            var (lo, hi) = SlotRange(slot);
            _queries.DeleteInBookRange(lo, hi);
        }

        /// <summary>Deletes ALL the user's highlights, notes, bookmarks and added editions (every library, the main one too).</summary>
        public void DeleteAll()
        {
            EnsureCreated();
            _queries.CreateEditionsSchema();
            _queries.DeleteAllUserData();
        }

        private static (long Lo, long Hi) SlotRange(int slot)
        {
            if (slot < 1) throw new ArgumentOutOfRangeException(nameof(slot), "Only extra libraries (slot 1 and up) have a range of their own.");
            long lo = (long)slot * SeforimDb.SeforimDbLibraryId.SmallIdBand;
            return (lo, lo + SeforimDb.SeforimDbLibraryId.SmallIdBand - 1);
        }
    }
}
