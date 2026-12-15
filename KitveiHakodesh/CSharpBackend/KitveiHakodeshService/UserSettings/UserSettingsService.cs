using KitveiHakodesh.Core.UserAnnotations;
using KitveiHakodesh.Core.UserEditions;

namespace KitveiHakodeshService.UserSettings;

/// <summary>
/// Transport wrapper over <see cref="UserAnnotationStore"/> (highlights, notes, bookmarks) and
/// <see cref="UserEditionStore"/>.
///
/// Core owns the database, its schema and its queries; this only forwards plain commands.
///
/// The class and the file on disk still say "settings" while Core says "annotations" — the
/// database name is frozen (existing installs hold real user highlights under
/// user_settings.db); see the remarks on UserAnnotationStore.
/// </summary>
public sealed class UserSettingsService
{
    private readonly UserAnnotationStore? _annotations;
    private readonly UserEditionStore? _editions;

    public UserSettingsService()
    {
        string? seforimDbPath = SeforimDb.SeforimDbLocator.Resolve();
        if (!string.IsNullOrWhiteSpace(seforimDbPath))
        {
            string dbPath = UserAnnotationStore.DeriveDatabasePath(seforimDbPath!);
            // Otzaria's library with its notes file beside it: notes are shared with Otzaria (#412).
            _annotations = new UserAnnotationStore(dbPath, OtzariaPersonalNotes.Locate(seforimDbPath));
            _editions = new UserEditionStore(dbPath);
        }
    }

    /// <summary>False when no seforim library is configured, so there is nowhere for the
    /// annotations to live yet. Reads answer empty and writes fail.</summary>
    public bool Available => _annotations is not null;

    /// <summary>The annotation store, or null with no library (for commands that read it
    /// beside the library, like the book line window).</summary>
    public UserAnnotationStore? AnnotationsOrNull => _annotations;

    // Reads answer empty with no library; writes fail (there is nowhere to keep them).
    public UserHighlightList GetHighlights(List<long> bookIds) => _annotations?.GetHighlights(bookIds) ?? new();
    public UserHighlightList GetHighlightsForLines(List<long> bookIds, List<long> lineIds) => _annotations?.GetHighlightsForLines(bookIds, lineIds) ?? new();
    public List<long> ApplyHighlightEdits(List<UserHighlightEdit> edits) => Annotations.ApplyHighlightEdits(edits);
    public UserNoteList GetNotes(List<long> bookIds, List<long> lineIds) => _annotations?.GetNotes(bookIds, lineIds) ?? new();
    public UserNoteList GetBookNotes(long bookId) => _annotations?.GetBookNotes(bookId) ?? new();
    public UserAnnotationListPage GetListPage(bool highlights, string? search, long? color, long from, long to, int offset, int limit, global::KitveiHakodesh.Core.SeforimDb.SeforimDbQueries? library) =>
        _annotations?.GetListPage(highlights, search, color, from, to, offset, limit, library) ?? new();
    public UserNote AddNote(long bookId, long lineId, long startOffset, long endOffset, string quote) =>
        Annotations.AddNote(bookId, lineId, startOffset, endOffset, quote);
    public long UpdateNoteText(long id, string text) => Annotations.UpdateNoteText(id, text);
    public void DeleteNote(long id) => Annotations.DeleteNote(id);
    public OtzariaNotesState GetOtzariaNotesState() => _annotations?.GetOtzariaNotesState() ?? new();
    public long MoveNotesToOtzaria() => Annotations.MoveNotesToOtzaria();
    public void DiscardNotesNotInOtzaria() => Annotations.DiscardNotesNotInOtzaria();
    public UserBookmarkList GetBookmarks(string owner) => _annotations?.GetBookmarks(owner) ?? new();
    public void ApplyBookmarkEdits(string owner, List<long> deleteIds, List<UserBookmark> upserts) =>
        Annotations.ApplyBookmarkEdits(owner, deleteIds, upserts);

    private UserAnnotationStore Annotations =>
        _annotations ?? throw new InvalidOperationException("No seforim library is set, so there is nowhere to save annotations.");

    /// <summary>The user's scanned editions of a book, newest first. Empty with no library.</summary>
    public List<UserEdition> ListEditions(int bookId) => _editions?.List(bookId) ?? [];

    /// <summary>The books a PDF or HebrewBooks scan was attached to, latest first. Empty with no library.</summary>
    public List<int> BooksOfEdition(string? filePath, string? hbId) => _editions?.BooksOf(filePath, hbId) ?? [];

    /// <summary>Adds (or finds the existing) edition; null with no library.</summary>
    public UserEdition? AddEdition(int bookId, string kind, string? filePath, string? hbId, string? title) =>
        _editions?.Add(bookId, kind, filePath, hbId, title);

    public bool RemoveEdition(long id) => _editions?.Remove(id) ?? false;
}
