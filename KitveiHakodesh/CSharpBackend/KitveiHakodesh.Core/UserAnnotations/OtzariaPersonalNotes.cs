using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodesh.Core.UserAnnotations
{
    /// <summary>
    /// Otzaria's own personal notes file (personal_notes.db), used as the notes store when the
    /// library is Otzaria's: a note written in either app shows in both (issue #412).
    /// THINKING only: SQL in <see cref="OtzariaPersonalNotesSqlStrings"/>, calls in
    /// <see cref="OtzariaPersonalNotesQueries"/>; seforim.db is read through its ReadSession.
    ///
    /// Otzaria's contract (otzaria lib/personal_notes, read 2026-12-10):
    /// - book_id of a main-library book = its title (personalNotesBookKeyFor); line_number = the
    ///   1-based place of the line in lineIndex order (splitBookContentIntoLines over the lines
    ///   joined in lineIndex order) = lineIndex + 1 while lineIndex runs from 0 with no gaps and
    ///   no line holds a newline. Otzaria re-finds a note by its words within 5 lines on load,
    ///   which also covers a small shift.
    /// - A word note: anchor_text = the selected words, display_title = the same words, status
    ///   'located'. Otzaria normalizes anchor_text itself; a note whose words are not in its line
    ///   is marked 'missing' by Otzaria (the user places it again there).
    /// - content/content_plain = the text, content_format 'plain', tags '[]', content_search ''
    ///   (Otzaria computes it at search time), times = local ISO-8601 with microseconds.
    /// - Otzaria opens the file in WAL with a 5 s busy timeout and reads notes again on each
    ///   load, so a row we write shows there on its next load of that book.
    ///
    /// Our side: a note's id is <see cref="IdBase"/> + its rowid (the frontend needs a number;
    /// Otzaria's id is text). Our offsets are not stored there: a note read back has offsets
    /// 0..0 and is placed by its quote (frontend noteReanchor.ts), on its whole line when the
    /// quote is not found. Whole-book, PDF and 'missing' notes have no line and are not shown.
    /// The file is never created by us: no file, no Otzaria notes.
    /// </summary>
    public sealed class OtzariaPersonalNotes
    {
        /// <summary>Ids of Otzaria notes as our frontend sees them: above every id of user_notes,
        /// below 2^53 (a JavaScript number holds it exactly).</summary>
        public const long IdBase = 1L << 50;

        public const string FileName = "personal_notes.db";

        private readonly OtzariaPersonalNotesQueries _queries;
        private readonly string _seforimDbPath;

        public OtzariaPersonalNotes(string notesPath, string seforimDbPath)
        {
            NotesPath = notesPath;
            _seforimDbPath = seforimDbPath;
            _queries = new OtzariaPersonalNotesQueries(notesPath);
        }

        public string NotesPath { get; }

        /// <summary>
        /// Otzaria's notes file for this library, or null when the library is not Otzaria's or
        /// the file is not there. Otzaria keeps it in "databases" beside its library folder
        /// (getDatabasesPath, core/app_paths.dart: dirname(libraryPath)\databases, or
        /// dataRoot\databases, and the default library is dataRoot\books - the same folder); the
        /// library folder holds seforim.db or the folder that does. A custom databases folder
        /// chosen in Otzaria's settings is not found (its settings are a Hive file).
        /// A file an older Otzaria wrote gets the columns the current Otzaria adds whenever it opens the
        /// file (_migrateSchema, personal_notes_database.dart); if that fails it is not used (reported to
        /// the page console) and the notes stay in our own file.
        /// </summary>
        public static OtzariaPersonalNotes? Locate(string? seforimDbPath)
        {
            if (string.IsNullOrWhiteSpace(seforimDbPath) || !SemanticSearch.SemanticSearchLibrary.IsOtzariaLibrary(seforimDbPath!))
                return null;
            string? libraryFolder = Path.GetDirectoryName(Path.GetFullPath(seforimDbPath!));
            for (int up = 0; up < 2 && libraryFolder != null; up++)
            {
                string? parent = Path.GetDirectoryName(libraryFolder);
                if (parent == null) break;
                string candidate = Path.Combine(parent, "databases", FileName);
                if (File.Exists(candidate))
                {
                    var notes = new OtzariaPersonalNotes(candidate, seforimDbPath!);
                    return notes.AddOtzariasNewerColumns() ? notes : null;
                }
                libraryFolder = parent;
            }
            return null;
        }

        /// <summary>
        /// An older Otzaria's file gets the columns the current Otzaria adds whenever it opens one (the same
        /// ALTER TABLE ADD COLUMN, names and types: <see cref="OtzariaPersonalNotesSqlStrings.ColumnsOtzariaAdds"/>),
        /// so our reads and writes work on it. False when that fails (reported to the page console).
        /// </summary>
        private bool AddOtzariasNewerColumns()
        {
            try
            {
                _queries.AddMissingNoteColumns(OtzariaPersonalNotesSqlStrings.ColumnsOtzariaAdds);
                return true;
            }
            catch (Exception ex)
            {
                HandledErrorLog.Report($"OtzariaPersonalNotes.Locate: adding Otzaria's newer columns to {NotesPath}", ex);
                return false;
            }
        }

        /// <summary>A book whose notes live in Otzaria's file: a real book of the main library
        /// (not an extra library's, not a notes book).</summary>
        public static bool Holds(long bookId) =>
            bookId > 0 && bookId < SeforimDbLibraryId.SmallIdBand && !SeforimDbNoteIds.IsVirtual(bookId);

        public static bool IsOtzariaNoteId(long id) => id >= IdBase;

        // -- Reads ---------------------------------------------------------------------------

        /// <summary>The notes on the given lines, whatever their books (lines of books that are
        /// not <see cref="Holds"/> have none here).</summary>
        public List<UserNote> ReadNotesOfLines(IReadOnlyList<long> lineIds)
        {
            var result = new List<UserNote>();
            var real = lineIds.Where(id => id > 0 && !SeforimDbNoteIds.IsVirtual(id)).Distinct().ToList();
            if (real.Count == 0) return result;
            using var library = SeforimDbQueries.ReadSession.TryOpenProbe(_seforimDbPath);
            if (library is null) return result;
            var byBook = new Dictionary<long, Dictionary<long, long>>();   // book -> lineIndex -> lineId
            foreach (var (lineId, book, index) in library.ReadLinePlaces(real))
            {
                if (!Holds(book)) continue;
                if (!byBook.TryGetValue(book, out var byIndex)) byBook[book] = byIndex = new();
                byIndex[index] = lineId;
            }
            foreach (var pair in byBook)
            {
                if (library.ReadBookTitleById(pair.Key) is not string title) continue;
                var byIndex = pair.Value;
                foreach (var row in _queries.ReadNotesOfBookLines(title, byIndex.Keys.Min() + 1, byIndex.Keys.Max() + 1))
                    if (byIndex.TryGetValue(row.LineNumber - 1, out long lineId)) result.Add(ToNote(row, pair.Key, lineId));
            }
            return result;
        }

        /// <summary>Every placed note of one book, in reading order (the notes tab).</summary>
        public List<UserNote> ReadNotesOfBook(long bookId)
        {
            var result = new List<UserNote>();
            if (!Holds(bookId)) return result;
            using var library = SeforimDbQueries.ReadSession.TryOpenProbe(_seforimDbPath);
            if (library is null || library.ReadBookTitleById(bookId) is not string title) return result;
            foreach (var row in _queries.ReadNotesOfBookLines(title, 1, long.MaxValue))
                if (library.ReadLineIdAtIndex(bookId, row.LineNumber - 1) is long lineId) result.Add(ToNote(row, bookId, lineId));
            return result;
        }

        /// <summary>Every placed note with its book's title and the line's lineIndex, for copying to another library
        /// (<see cref="UserAnnotationDbCarryOver"/>); the ids in the notes are this library's and are left 0.</summary>
        internal List<(string Title, long LineIndex, UserNote Note)> ReadPlacedNotes() =>
            _queries.ReadPlacedNotes().Select(row => (row.BookKey, row.LineNumber - 1, ToNote(row, 0, 0))).ToList();

        public long CountNotes() => _queries.CountNotes();

        // -- Writes --------------------------------------------------------------------------

        /// <summary>A new note on a line of a main-library book; null when the line or its book
        /// is not in the library.</summary>
        public UserNote? AddNote(long bookId, long lineId, string quote)
        {
            using var library = SeforimDbQueries.ReadSession.TryOpenProbe(_seforimDbPath);
            if (library is null || PlaceOf(library, bookId, lineId) is not (string title, long lineIndex)) return null;
            var now = DateTime.Now;
            long rowId = _queries.InsertNote(InsertOf(title, lineIndex, quote, "", now, now));
            return _queries.ReadNote(rowId) is { } row ? ToNote(row, bookId, lineId) : null;
        }

        /// <summary>Replaces a note's text; returns its new update time (epoch ms).</summary>
        public long UpdateNoteText(long id, string text)
        {
            var now = DateTime.Now;
            _queries.UpdateText(id - IdBase, text, IsoTime(now));
            return new DateTimeOffset(now).ToUnixTimeMilliseconds();
        }

        public void DeleteNote(long id) => _queries.Delete(id - IdBase);

        /// <summary>
        /// Writes our notes into Otzaria's file in ONE transaction (a note there already, from a
        /// move that was interrupted, is not written twice). Returns the ids of the notes now
        /// there, for the caller to delete from user_settings.db. A note whose book or line is
        /// not in the library is left out: it stays with us.
        /// </summary>
        public List<long> WriteMovedNotes(IReadOnlyList<UserNote> ours)
        {
            var moved = new List<long>();
            var inserts = new List<OtzariaPersonalNoteInsert>();
            if (ours.Count == 0) return moved;
            using var library = SeforimDbQueries.ReadSession.TryOpenProbe(_seforimDbPath);
            if (library is null) return moved;
            foreach (var note in ours)
            {
                if (PlaceOf(library, note.BookId, note.LineId) is not (string title, long lineIndex)) continue;
                inserts.Add(InsertOf(title, lineIndex, note.Quote, note.Note, FromEpochMs(note.CreatedAt), FromEpochMs(note.UpdatedAt)));
                moved.Add(note.Id);
            }
            _queries.InsertNotesNotThere(inserts);
            return moved;
        }

        /// <summary>How many of these notes of ours could move (their book and line are in the library).</summary>
        public long CountMovable(IReadOnlyList<UserNote> ours)
        {
            using var library = SeforimDbQueries.ReadSession.TryOpenProbe(_seforimDbPath);
            if (library is null) return 0;
            return ours.LongCount(note => PlaceOf(library, note.BookId, note.LineId) is not null);
        }

        // -- Shapes --------------------------------------------------------------------------

        /// <summary>Our note from an Otzaria row. Quote = the anchored words, or for a line note
        /// the words Otzaria shows for it; offsets 0..0 = "place by the quote, else the line".</summary>
        private static UserNote ToNote(OtzariaPersonalNoteRow row, long bookId, long lineId) => new UserNote
        {
            Id = IdBase + row.RowId,
            BookId = bookId,
            LineId = lineId,
            StartOffset = 0,
            EndOffset = 0,
            Note = row.Content,
            Quote = row.AnchorText.Length > 0 ? row.AnchorText : row.DisplayTitle,
            CreatedAt = EpochMs(row.CreatedAt),
            UpdatedAt = EpochMs(row.UpdatedAt),
        };

        private static OtzariaPersonalNoteInsert InsertOf(string title, long lineIndex, string quote, string text, DateTime created, DateTime updated)
        {
            string anchor = AnchorOf(quote);
            return new OtzariaPersonalNoteInsert
            {
                Id = NewId(),
                BookKey = title,
                LineNumber = lineIndex + 1,
                DisplayTitle = anchor,
                AnchorText = anchor.Length > 0 ? anchor : null,
                Content = text,
                CreatedAt = IsoTime(created),
                UpdatedAt = IsoTime(updated),
            };
        }

        private static (string Title, long LineIndex)? PlaceOf(SeforimDbQueries.ReadSession library, long bookId, long lineId)
        {
            if (!Holds(bookId) || library.ReadBookTitleById(bookId) is not string title) return null;
            return library.ReadLineIndexOfLine(lineId, bookId) is long index ? (title, index) : null;
        }

        /// <summary>The words a note is anchored to: the first line of the quote (a selection
        /// over several lines keeps its first line's part), with Otzaria's removeHebrewDiacritics
        /// (note_text_utils.dart): maqaf to a space, U+0591-U+05C7 out; spaces collapsed.</summary>
        internal static string AnchorOf(string? quote)
        {
            string first = (quote ?? "").Split('\n')[0];
            var chars = new StringBuilder(first.Length);
            foreach (char ch in first)
            {
                if (ch == '־') chars.Append(' ');
                else if (ch < '֑' || ch > 'ׇ') chars.Append(ch);
            }
            return string.Join(" ", chars.ToString().Split(new[] { ' ', '\t', '\r', ' ' }, StringSplitOptions.RemoveEmptyEntries));
        }

        /// <summary>Otzaria's id shape: 'pn_' + microseconds since the epoch + 8 hex digits
        /// (personal_notes_service.dart).</summary>
        private static string NewId()
        {
            long micros = (DateTime.UtcNow.Ticks - DateTime.UnixEpoch.Ticks) / 10;
            var bytes = new byte[4];
            System.Security.Cryptography.RandomNumberGenerator.Fill(bytes);
            return "pn_" + micros.ToString(CultureInfo.InvariantCulture) + BitConverter.ToUInt32(bytes, 0).ToString("x8", CultureInfo.InvariantCulture);
        }

        /// <summary>Dart's DateTime.now().toIso8601String(): local time, no offset, microseconds.</summary>
        private static string IsoTime(DateTime local) => local.ToString("yyyy-MM-dd'T'HH:mm:ss.ffffff", CultureInfo.InvariantCulture);

        private static long EpochMs(string iso) =>
            DateTime.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AssumeLocal, out var t)
                ? new DateTimeOffset(t).ToUnixTimeMilliseconds() : 0;

        private static DateTime FromEpochMs(long ms) =>
            ms > 0 ? DateTimeOffset.FromUnixTimeMilliseconds(ms).LocalDateTime : DateTime.Now;
    }
}
