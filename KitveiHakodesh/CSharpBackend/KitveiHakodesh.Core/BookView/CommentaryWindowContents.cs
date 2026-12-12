using System.Collections.Generic;
using System.Linq;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.UserAnnotations;

namespace KitveiHakodesh.Core.BookView
{
    /// <summary>
    /// The commentary panel's window commands with the text of the window's rows and the user's
    /// notes and highlights on them, in ONE command each: seforim.db answers the list and the rows
    /// (SeforimDbCommentaryWindow.cs), <see cref="CommentaryLineContents"/> their text and the
    /// user's annotations; this only puts the answers side by side.
    /// </summary>
    public static class CommentaryWindowContents
    {
        /// <summary>A line change: the list, the start row, the window with its text.</summary>
        public static CommentaryWindowResult ReadWindow(SeforimDbQueries library, UserAnnotationStore? annotations, CommentaryWindowRequest request)
        {
            var window = library.GetCommentaryWindow(request);
            var result = new CommentaryWindowResult { Groups = window.Groups, StartRow = window.StartRow, StartReason = window.StartReason };
            Fill(result.Window, window.Window, library, annotations);
            return result;
        }

        /// <summary>More rows of a list the page holds, with their text.</summary>
        public static CommentaryRowsResult ReadRows(SeforimDbQueries library, UserAnnotationStore? annotations, CommentaryRowsRequest request)
        {
            var result = new CommentaryRowsResult();
            var window = library.GetCommentaryRows(request);
            Fill(result, window, library, annotations);
            return result;
        }

        private static void Fill(CommentaryRowsResult result, CommentaryRowsWindow window, SeforimDbQueries library, UserAnnotationStore? annotations)
        {
            result.Details = window.Details;
            result.Rows = window.Rows;
            var ids = window.Rows.Where(r => r.LineId > 0).Select(r => r.LineId).Distinct().ToList();
            if (ids.Count == 0) return;
            var contents = CommentaryLineContents.Read(library, annotations, ids);
            var byId = new Dictionary<long, string>();
            foreach (var row in contents.Rows) byId[row.Id] = row.Content ?? "";
            foreach (var row in window.Rows)
                if (byId.TryGetValue(row.LineId, out var content)) row.Content = content;
            result.UserNotes = contents.UserNotes;
            result.UserHighlights = contents.UserHighlights;
        }
    }

    /// <summary>A window's details and rows (with text), and the user's notes and highlights on them.</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class CommentaryRowsResult
    {
        public List<CommentaryGroupDetails> Details { get; set; } = new();
        public List<CommentaryWindowRow> Rows { get; set; } = new();
        public List<UserNote> UserNotes { get; set; } = new();
        public List<UserHighlight> UserHighlights { get; set; } = new();
    }

    /// <summary>The answer to a line change (see <see cref="SeforimDbQueries.GetCommentaryWindow"/>).</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class CommentaryWindowResult
    {
        public List<CommentaryGroupHead> Groups { get; set; } = new();
        public int StartRow { get; set; }
        public string StartReason { get; set; } = "top";
        public CommentaryRowsResult Window { get; set; } = new();
    }
}
