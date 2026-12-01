using System.Collections.Generic;
using System.Linq;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.UserAnnotations;

namespace KitveiHakodesh.Core.BookView
{
    /// <summary>
    /// The commentary panel's text for a batch of lines (of any books) with the user's notes and
    /// highlights on them, in ONE command. seforim.db and user_settings.db are each read by their
    /// own queries; this only puts the answers side by side.
    /// </summary>
    public static class CommentaryLineContents
    {
        /// <param name="annotations">Null when no library is set (the user lists are then empty).</param>
        /// <param name="lineIds">Lines of any library (an extra library's are read from its own file).</param>
        public static CommentaryLineContentsResult Read(SeforimDbQueries library, UserAnnotationStore? annotations, List<long> lineIds)
        {
            var result = new CommentaryLineContentsResult { Rows = library.GetLineContentsAcrossLibraries(lineIds ?? new()) };
            if (annotations != null && result.Rows.Count > 0)
                (result.UserNotes, result.UserHighlights) = annotations.GetNotesAndHighlightsOfLines(result.Rows.Select(r => r.Id).ToList());
            return result;
        }
    }

    /// <summary>Line texts and the user's notes and highlights on them.</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class CommentaryLineContentsResult
    {
        public List<LineContentRow> Rows { get; set; } = new();
        public List<UserNote> UserNotes { get; set; } = new();
        public List<UserHighlight> UserHighlights { get; set; } = new();
    }
}
