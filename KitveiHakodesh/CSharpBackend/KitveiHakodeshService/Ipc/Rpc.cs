using KitveiHakodesh.Core.Common;
using KitveiHakodeshService.SeforimDb;


namespace KitveiHakodeshService.Ipc;

// ── Clean semantic RPC envelope ────────────────────────────────────────────────
// Request  : {"op":"<name>","args":{...}}
// Response : {"ok":true,"result":{...}}  |  {"ok":false,"error":"..."}
//
// This is deliberately NOT the DocumentLocator ad-hoc protocol and NOT raw SQL —
// the frontend asks for *what it needs* by op name and never learns the backend.

/// <summary>Inbound request envelope. <see cref="Args"/> is the raw MessagePack bytes of
/// the args map, deserialized into the op's typed DTO by the dispatcher.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class RpcRequest
{
    public string? Op { get; set; }
    public byte[]? Args { get; set; }
}

/// <summary>Args for the <c>foldersWithoutFiles</c> op: a folder and names of subfolders in it.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class FoldersWithoutFilesArgs
{
    public string? Folder { get; set; }
    public List<string>? Names { get; set; }
}

/// <summary>Those of them that surely hold no file the app opens.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class FoldersWithoutFilesResult { public List<string> Names { get; set; } = []; }

/// <summary>Args for the <c>locateDocuments</c> op.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LocateDocumentsArgs
{
    public string? Query { get; set; }
    /// <summary>Results wanted: above 0 that many, 0 = 200, below 0 = every match.</summary>
    public int Max { get; set; }
    /// <summary>First row wanted (0 = a new search; above 0 = a further window of the same query and sort).</summary>
    public int Offset { get; set; }
    /// <summary>Row order: null / "relevance", "fileName", "fullPath", "date", "fileType".</summary>
    public string? Sort { get; set; }
    /// <summary>Only files with these extensions (".pdf"); none = all.</summary>
    public List<string>? Types { get; set; }
    /// <summary>Only files anywhere under this folder; none = all.</summary>
    public string? Folder { get; set; }
}

/// <summary>Args for <c>convertFileToDocx</c>: the file, and the .docx to write.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ConvertFileToDocxArgs
{
    public string? FilePath { get; set; }
    public string? TargetPath { get; set; }
}

/// <summary>Args for <c>openLocalFile</c> (a local file path to authorize for serving), <c>cancelLocalFileConversion</c> and <c>localFileConversionProgress</c>.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class OpenLocalFileArgs
{
    public string? FilePath { get; set; }
}

/// <summary>Result of <c>openLocalFile</c>: an opaque capability <see cref="Handle"/> for
/// <c>GET /file/&lt;handle&gt;</c> (empty when rejected), the file's display name, and an error message
/// when the path failed validation.
///
/// For HTML files, <see cref="FolderHandle"/> is also set — a folder-scoped capability that
/// allows serving any file inside the same directory (CSS, JS, images, fonts). The URL the
/// browser loads is then <c>/khs-file/&lt;FolderHandle&gt;/filename.html</c> so sibling requests
/// like <c>/khs-file/&lt;FolderHandle&gt;/css/style.css</c> resolve automatically. This mirrors the
/// hosted mode's <c>SetVirtualHostNameToFolderMapping</c> which already serves the whole folder.
///
/// <see cref="IsOtzariaAddin"/> is true when a <c>manifest.json</c> exists next to the HTML file —
/// the Vue HtmlViewPage uses this to activate the Otzaria addin bridge.
/// </summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class OpenLocalFileResult
{
    /// <summary>The address the page loads (through the dev server's /khs-file proxy); "" when rejected.</summary>
    public string Url { get; set; } = "";
    /// <summary>The viewer: "pdf" or "html" (a Word file is served as one of them).</summary>
    public string Kind { get; set; } = "";
    public string Handle { get; set; } = "";
    public string FileName { get; set; } = "";
    /// <summary>Folder-scoped handle — set for HTML files. Serves the whole containing folder
    /// so sibling CSS/JS/image assets load at /file/&lt;FolderHandle&gt;/relative/path.</summary>
    public string FolderHandle { get; set; } = "";
    /// <summary>True when manifest.json exists next to the HTML file (Otzaria addin).</summary>
    public bool IsOtzariaAddin { get; set; }
    /// <summary>The conversion was aborted by the user (ביטול) — the caller closes the tab quietly,
    /// no error dialog.</summary>
    public bool Cancelled { get; set; }
    public string? Error { get; set; }
}

/// <summary>Result of <c>pickLocalFile</c>: the absolute path the user chose in the native
/// open-file dialog (empty + <see cref="Cancelled"/> when dismissed). The client follows up with
/// <c>openLocalFile</c> on the path — picking grants nothing by itself.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class PickLocalFileResult
{
    public string Path { get; set; } = "";
    public string FileName { get; set; } = "";
    public bool Cancelled { get; set; }
}

/// <summary>Result of <c>pickFolder</c>: the absolute folder path the user chose in the native
/// browse-for-folder dialog (empty + <see cref="Cancelled"/> when dismissed). Used by the settings
/// page for the HebrewBooks local folder and for adding excluded folders.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class PickFolderResult
{
    public string Path { get; set; } = "";
    public bool Cancelled { get; set; }
}

