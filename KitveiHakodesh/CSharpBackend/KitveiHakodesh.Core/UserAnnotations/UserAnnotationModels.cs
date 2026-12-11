using System.Collections.Generic;

namespace KitveiHakodesh.Core.UserAnnotations
{
    /// <summary>A highlight: a character range of one line, in one color.</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class UserHighlight
    {
        public long Id { get; set; }
        public long BookId { get; set; }
        public long LineId { get; set; }
        public long StartOffset { get; set; }
        public long EndOffset { get; set; }
        public long ColorArgb { get; set; }
        public long CreatedAt { get; set; }
    }

    /// <summary>One change to the highlights: Kind "insert" (BookId, LineId, offsets, ColorArgb,
    /// CreatedAt), "update" (Id, offsets, ColorArgb) or "delete" (Id).</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class UserHighlightEdit
    {
        public string Kind { get; set; } = "";
        public long Id { get; set; }
        public long BookId { get; set; }
        public long LineId { get; set; }
        public long StartOffset { get; set; }
        public long EndOffset { get; set; }
        public long ColorArgb { get; set; }
        public long CreatedAt { get; set; }
    }

    /// <summary>A note on a character range of one line; Quote is the text it was made on.</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class UserNote
    {
        public long Id { get; set; }
        public long BookId { get; set; }
        public long LineId { get; set; }
        public long StartOffset { get; set; }
        public long EndOffset { get; set; }
        public string Note { get; set; } = "";
        public string Quote { get; set; } = "";
        public long CreatedAt { get; set; }
        public long UpdatedAt { get; set; }
    }

    /// <summary>A bookmark of one owner (a book id as text, or "pdf:&lt;path&gt;"); BookmarkId is
    /// the page's id (its creation time), unique within the owner.</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class UserBookmark
    {
        public long BookmarkId { get; set; }
        public long LineId { get; set; }
        public long LineIndex { get; set; }
        public long? LetterOffset { get; set; }
        public long? SelectionLetterCount { get; set; }
        public string Label { get; set; } = "";
        public string? TocPath { get; set; }
        public string? Snippet { get; set; }
        public double? PdfTop { get; set; }
    }

    /// <summary>The highlights of some books.</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class UserHighlightList { public List<UserHighlight> Highlights { get; set; } = new(); }

    /// <summary>The notes of some lines.</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class UserNoteList { public List<UserNote> Notes { get; set; } = new(); }

    /// <summary>One row of the notes and highlights list: a note (Note, Quote) or a highlight
    /// (ColorArgb, and LineContent: its line's HTML, the range is cut from it on the page).</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class UserAnnotationListRow
    {
        public long Id { get; set; }
        public long BookId { get; set; }
        public string BookTitle { get; set; } = "";
        public long LineId { get; set; }
        public long StartOffset { get; set; }
        public long EndOffset { get; set; }
        public string Note { get; set; } = "";
        public string Quote { get; set; } = "";
        public long ColorArgb { get; set; }
        public string LineContent { get; set; } = "";
        public long CreatedAt { get; set; }
        public long UpdatedAt { get; set; }
    }

    /// <summary>One page of the notes and highlights list, and how many rows match in all.</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class UserAnnotationListPage
    {
        public List<UserAnnotationListRow> Rows { get; set; } = new();
        public long Total { get; set; }
        /// <summary>Highlights: the colors in use (the color filter). Empty for notes.</summary>
        public List<long> Colors { get; set; } = new();
    }

    /// <summary>The bookmarks of one owner.</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class UserBookmarkList { public List<UserBookmark> Bookmarks { get; set; } = new(); }

    /// <summary>Otzaria's notes file: in use (the library is Otzaria's and the file is there),
    /// and how many of our notes could still move into it.</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class OtzariaNotesState
    {
        public bool Shared { get; set; }
        public long NotesToMove { get; set; }
    }

    /// <summary>How much of the user's own data sits on the books of one extra library.</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class UserDataCounts
    {
        public long Highlights { get; set; }
        public long Notes { get; set; }
        public long Bookmarks { get; set; }
        public long Editions { get; set; }
    }
}
