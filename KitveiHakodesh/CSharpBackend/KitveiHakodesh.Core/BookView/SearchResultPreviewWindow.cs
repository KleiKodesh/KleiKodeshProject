using System.Collections.Generic;
using System.Linq;
using KitveiHakodesh.Core.SeforimDb;
using MessagePack;

namespace KitveiHakodesh.Core.BookView
{
    /// <summary>
    /// The full-text search result preview's window in ONE command (getPreviewWindow): the lines of
    /// a window of the book with their word-link anchors and inline notes. Opening names the hit's
    /// line and how many lines to show before and after it: its position is looked up here (line id
    /// = primary key), then the window is read as a lineIndex range (idx_line_book_index). An edge
    /// load names the book and the lineIndex range. Only the window's rows are read.
    /// </summary>
    public static class SearchResultPreviewWindow
    {
        /// <summary>Primary-library line ids are below this; anchors and notes exist there only.</summary>
        private const long FirstLibraryLine = 1L << SeforimDbLibraryId.LargeIdShift;

        public static SearchResultPreviewWindowResult Read(SeforimDbQueries library, SearchResultPreviewWindowRequest request)
        {
            var result = new SearchResultPreviewWindowResult { LineIndex = -1 };
            int bookId = request.BookId;
            int fromIndex = request.FromIndex;
            int count = request.Count;
            if (request.LineId > 0)
            {
                // A note opens its source line.
                long lineId = SeforimDbNoteIds.SourceLineOf(request.LineId);
                var position = library.GetLinePositionsAcrossLibraries(new List<long> { lineId }).FirstOrDefault();
                if (position == null)
                {
                    // Not reachable through the line table: the hit's line alone.
                    ReadSingleLine(library, result, request.LineId);
                    return result;
                }
                bookId = position.BookId;
                result.LineIndex = position.LineIndex;
                fromIndex = System.Math.Max(0, position.LineIndex - System.Math.Max(0, request.Before));
                count = position.LineIndex + System.Math.Max(0, request.After) - fromIndex + 1;
            }
            result.BookId = bookId;
            result.FromIndex = fromIndex;
            if (bookId <= 0 || count <= 0) return result;
            result.Lines = library.GetLinesPaged(bookId, count, fromIndex);
            if (result.Lines.Count == 0 && request.LineId > 0)
            {
                // The position was found but its window read nothing: the hit's line alone.
                ReadSingleLine(library, result, request.LineId);
                return result;
            }
            AddAnchorsAndNotes(library, result, withNotes: true);
            return result;
        }

        /// <summary>The single-line window: the hit's own line with its anchors (a note hit has no
        /// line row of its own: no line, the page shows its snippet).</summary>
        private static void ReadSingleLine(SeforimDbQueries library, SearchResultPreviewWindowResult result, long hitLineId)
        {
            result.SingleLine = true;
            result.Lines.Clear();
            if (SeforimDbNoteIds.IsVirtual(hitLineId)) return;
            var content = library.GetLineContentsAcrossLibraries(new List<long> { hitLineId }).FirstOrDefault();
            if (content == null) return;
            result.Lines.Add(new LineRow { Id = content.Id, LineIndex = result.LineIndex, Content = content.Content });
            AddAnchorsAndNotes(library, result, withNotes: false);
        }

        private static void AddAnchorsAndNotes(SeforimDbQueries library, SearchResultPreviewWindowResult result, bool withNotes)
        {
            var ids = result.Lines.Where(l => l.Id < FirstLibraryLine).Select(l => (int)l.Id).ToList();
            if (ids.Count == 0) return;
            result.Anchors = library.GetWordLinkAnchorsForLines(ids).Rows;
            if (withNotes) result.Notes = library.GetLineNotesForLines(ids).Rows;
        }
    }

    /// <summary>Open: <see cref="LineId"/> (the hit's line; a note's virtual id is fine) with
    /// <see cref="Before"/> / <see cref="After"/> lines around it. Edge load: <see cref="BookId"/>,
    /// <see cref="FromIndex"/> and <see cref="Count"/>, LineId 0.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class SearchResultPreviewWindowRequest
    {
        public long LineId { get; set; }
        public int Before { get; set; }
        public int After { get; set; }
        public int BookId { get; set; }
        public int FromIndex { get; set; }
        public int Count { get; set; }
    }

    /// <summary>The window: its book and first asked lineIndex, the hit's lineIndex (-1 when the
    /// hit's line is not in the line table, or on an edge load), the lines in lineIndex order and
    /// their anchors and notes (primary library only).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class SearchResultPreviewWindowResult
    {
        public int BookId { get; set; }
        public int FromIndex { get; set; }
        public int LineIndex { get; set; }
        /// <summary>The window could not be read (line not in the line table, or an empty window):
        /// <see cref="Lines"/> holds at most the hit's own line; the page shows one fixed line.</summary>
        public bool SingleLine { get; set; }
        public List<LineRow> Lines { get; set; } = new();
        public List<WordLinkAnchorRow> Anchors { get; set; } = new();
        public List<LineNoteRow> Notes { get; set; } = new();
    }
}