/// <summary>Result of <c>listLocalFolder</c>: one level of a folder - subfolder names and the
/// names of the files the app can open. <see cref="Error"/> is set when the folder can't be read.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ListLocalFolderResult
{
    public List<string> Folders { get; set; } = [];
    public List<string> Files { get; set; } = [];
    /// <summary>Hebrew names parallel to Folders / Files ("" = show the name): Torat Emet folders (Core ToratEmetNames).</summary>
    public List<string> FolderTitles { get; set; } = [];
    public List<string> FileTitles { get; set; } = [];
    /// <summary>Last modified times parallel to Files, Unix milliseconds.</summary>
    public List<long> FileDates { get; set; } = [];
    public string? Error { get; set; }
}

/// <summary>Args for <c>setExcludedFolders</c> — the full replacement list of folders to exclude
/// from file-search results.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ExcludedFoldersArgs
{
    public List<string>? Folders { get; set; }
}

/// <summary>Result of <c>getExcludedFolders</c> / <c>setExcludedFolders</c>: the persisted list.
/// <see cref="Error"/> is set when the save failed (the list then reflects what is still on disk).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ExcludedFoldersResult
{
    public List<string> Folders { get; set; } = [];
    public string? Error { get; set; }
}

/// <summary>Args for <c>openInDefaultApp</c> and <c>revealInFolder</c> — a local file path to hand off to the OS's
/// registered default program (shell-execute). Unlike <c>openLocalFile</c>, this does not serve
/// any bytes over HTTP; it only launches the associated program on the service's machine.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class OpenInDefaultAppArgs
{
    public string? FilePath { get; set; }
}

/// <summary>Args of <c>explorerList</c> / <c>explorerNearest</c>, and the latter's result ("" = This PC).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ExplorerPathArgs { public string? Path { get; set; } }

