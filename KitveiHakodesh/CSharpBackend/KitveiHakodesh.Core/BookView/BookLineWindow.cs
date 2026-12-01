using System.Collections.Generic;
using System.Linq;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.UserAnnotations;

namespace KitveiHakodesh.Core.BookView
{
    /// <summary>
    /// One window of a book's lines with everything drawn on them, in ONE command: the text, the
    /// library's decorations (word-link anchors, inline notes) and the user's notes and
    /// highlights on those lines. Each database is read by its own queries (seforim.db, then
    /// user_settings.db); this only puts the answers side by side - the page draws them.
    /// </summary>
    public static class BookLineWindow
    {
        /// <param name="annotations">The user's annotations; null when no library is set (the
        /// user lists are then empty).</param>
        /// <param name="withDecorations">False when the view draws no anchors or inline notes.</param>
        public static BookLineWindowResult Read(
            SeforimDbQueries library, UserAnnotationStore? annotations,
            int bookId, int limit, int fromLineIndex, int versionId, bool withDecorations)
        {
            var result = new BookLineWindowResult { Lines = library.GetLinesPaged(bookId, limit, fromLineIndex, versionId) };
            var lineIds = result.Lines.Select(l => l.Id).Where(id => id > 0).ToList();
            if (lineIds.Count == 0) return result;
            // The library's decorations (word-link anchors, inline notes) are read from the primary library
            // only; lines of an additional library (ids above 2^40) get none yet.
            var primaryLineIds = lineIds.Where(id => id < (1L << SeforimDbLibraryId.LargeIdShift)).Select(id => (int)id).ToList();
            if (withDecorations && primaryLineIds.Count > 0)
                result.Decorations = library.GetLineDecorationsForLines(primaryLineIds, primaryLineIds);
            if (annotations != null)
            {
                var books = new List<long> { bookId };
                var ids = lineIds;
                (result.UserNotes, result.UserHighlights) = annotations.GetNotesAndHighlightsForLines(books, ids);
            }
            return result;
        }
    }

    /// <summary>A window of lines and what is drawn on them (see <see cref="BookLineWindow"/>).</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class BookLineWindowResult
    {
        public List<LineRow> Lines { get; set; } = new();
        /// <summary>Null when not asked for.</summary>
        public LineDecorationsResult? Decorations { get; set; }
        public List<UserNote> UserNotes { get; set; } = new();
        public List<UserHighlight> UserHighlights { get; set; } = new();
    }
}
