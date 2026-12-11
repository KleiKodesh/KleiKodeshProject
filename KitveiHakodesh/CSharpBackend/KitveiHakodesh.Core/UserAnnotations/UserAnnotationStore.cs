using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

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
        private readonly OtzariaPersonalNotes? _otzariaNotes;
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

        public UserAnnotationStore(string databasePath) : this(databasePath, null) { }

        /// <summary>
        /// <paramref name="otzariaNotes"/>: Otzaria's notes file, when the library is Otzaria's
        /// (<see cref="OtzariaPersonalNotes.Locate"/>). Then the notes of main-library books are
        /// read from both files and new ones are written to Otzaria's only; highlights,
        /// bookmarks and the notes of extra libraries stay here (issue #412).
        /// </summary>
        public UserAnnotationStore(string databasePath, OtzariaPersonalNotes? otzariaNotes)
        {
            _otzariaNotes = otzariaNotes;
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
            var (notes, highlights) = _queries.ReadNotesAndHighlightsForLines(bookIds ?? new(), lineIds ?? new());
            return (WithOtzariaNotesOfLines(notes, lineIds), highlights);
        }

        /// <summary>The notes and highlights on the given lines, whatever their books.</summary>
        public (List<UserNote> Notes, List<UserHighlight> Highlights) GetNotesAndHighlightsOfLines(List<long> lineIds)
        {
            EnsureCreated();
            var (notes, highlights) = _queries.ReadNotesAndHighlightsOfLines(lineIds ?? new());
            return (WithOtzariaNotesOfLines(notes, lineIds), highlights);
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
            var books = new HashSet<long>(bookIds ?? new());
            var notes = WithOtzariaNotesOfLines(_queries.ReadNotes(bookIds ?? new(), lineIds ?? new()), lineIds);
            return new UserNoteList { Notes = notes.Where(n => books.Contains(n.BookId)).ToList() };
        }

        /// <summary>Every note of one book, in reading order (the side bar notes tab).</summary>
        public UserNoteList GetBookNotes(long bookId)
        {
            EnsureCreated();
            var notes = _queries.ReadNotesOfBook(bookId);
            if (_otzariaNotes is not null && OtzariaPersonalNotes.Holds(bookId))
                notes = notes.Concat(_otzariaNotes.ReadNotesOfBook(bookId))
                    .OrderBy(n => n.LineId).ThenBy(n => n.StartOffset).ToList();
            return new UserNoteList { Notes = notes };
        }

        /// <summary>The largest page the notes and highlights list asks for.</summary>
        public const int ListPageLimit = 200;

        /// <summary>
        /// One page of the notes and highlights list, every book, newest first (by creation time,
        /// <paramref name="from"/>..<paramref name="to"/> in ms). Notes: <paramref name="search"/>
        /// matches the note or its quote (a scan of the notes table - a search). Highlights:
        /// <paramref name="color"/> picks one color; their line text is read for this page only.
        /// Notes kept in Otzaria's file are not in this list (it is ours only).
        /// </summary>
        public UserAnnotationListPage GetListPage(
            bool highlights, string? search, long? color, long from, long to, int offset, int limit,
            KitveiHakodesh.Core.SeforimDb.SeforimDbQueries? library)
        {
            EnsureCreated();
            offset = Math.Max(0, offset);
            limit = Math.Clamp(limit, 1, ListPageLimit);
            if (to <= 0) to = long.MaxValue;
            var page = new UserAnnotationListPage();
            if (highlights)
            {
                var (rows, total) = _queries.ReadHighlightsListPage(color, from, to, offset, limit);
                page.Total = total;
                page.Colors = _queries.ReadHighlightColors();
                page.Rows = rows.Select(h => new UserAnnotationListRow
                {
                    Id = h.Id, BookId = h.BookId, LineId = h.LineId, StartOffset = h.StartOffset, EndOffset = h.EndOffset,
                    ColorArgb = h.ColorArgb, CreatedAt = h.CreatedAt, UpdatedAt = h.CreatedAt,
                }).ToList();
                if (library is not null && page.Rows.Count > 0)
                {
                    var contentById = new Dictionary<long, string>();
                    try { library.ForEachLineByIds(page.Rows.Select(r => r.LineId).Distinct().ToList(), (id, _, _, content) => contentById[id] = content); }
                    catch (Exception) { /* the library cannot be read now: rows show without their text */ }
                    foreach (var row in page.Rows)
                        if (contentById.TryGetValue(row.LineId, out var content)) row.LineContent = content;
                }
            }
            else
            {
                var (rows, total) = _queries.ReadNotesListPage(search?.Trim(), from, to, offset, limit);
                page.Total = total;
                page.Rows = rows.Select(n => new UserAnnotationListRow
                {
                    Id = n.Id, BookId = n.BookId, LineId = n.LineId, StartOffset = n.StartOffset, EndOffset = n.EndOffset,
                    Note = n.Note, Quote = n.Quote, CreatedAt = n.CreatedAt, UpdatedAt = n.UpdatedAt,
                }).ToList();
            }
            if (library is not null)
                foreach (var bookId in page.Rows.Select(r => r.BookId).Distinct().ToList())
                {
                    string title = "";
                    try { title = library.GetBookById((int)bookId)?.Title ?? ""; }
                    catch (Exception) { /* no title: the page shows the row without it */ }
                    foreach (var row in page.Rows.Where(r => r.BookId == bookId)) row.BookTitle = title;
                }
            return page;
        }

        /// <summary>A new, empty note on a range of a line; returns it with its id and times.</summary>
        public UserNote AddNote(long bookId, long lineId, long startOffset, long endOffset, string quote)
        {
            EnsureCreated();
            if (_otzariaNotes is not null && OtzariaPersonalNotes.Holds(bookId)
                && _otzariaNotes.AddNote(bookId, lineId, quote ?? "") is { } shared)
                return shared;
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
            if (OtzariaPersonalNotes.IsOtzariaNoteId(id)) return OtzariaNotes.UpdateNoteText(id, text ?? "");
            long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            _queries.UpdateNoteText(id, text ?? "", now);
            return now;
        }

        public void DeleteNote(long id)
        {
            EnsureCreated();
            if (OtzariaPersonalNotes.IsOtzariaNoteId(id)) { OtzariaNotes.DeleteNote(id); return; }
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

        /// <summary>Whether Otzaria's notes file is in use, and how many of our notes could move
        /// into it (the notes of main-library books still in user_settings.db).</summary>
        public OtzariaNotesState GetOtzariaNotesState()
        {
            if (_otzariaNotes is null) return new OtzariaNotesState();
            EnsureCreated();
            // Only notes that can move: one whose line left the library stays here, and must not
            // bring the question back on every start.
            var ours = _queries.ReadNotesInBookRange(1, SeforimDb.SeforimDbLibraryId.SmallIdBand - 1)
                .Where(n => OtzariaPersonalNotes.Holds(n.BookId)).ToList();
            return new OtzariaNotesState { Shared = true, NotesToMove = _otzariaNotes.CountMovable(ours) };
        }

        /// <summary>
        /// Moves our notes of main-library books into Otzaria's file: written there in one
        /// transaction, then deleted here in one. Interrupted between the two, a second run finds
        /// them there and only deletes them here. A note whose line is no longer in the library
        /// stays here. Returns how many moved.
        /// </summary>
        public long MoveNotesToOtzaria()
        {
            EnsureCreated();
            var ours = _queries.ReadNotesInBookRange(1, SeforimDb.SeforimDbLibraryId.SmallIdBand - 1)
                .Where(n => OtzariaPersonalNotes.Holds(n.BookId)).ToList();
            var moved = OtzariaNotes.WriteMovedNotes(ours);
            _queries.DeleteNotes(moved);
            return moved.Count;
        }

        /// <summary>Deletes our notes of main-library books (the ones the move would take), for a
        /// user who chose not to keep them.</summary>
        public void DiscardNotesNotInOtzaria()
        {
            _ = OtzariaNotes;   // only when Otzaria's notes file is in use
            EnsureCreated();
            var ours = _queries.ReadNotesInBookRange(1, SeforimDb.SeforimDbLibraryId.SmallIdBand - 1)
                .Where(n => OtzariaPersonalNotes.Holds(n.BookId)).ToList();
            _queries.DeleteNotes(ours.Select(n => n.Id).ToList());
        }

        private OtzariaPersonalNotes OtzariaNotes =>
            _otzariaNotes ?? throw new InvalidOperationException("Otzaria's notes file is not in use for this library.");

        /// <summary>Our notes on these lines and Otzaria's, in line order.</summary>
        private List<UserNote> WithOtzariaNotesOfLines(List<UserNote> ours, List<long>? lineIds)
        {
            if (_otzariaNotes is null || lineIds is null || lineIds.Count == 0) return ours;
            var shared = _otzariaNotes.ReadNotesOfLines(lineIds);
            if (shared.Count == 0) return ours;
            return ours.Concat(shared).OrderBy(n => n.LineId).ThenBy(n => n.StartOffset).ToList();
        }

        /// <summary>Deletes ALL the user's highlights, notes, bookmarks and added editions (every library, the main one too).
        /// Notes in Otzaria's file are Otzaria's: they are not deleted.</summary>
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