/// <summary>Result of <c>explorerList</c> (Core ExplorerListing).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ExplorerListResult
{
    public List<ExplorerEntryResult> Entries { get; set; } = [];
    public string? Error { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ExplorerEntryResult
{
    public string Name { get; set; } = "";
    public bool IsFolder { get; set; }
    public long Size { get; set; }
    public long ModifiedMs { get; set; }
    public long CreatedMs { get; set; }
    public string TypeName { get; set; } = "";
    public static ExplorerEntryResult Of(global::KitveiHakodesh.Core.LocalFiles.Explorer.ExplorerEntry e) => new() { Name = e.Name, IsFolder = e.IsFolder, Size = e.Size, ModifiedMs = e.ModifiedMs, CreatedMs = e.CreatedMs, TypeName = e.TypeName };
}

/// <summary>Result of <c>explorerPlaces</c>: the user's own folders and the drives.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ExplorerPlacesResult { public List<ExplorerPlaceResult> Places { get; set; } = []; }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ExplorerPlaceResult
{
    public string Path { get; set; } = "";
    public string Name { get; set; } = "";
    public string Kind { get; set; } = "";
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ExplorerIconArgs
{
    public string? Path { get; set; }
    public bool IsFolder { get; set; }
    public int Pixels { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ExplorerIconResult
{
    public string Key { get; set; } = "";
    public string? Png { get; set; }
}

/// <summary>Args of <c>explorerDo</c> (Core ExplorerAction).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ExplorerDoArgs
{
    public string? Kind { get; set; }
    public string? Folder { get; set; }
    public List<string>? Paths { get; set; }
    public string? Text { get; set; }
    public int Id { get; set; }
    public bool Flag { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ExplorerDoResult
{
    public bool Ok { get; set; }
    public string? Text { get; set; }
    public int Version { get; set; }
    public bool IsWhole { get; set; }
    public List<ExplorerChangedResult> Names { get; set; } = [];
}

/// <summary>What became of one name in a watched folder (Core ExplorerChanged).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ExplorerChangedResult
{
    public string Name { get; set; } = "";
    public ExplorerEntryResult? Entry { get; set; }
    public bool IsOther { get; set; }
    public bool CameOrWent { get; set; }
}

/// <summary>Args for <c>deleteNotebookFile</c>: the notebook's .docx under the notebooks folder, to the Recycle Bin or for good.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class DeleteNotebookFileArgs
{
    public string? Folder { get; set; }
    public string? FilePath { get; set; }
    public bool Permanent { get; set; }
}

/// <summary>Result of the simple desktop and file ops (open in default app, reveal in folder,
/// PDF writes): <see cref="Ok"/> true when done, or an <see cref="Error"/> message on validation/launch failure.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class OkOrErrorResult
{
    public bool Ok { get; set; }
    public string? Error { get; set; }
}

/// <summary>Args for <c>writePdfTail</c> — the PDF viewer's TOC autosave: an incremental-save
/// tail written at <see cref="Offset"/>, guarded by <see cref="Anchor"/> (see
/// PdfIncrementalSaveWriter). Replies with <see cref="OkOrErrorResult"/>'s { ok, error }.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class WritePdfTailArgs
{
    public string? Path { get; set; }
    public long Offset { get; set; }
    public byte[]? Tail { get; set; }
    public byte[]? Anchor { get; set; }
    /// <summary>The file length the viewer loaded; the write is refused when the file is not that long now.</summary>
    public long? Length { get; set; }
    /// <summary>The reader agreed to take the file's read-only mark off (PdfReadOnlyMark).</summary>
    public bool ClearReadOnly { get; set; }
}

/// <summary>Args for <c>writePdfFile</c> - the PDF viewer's Save: the whole new file for
/// <see cref="Path"/> (see PdfFileWriter). Replies with <see cref="OkOrErrorResult"/>'s { ok, error }.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class WritePdfFileArgs
{
    public string? Path { get; set; }
    public byte[]? Bytes { get; set; }
    /// <summary>The reader agreed to take the file's read-only mark off (PdfReadOnlyMark).</summary>
    public bool ClearReadOnly { get; set; }
}

/// <summary>Args for <c>exportToWord</c> — the assembled document HTML and the book title used
/// for the temp file name.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ExportToWordArgs
{
    public string? Html { get; set; }
    public string? Title { get; set; }
    /// <summary>Optional id chosen by the page; <c>cancelWordExport</c> with the same id stops this export.</summary>
    public string? RequestId { get; set; }
}

/// <summary>Args for <c>cancelWordExport</c>: the request id of the exportToWord / pasteIntoWord to stop.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class CancelWordExportArgs
{
    public string? RequestId { get; set; }
}

/// <summary>Result of <c>cancelWordExport</c>: <see cref="Ok"/> true when a running export was told to stop
/// (false: none running with that id - already finished).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class CancelWordExportResult
{
    public bool Ok { get; set; }
}

/// <summary>Result of <c>exportToWord</c> and <c>pasteIntoWord</c>: <see cref="Ok"/> true once Word opened the exported (or pasted)
/// HTML, or an <see cref="Error"/> message. Mirrors the hosted bridge action's { ok, error }
/// shape so the frontend caller is identical in dev and hosted.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class WordOpResult
{
    public bool Ok { get; set; }
    public string? Error { get; set; }
    /// <summary>True when the export was stopped by <c>cancelWordExport</c> (Ok false, no Error).</summary>
    public bool Cancelled { get; set; }
}

/// <summary>Args for <c>pasteIntoWord</c>: an optional id; <c>cancelWordExport</c> with it stops the paste.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class PasteIntoWordArgs
{
    public string? RequestId { get; set; }
}

/// <summary>Reply of a command that only reports success.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class DoneResult { public bool Done { get; set; } = true; }

/// <summary>Args for <c>getUserHighlights</c>.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserHighlightsArgs { public List<long>? BookIds { get; set; } }

/// <summary>Args for <c>applyUserHighlightEdits</c>: all in one transaction.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserHighlightEditsArgs { public List<global::KitveiHakodesh.Core.UserAnnotations.UserHighlightEdit>? Edits { get; set; } }

/// <summary>Result of <c>applyUserHighlightEdits</c>: per edit, the new id of an insert, 0 otherwise.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserHighlightEditsResult { public List<long> Ids { get; set; } = []; }

/// <summary>Args for <c>getUserNotes</c> and <c>getUserHighlightsForLines</c>: the lines (global ids) of the given books.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserNotesArgs
{
    public List<long>? BookIds { get; set; }
    public List<long>? LineIds { get; set; }
}

/// <summary>Args for <c>getUserBookNotes</c>: every note of one book.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserBookNotesArgs { public long BookId { get; set; } }

/// <summary>Args for <c>getUserAnnotationListPage</c>: Kind "notes" or "highlights"; From/To =
/// creation time in ms (To 0 = no end); Search (notes) and Color (highlights, null = all).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserAnnotationListArgs
{
    public string? Kind { get; set; }
    public string? Search { get; set; }
    public long? Color { get; set; }
    public long From { get; set; }
    public long To { get; set; }
    public int Offset { get; set; }
    public int Limit { get; set; }
}

/// <summary>Args for <c>addUserNote</c>.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class AddUserNoteArgs
{
    public long BookId { get; set; }
    public long LineId { get; set; }
    public long StartOffset { get; set; }
    public long EndOffset { get; set; }
    public string? Quote { get; set; }
}

/// <summary>Args for <c>updateUserNote</c>.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UpdateUserNoteArgs
{
    public long Id { get; set; }
    public string? Text { get; set; }
}

/// <summary>Result of <c>updateUserNote</c>: the note's new update time.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UpdateUserNoteResult { public long UpdatedAt { get; set; } }

/// <summary>Result of <c>moveNotesToOtzaria</c>: how many notes moved into Otzaria's file.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class MoveNotesToOtzariaResult { public long Moved { get; set; } }

/// <summary>Args for <c>deleteUserNote</c>.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class DeleteUserNoteArgs { public long Id { get; set; } }

/// <summary>Args for <c>getUserBookmarks</c>.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserBookmarksArgs { public string? Owner { get; set; } }

/// <summary>Args for <c>applyUserBookmarkEdits</c>: one owner's deletes and upserts, one transaction.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserBookmarkEditsArgs
{
    public string? Owner { get; set; }
    public List<long>? DeleteIds { get; set; }
    public List<global::KitveiHakodesh.Core.UserAnnotations.UserBookmark>? Upserts { get; set; }
}

/// <summary>Args for <c>setSeforimDbPath</c>.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class DbPathArgs
{
    public string? Path { get; set; }
}

/// <summary>Result of <c>listSeforimLibraries</c>: the libraries found on this computer.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class SeforimLibrariesResult { public List<SeforimLibraryRow> Libraries { get; set; } = new(); }

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class SeforimLibraryRow
{
    /// <summary>"otzaria", "zayit", "pardes" or "own".</summary>
    public string App { get; set; } = "";
    public string Path { get; set; } = "";
    /// <summary>The library in use now.</summary>
    public bool Current { get; set; }
}

/// <summary>Result for the seforim-DB-path ops. <c>IsCustom</c> = the registry value is
/// set (user's explicit choice); <c>Restarting</c> = the service restarts to apply the
/// change (the dev courier respawns it on the next request).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class DbPathResult
{
    public string Path { get; set; } = "";
    public bool IsCustom { get; set; }
    public bool Exists { get; set; }
    /// <summary><c>getSeforimDbPath</c> only: an Otzaria update of the database stopped
    /// half-way (its hot -journal or .applying marker is still beside the file), so every
    /// read-only query fails until Otzaria is opened and finishes it.</summary>
    public bool UpdateInterrupted { get; set; }
    /// <summary><c>getSeforimDbPath</c> only: the database answers a query. False with
    /// <see cref="Exists"/> true means the file is there but cannot be read (not a seforim
    /// database, corrupt, locked).</summary>
    public bool Readable { get; set; }
    /// <summary><c>getSeforimDbPath</c> only: with <see cref="Readable"/> false, the read
    /// failed TRANSIENTLY (SQLITE_BUSY/LOCKED, I/O error) — it will clear by itself, so the
    /// page shows no "unreadable" banner.</summary>
    public bool ReadBusy { get; set; }
    public bool Restarting { get; set; }
    /// <summary><c>getSeforimDbPath</c> only: the library is the one this app downloaded.</summary>
    public bool IsOwn { get; set; }
    /// <summary><c>getSeforimDbPath</c> only: the user's choice is on a drive that is not connected, and this one is read meanwhile.</summary>
    public bool ChoiceAway { get; set; }
    /// <summary>Identifies the service instance that answered. A path change restarts the
    /// service, but the old instance keeps answering (with the OLD database) for a few seconds
    /// after it said <see cref="Restarting"/>; the page compares this against later
    /// <c>getSeforimDbPath</c> replies to know the fresh instance is up before it reloads.</summary>
    public string InstanceId { get; set; } = "";
    /// <summary><c>pickSeforimDbPath</c> only: the user dismissed the native dialog, so
    /// nothing was persisted and the caller must leave the current path as-is.</summary>
    public bool Cancelled { get; set; }
    public string? Error { get; set; }
}

/// <summary>Result of <c>getFtsIndexFolder</c> / <c>setFtsIndexFolder</c>. <c>Folder</c> is where the
/// index lives now (the choice, else the default); <c>IsCustom</c> = the user chose it;
/// <c>Reachable</c> = the folder exists or can be created (false: a removed drive or share);
/// <c>Restarting</c> = the service restarts to move the index there.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class FtsIndexFolderResult
{
    public string Folder { get; set; } = "";
    public string DefaultFolder { get; set; } = "";
    public bool IsCustom { get; set; }
    public bool Reachable { get; set; }
    public bool Restarting { get; set; }
    public string InstanceId { get; set; } = "";
    /// <summary>Set when the old index could not be moved to the new folder and is still
    /// in this folder; the user is told to delete it (or fix the cause and restart).</summary>
    public string LeftoverFolder { get; set; } = "";
    public string MoveError { get; set; } = "";
    public string? Error { get; set; }
}

/// <summary>Args for the <c>hbSearch</c> op (HebrewBooks catalog search).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class HbSearchArgs
{
    public string? Query { get; set; }
    public string? LocalFolder { get; set; }
    public int Limit { get; set; }
}

// A HebrewBooks catalog row is KitveiHakodesh.Core.HebrewBooks.HebrewBook — see the alias at
// the top of this file. Core's type carries the same keyAsPropertyName MessagePack contract and
// the same field names, so the bytes the Vue app receives are unchanged (hebrewBooksCatalog.ts
// HebrewBook). The mirror that used to sit here was a duplicate, not a transport envelope.

/// <summary>Result payload for <c>hbSearch</c>.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class HbSearchResult
{
    public List<HebrewBook> Books { get; set; } = new();

    /// <summary>A newer <c>hbSearch</c> started before this one finished: it was cancelled and
    /// <see cref="Books"/> is empty; the caller drops the answer.</summary>
    public bool Superseded { get; set; }
}

/// <summary>Args for <c>triggerHbDownload</c> / <c>restoreHbPdf</c> — download/serve a book's PDF
/// entirely in the service. <c>AllowDownload</c> false = restore-only (report a miss instead of
/// fetching), <c>IsOnline</c> false = skip the network attempt and report no-internet.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class HbDownloadArgs
{
    public string? BookId { get; set; }
    public string? LocalFolder { get; set; }
    public bool AllowDownload { get; set; } = true;
    public bool IsOnline { get; set; } = true;
}

/// <summary>Result of <c>triggerHbDownload</c> / <c>restoreHbPdf</c>: a capability <see cref="Handle"/>
/// for <c>GET /file/{h}</c> when the PDF resolved, or one of the miss reasons. <c>Redownload</c> is
/// set by restore when nothing is cached and the caller must re-run the download flow.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class HbDownloadResult
{
    public string Handle { get; set; } = "";
    /// <summary>The PDF's path on disk, set whenever <see cref="Handle"/> is. The dev page loads
    /// the file through <c>GET /file/{Handle}</c>; the hosted page has no HTTP host and asks its
    /// WebView2 host to serve this path from a virtual host instead.</summary>
    public string Path { get; set; } = "";
    public bool NotFound { get; set; }
    public bool NoInternet { get; set; }
    /// <summary>No source sent anything for too long.</summary>
    public bool Stalled { get; set; }
    public bool Redownload { get; set; }
    /// <summary>The download was aborted by the user (ביטול) — the caller closes the tab quietly,
    /// no error banner.</summary>
    public bool Cancelled { get; set; }
    public string? Error { get; set; }
    /// <summary>Full failure detail (exception ToString, HTTP status/content-type/final URL) for
    /// the webview console — never shown in the UI.</summary>
    public string? Detail { get; set; }
}

/// <summary>Args for <c>getHebrewBooksEditions</c>: a seforim.db book id.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class HebrewBooksEditionsArgs
{
    public int BookId { get; set; }
    /// <summary>User's HebrewBooks folder; null = the saved setting. Drives IsOnDisk.</summary>
    public string? LocalFolder { get; set; }
}

/// <summary>Result of <c>getHebrewBooksEditions</c>: the book's HebrewBooks scans, best first;
/// empty when it has none or the library in use has no Otzaria map.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class HebrewBooksEditionsResult
{
    public List<HebrewBooksEdition> Editions { get; set; } = new();
    /// <summary>Otzaria's own PDF of this tractate when the book is a Talmud Bavli tractate
    /// and the PDF is on disk; otherwise null.</summary>
    public string? TalmudPdfPath { get; set; }
    /// <summary>A tractate without its PDF whose library is not Otzaria's: the reader may download the scans.</summary>
    public bool TalmudPdfDownloadable { get; set; }
}

/// <summary>Args for <c>getScannedEditionTextBooks</c>: the PDF shown, by its HebrewBooks id or its path on disk.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ScannedEditionTextBooksArgs
{
    public string? HbId { get; set; }
    public string? FilePath { get; set; }
    /// <summary>The titles the PDF's name may stand for, best first: tried only when no edition record names its book.</summary>
    public List<string>? Names { get; set; }
}

/// <summary>Result of <c>getScannedEditionTextBooks</c>: the text books the PDF is an edition of, else the one
/// of its name; empty when none.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ScannedEditionTextBooksResult
{
    public List<global::KitveiHakodesh.Core.HebrewBooks.ScannedEditionTextBook> Books { get; set; } = new();
}

/// <summary>Args for <c>listUserEditions</c>.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ListUserEditionsArgs
{
    public int BookId { get; set; }
    /// <summary>User's HebrewBooks folder; null = the saved setting. Drives IsOnDisk of 'hb' rows.</summary>
    public string? LocalFolder { get; set; }
}


/// <summary>Result of <c>listUserEditions</c>: newest first.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ListUserEditionsResult
{
    public List<global::KitveiHakodesh.Core.UserEditions.UserEditionState> Editions { get; set; } = new();
}

/// <summary>Args for <c>addUserEdition</c>: kind 'file' needs FilePath, 'hb' needs HbId.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class AddUserEditionArgs
{
    public int BookId { get; set; }
    public string? Kind { get; set; }
    public string? FilePath { get; set; }
    public string? HbId { get; set; }
    public string? Title { get; set; }
}

/// <summary>Result of <c>addUserEdition</c>: the new row, or the existing duplicate; null when
/// no library is configured.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class AddUserEditionResult
{
    public global::KitveiHakodesh.Core.UserEditions.UserEditionState? Edition { get; set; }
}

/// <summary>Args for <c>removeUserEdition</c>.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class RemoveUserEditionArgs
{
    public long Id { get; set; }
}

/// <summary>Result of <c>removeUserEdition</c>.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class RemoveUserEditionResult
{
    public bool Ok { get; set; }
}

/// <summary>Args for <c>checkHbLocalFiles</c>.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class HbCheckLocalArgs
{
    public List<string>? BookIds { get; set; }
    public string? LocalFolder { get; set; }
}

/// <summary>Result of <c>checkHbLocalFiles</c>: the subset of ids present on disk.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class HbCheckLocalResult
{
    public List<string> ExistingIds { get; set; } = new();
}

/// <summary>Plain ok / not-found / error reply of the HebrewBooks calls (cancel, clear folder, ...).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class HbOkResult
{
    public bool Ok { get; set; }
    public bool NotFound { get; set; }
    public string? Error { get; set; }
}

/// <summary>Args for <c>hbDownloadProgress</c> — the book id whose in-flight download to poll.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class HbProgressArgs
{
    public string? BookId { get; set; }
}

/// <summary>Result of <c>hbDownloadProgress</c>. <c>Active</c> is false when no download is in
/// flight (done, or never started). <c>Total</c> 0 means the server sent no Content-Length, so
/// only <c>Received</c> is meaningful (show MB, not %).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class HbProgressResult
{
    public bool Active { get; set; }
    public long Received { get; set; }
    public long Total { get; set; }
}

/// <summary>Result of <c>localFileConversionProgress</c>: 1 starting Word, 2 opening the document,
/// 3 preparing it (the desktop app only), 4 writing the PDF; 0 = no conversion runs.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ConversionProgressResult
{
    public int Stage { get; set; }
}

/// <summary>Args for <c>displayLocalPaths</c>: the paths and, parallel, whether each is a folder.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class DisplayLocalPathsArgs
{
    public List<string>? Paths { get; set; }
    public List<bool>? IsFolder { get; set; }
}

/// <summary>Generic list-of-strings arg (e.g. <c>userSpaceRootTitles</c>).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class StringListArg
{
    public List<string>? Values { get; set; }
}

/// <summary>Generic single-string arg (e.g. <c>setHbLocalFolder</c>).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class StringArg
{
    public string? Value { get; set; }
}

/// <summary>Args for <c>globalSearch</c> (the quick search of the home and address bars): the query
/// with its source prefix already removed, HebrewBooks' local folder, and the cap per source.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class GlobalSearchArgs
{
    public string? Query { get; set; }
    /// <summary>The query as the file index spells it; empty = the same as <see cref="Query"/>.</summary>
    public string? FileQuery { get; set; }
    public string? LocalFolder { get; set; }
    /// <summary>Segments in the order the list shows them (0 catalog, 1 HebrewBooks, 2 files, 3 add-ins); empty = 0, 2, 3, 1.</summary>
    public int[]? SegmentOrder { get; set; }
    /// <summary>Bit mask of the segments the list shows (bit n = segment n); 0 = all.</summary>
    public int SegmentMask { get; set; }
    /// <summary>Which sources this call runs (bit n = segment n; files and add-ins are one source); 0 = all.
    /// The page asks each source in its own call, so a slow one never holds the others back.</summary>
    public int Sources { get; set; }
}

/// <summary>Args for <c>catalogSearch</c> (the book catalog page): the query and the shelves to narrow to (empty = the whole library).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class CatalogSearchArgs
{
    public string? Query { get; set; }
    public int[]? CategoryIds { get; set; }
    /// <summary>Rows the page draws in its first window: that many come with the answer (0 = the default).</summary>
    public int FirstRows { get; set; }
    /// <summary>Book titles only, no table-of-contents entries (the notebooks catalog).</summary>
    public bool BooksOnly { get; set; }
}

/// <summary>Args for <c>globalSearchRows</c>: rows [From, To) of an open quick search, over the segments in Mask.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class GlobalSearchRowsArgs
{
    public string? SearchId { get; set; }
    public int Mask { get; set; }
    public int From { get; set; }
    public int To { get; set; }
}

/// <summary>Args for <c>userSpaceSearch</c>: the query and the user's roots, in the user's order.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceSearchArgs
{
    public string? Query { get; set; }
    public List<UserSpaceRootArg>? Roots { get; set; }
}

/// <summary>Args for <c>userSpaceFolderTextSearchStart</c>: the folders to search without an index, the
/// folders and files under them the user unchecked, and the query.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderTextSearchStartArgs
{
    public string? Query { get; set; }
    public List<string>? Folders { get; set; }
    public List<string>? Skipped { get; set; }
    public bool MatchCase { get; set; }
    /// <summary>The "word distance" option: how many words may lie between the first and last word of a multi-word query.
    /// Null = no limit.</summary>
    public int? MaxWordDistance { get; set; }
    /// <summary>The "ordered" option: a multi-word query's words must appear in the typed order.</summary>
    public bool RequireOrdered { get; set; }
    /// <summary>Scopes this query already searched (a widened filter): their files are left out.</summary>
    public List<global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderTextSearchScope>? Searched { get; set; }
    /// <summary>Continue an earlier search of the same listing: its first this many files are not read again.</summary>
    public int SkipFiles { get; set; }
    /// <summary>Search just these files (the ones a change scan found), not the folders.</summary>
    public List<string>? OnlyFiles { get; set; }
    /// <summary>The listing's file the earlier run's prefix ended on; when it is not at that place now, nothing is skipped.</summary>
    public string? SkipAfterPath { get; set; }
}

/// <summary>Args for <c>userSpaceFolderChangeMarker</c> / <c>userSpaceFolderChangeScan</c>: the scope, and for a scan the marker
/// taken when the stored results were read and the files those results have hits in.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderChangeArgs
{
    public List<string>? Folders { get; set; }
    public List<string>? Skipped { get; set; }
    public global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderChangeMarker? Marker { get; set; }
    public List<string>? KnownPaths { get; set; }
}

/// <summary>Args for <c>userSpaceFolderTextSearchPoll</c> / <c>userSpaceFolderTextSearchCancel</c>.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderTextSearchPollArgs
{
    public string? SearchId { get; set; }
    public int FromFile { get; set; }
}

/// <summary>Args for <c>userSpaceFolderIndexUpdateFile</c>: a file of an indexed folder, by its path.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexFileArgs
{
    public string? Path { get; set; }
}

/// <summary>Args for <c>userSpaceFolderIndexAdd</c> / <c>userSpaceFolderIndexRemove</c> / <c>userSpaceFolderIndexUnsearchableFiles</c>: a computer folder.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexFolderArgs
{
    public string? Folder { get; set; }
    /// <summary>userSpaceFolderIndexAdd / the location calls: which place (Core UserSpaceFolderIndexLocations: "userSpace" | "hebrewBooks").</summary>
    public string? Location { get; set; }
    /// <summary>userSpaceFolderIndexSetPaused: pause (true) or resume (false).</summary>
    public bool Paused { get; set; }
}

/// <summary>Args for <c>userSpaceFolderIndexImport</c>: the index to copy, the folder here that holds its files, and whether that folder's present index may go.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexImportArgs
{
    public string? Source { get; set; }
    public string? Folder { get; set; }
    public bool Replace { get; set; }
}

/// <summary>Args for <c>userSpaceFolderIndexSearchStream</c>: the library full-text search's options and the folders searched together; <c>userSpaceFolderIndexStamp</c>: the folders only.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexSearchArgs
{
    public global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexSearchOptions? Options { get; set; }
    public List<string>? Folders { get; set; }
}

/// <summary>One UserSpace root: a catalog category id OR an absolute folder path.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceRootArg
{
    public int? CategoryId { get; set; }
    public string? Folder { get; set; }
    /// <summary>A folder kept by its drive's identity (not the system drive): found whatever letter the drive has now.</summary>
    public global::KitveiHakodesh.Core.LocalFiles.LocalVolumeFolder? Volume { get; set; }
}

/// <summary>Args for <c>setUserSpaceVolumeFolders</c> / <c>resolveUserSpaceVolumeFolders</c>: user-space folders kept by drive identity.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceVolumeFoldersArgs
{
    public List<global::KitveiHakodesh.Core.LocalFiles.LocalVolumeFolder>? Folders { get; set; }
}

/// <summary>Result of <c>resolveUserSpaceVolumeFolders</c>: each folder under its drive's current letter, "" while not connected.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceVolumeFoldersResult
{
    public List<string> Paths { get; set; } = new();
}

/// <summary>A frame of <c>userSpaceVolumesStream</c>: the volumes changed (a drive plugged in, pulled or given another letter).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceVolumesChangedFrame
{
    public long Version { get; set; }
}

/// <summary>Generic single-string result (e.g. <c>getHbLocalFolder</c>).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class StringResult
{
    public string Value { get; set; } = "";
}

/// <summary>Result of <c>getUpdateStatus</c> / <c>checkForUpdateNow</c>: whether a newer release
/// is downloaded and ready to install, and the version installed now.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UpdateStatusResult
{
    public bool Ready { get; set; }
    public string Version { get; set; } = "";
    /// <summary>The installer's stamp; "" when this is not an installed copy.</summary>
    public string InstalledVersion { get; set; } = "";
    /// <summary><c>checkForUpdateNow</c> only: why the check could not run or failed; "" when it ran.</summary>
    public string CheckError { get; set; } = "";
}

/// <summary>One frame of <c>updateProgressStream</c>: the release being downloaded now ("" when
/// none) with its bytes so far, and the downloaded update ready to install ("" when none).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UpdateProgressFrame
{
    public string DownloadingVersion { get; set; } = "";
    public long Received { get; set; }
    public long Total { get; set; }
    public string ReadyVersion { get; set; } = "";
}

/// <summary>Args for <c>registerOwner</c> / <c>releaseOwner</c>: a host process using this console
/// instance (see Http/OwnerWatcher).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class OwnerArgs
{
    public int Pid { get; set; }
}

/// <summary>Generic single-bool arg (e.g. <c>setTurnOffUpdates</c>).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BoolArg
{
    public bool Value { get; set; }
}

/// <summary>Generic single-bool result (e.g. <c>getTurnOffUpdates</c>).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BoolResult
{
    public bool Value { get; set; }
}

// ── Bibliography (seforim.db) ─────────────────────────────────────

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BibliographySearchArgs
{
    public string? Query { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BibliographyIdsResult
{
    public List<int> BookIds { get; set; } = new();
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookPublicationsResult
{
    public List<global::KitveiHakodesh.Core.SeforimDb.BookPublicationRow> Rows { get; set; } = new();
}

// ── Biographies (Biographies.db) ─────────────────────────────────

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BiographiesSearchArgs
{
    public string? Query { get; set; }
    /// <summary>Keep one era; null for all.</summary>
    public int? EraId { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BiographiesIdsResult
{
    public List<int> Ids { get; set; } = new();
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BiographiesCardsArgs
{
    public List<int>? Ids { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BiographiesCardsResult
{
    public List<global::KitveiHakodesh.Core.Biographies.BiographyCard> Cards { get; set; } = new();
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BiographiesDetailsArgs
{
    public int Id { get; set; }
}

/// <summary>The biography entry of a book's author; null when none is found for sure.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BookBiographyResult
{
    public int? Id { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class BiographiesDetailsResult
{
    /// <summary>Null when there is no such entry.</summary>
    public global::KitveiHakodesh.Core.Biographies.BiographyDetails? Details { get; set; }
}

// ── Daily learning ──────────────────────────────────────────────

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class DailyLearningTargetsArgs
{
    public List<global::KitveiHakodesh.Core.SeforimDb.DailyLearningTarget>? Targets { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class DailyLearningPlacesResult
{
    public List<global::KitveiHakodesh.Core.SeforimDb.DailyLearningPlace> Places { get; set; } = new();
}

// ── Dictionary (Dictionary.db) ──────────────────────────────────

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class DictTermArgs
{
    public string? Term { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class DictCandidatesArgs
{
    public List<string>? Candidates { get; set; }
}

// ── Offline nikud (Word add-in Nakdan pane) ─────────────────────

/// <summary>Args for <c>nakdanVowelize</c>: undotted text; the reply is the same text with nikud.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class NakdanVowelizeArgs
{
    public string? Text { get; set; }
}

/// <summary>Args for <c>nakdanWordOptions</c>: the word of <see cref="Length"/> characters at <see cref="Offset"/> in <see cref="Context"/>
/// (which may carry nikud); the reply is a list of vowelings, most likely first.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class NakdanWordOptionsArgs
{
    public string? Context { get; set; }
    public int Offset { get; set; }
    public int Length { get; set; }
}

/// <summary>The book-view abbreviation tooltip: the candidate that matched (null = none) and its senses.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class DictAbbrevResult
{
    public string? Matched { get; set; }
    public List<global::KitveiHakodesh.Core.Dictionary.DictionarySense> Rows { get; set; } = new();
}

/// <summary>Builds the MessagePack response envelope. Ok wraps the op's already-serialized
/// result bytes (nested bin); Err carries the message.</summary>
internal static class RpcResponse
{
    // Every reply also carries the errors handled since the last one: Core's and the service's
    // (HandledErrorLog) and the libraries' own queues. Null when there are none.
    private static List<string>? AllHandledErrors()
    {
        var all = HandledErrorLog.Drain() ?? new List<string>();
        all.AddRange(global::FtsLib.HandledErrors.Drain());
        all.AddRange(global::DocConvertLib.HandledErrors.Drain());
        return all.Count == 0 ? null : all;
    }

    public static byte[] Ok(byte[]? resultBytes) => MsgPack.Ser(new RpcEnvelope { Ok = true, Result = resultBytes, HandledErrors = AllHandledErrors() });

    /// <summary>A reply that carries an op-level failure in its result (e.g. Error = ex.Message):
    /// the whole exception rides on the envelope so the client console still shows it.</summary>
    public static byte[] OkWithFailure(byte[]? resultBytes, string op, Exception ex) =>
        MsgPack.Ser(new RpcEnvelope { Ok = true, Result = resultBytes, Detail = $"op '{op}' failed:\n{ex}", HandledErrors = AllHandledErrors() });

    public static byte[] Err(string message, string? detail = null) =>
        MsgPack.Ser(new RpcEnvelope { Ok = false, Error = message, Detail = detail, HandledErrors = AllHandledErrors() });

    /// <summary>
    /// An op threw: short message for callers, the whole exception for the console; a typed error (Core
    /// ITypedServiceError, itself or an inner exception) also its code and fields.
    /// </summary>
    public static byte[] Err(string op, Exception ex)
    {
        global::KitveiHakodesh.Core.ITypedServiceError? typed = null;
        for (Exception? at = ex; at is not null && typed is null; at = at.InnerException) typed = at as global::KitveiHakodesh.Core.ITypedServiceError;
        return MsgPack.Ser(new RpcEnvelope
        {
            Ok = false, Error = ex.Message, Detail = $"op '{op}' threw:\n{ex}", HandledErrors = AllHandledErrors(),
            ErrorCode = typed?.ErrorCode,
            ErrorData = typed is null ? null : new Dictionary<string, string>(typed.ErrorData),
        });
    }
}


/// <summary>Args of the daily-learning log ops (<c>dailyLearningDays/Mark/Unmark</c>); date = yyyy-MM-dd.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class DailyLearningLogArgs
{
    public string Date { get; set; } = "";
    public string Cycle { get; set; } = "";
    public string Place { get; set; } = "";
    /// <summary>0 = the portion itself; 1..4 = that review of it (counted on the portion's own day).</summary>
    public int Review { get; set; }
    /// <summary>dailyLearningDays: the dates (yyyy-MM-dd) to read.</summary>
    public List<string>? Dates { get; set; }
}

/// <summary>Args of <c>findBooksByName</c>: groups of names, each tried in order.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class FindBooksByNameArgs
{
    public List<List<global::KitveiHakodesh.Core.SeforimDb.BookNameQuery>> Groups { get; set; } = [];
}

/// <summary>Result of <c>findBooksByName</c>: one book id per group, 0 when none is in the library.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class FindBooksByNameResult
{
    public List<int> BookIds { get; set; } = [];
}

/// <summary>Args of <c>remindersList</c>: the reminders between two dates (yyyy-MM-dd, both included).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class RemindersListArgs
{
    public string From { get; set; } = "";
    public string To { get; set; } = "";
}

/// <summary>Args for the lossless PDF compression ops (<c>pdfCompress*</c>): a file or folder path
/// for the stream / listFolder, else the job id.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfCompressArgs
{
    public string? Path { get; set; }
    public string? JobId { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfCompressListResult
{
    public List<string> Files { get; set; } = [];
    public string? Error { get; set; }
}

// ── Semantic search (Core SemanticSearch) ─────────────────────────

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticGradesArgs
{
    public string Query { get; set; } = "";
}

/// <summary>The grades of one query: parallel arrays, line id and grade (3 / 2 / 0).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticGradesResult
{
    public long[] LineIds { get; set; } = [];
    public int[] Grades { get; set; } = [];
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticConsentArgs
{
    public bool Consent { get; set; }
    public bool Publish { get; set; }
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticFeedbackSendResult
{
    public int Sent { get; set; }
    /// <summary>"" = done; else why not, worded by the page (fullTextSearch.semantic.feedbackError.*): network, failed.</summary>
    public string ErrorCode { get; set; } = "";
    /// <summary>For the log.</summary>
    public string Error { get; set; } = "";

    /// <summary>No answer at all (offline, a timeout) is the network; an answer that refuses is not.</summary>
    internal static string CodeOf(Exception e) => e is HttpRequestException { StatusCode: null } or TaskCanceledException ? "network" : "failed";
}

[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ErrorReportPostArgs
{
    public string Body { get; set; } = "";
}

/// <summary>The collector's answer to a mistake report; Status 0 = not reached.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class ErrorReportPostResult
{
    public int Status { get; set; }
    public string Body { get; set; } = "";
    public string Error { get; set; } = "";
}

/// <summary>The semantic pack was deleted: bytes freed, or why not.</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticRemoveResult
{
    public long Freed { get; set; }
    /// <summary>"" = done; else why not, worded by the page (fullTextSearch.semantic.removeError.*): inUse, busy, notOurs, noLibrary.</summary>
    public string ErrorCode { get; set; } = "";
    /// <summary>For the log.</summary>
    public string Error { get; set; } = "";
}
