using KitveiHakodeshService.Catalog;
using KitveiHakodesh.Core.DailyLearning;
using KitveiHakodesh.Core.Reminders;
using KitveiHakodesh.Core.Settings;
using KitveiHakodesh.Core.SeforimLibraryDownload;
using KitveiHakodesh.Core.HebrewBooks;
using KitveiHakodesh.Core.LocalFiles;
using KitveiHakodesh.Core.LocalFiles.Explorer;
using KitveiHakodesh.Core.WordDocuments;
using KitveiHakodesh.Core.FastDocView;
using KitveiHakodeshService.Dictionary;
using KitveiHakodeshService.HebrewBooks;
using KitveiHakodeshService.Http;
using KitveiHakodeshService.LocalFiles;
using KitveiHakodeshService.SeforimDb;
using KitveiHakodeshService.UserSettings;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodeshService.Ipc;

/// <summary>
/// Routes a decoded RPC request to the owning handler and returns the
/// serialized response envelope. This is the single place ops are registered —
/// each future capability adds one case here.
/// </summary>
public sealed class Dispatcher(
    LocalFileIndexService locator,
    HebrewBooksService hebrewBooks,
    DictionaryService dictionary,
    KitveiHakodeshService.Biographies.BiographiesService biographies,
    SeforimDbService seforim,
    FullTextSearchService fts,
    CatalogTocSearchService catalogToc,
    UserSettingsService userSettings,
    HttpHostState httpState,
    LocalFileGrants localFileGrants,
    global::KitveiHakodesh.Core.FastDocView.FastDocViewOpenDocuments fastDocViewDocuments,
    global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexes userSpaceFolderIndexes,
    global::KitveiHakodesh.Core.WebsiteIcons.WebsiteIconCache websiteIcons,
    KitveiHakodeshService.Pdf.WordConversionService wordConversion,
    KitveiHakodeshService.Http.OwnerRegistry owners,
    KitveiHakodeshService.KitveiHakodesh.Updater updater,
    SeforimLibraryDownloadService libraryDownload,
    KitveiHakodeshService.SemanticSearch.SemanticSearchService semantic,
    IHostApplicationLifetime lifetime,
    ILogger<Dispatcher> logger)
{
    /// <summary>An update that replaced an extra library's file re-indexes it (the index stamp names each library's
    /// size and time, so the check below sees the change).</summary>
    private readonly Action<int> _onLibraryInstalled = HookLibraryInstalled(fts, catalogToc, logger);

    private static Action<int> HookLibraryInstalled(FullTextSearchService search, CatalogTocSearchService catalog, ILogger<Dispatcher> log)
    {
        Action<int> handler = slot =>
        {
            _ = Task.Run(() =>
            {
                try { search.RebuildIfDbChanged(); }
                catch (Exception ex) { log.LogError(ex, "full-text index rebuild after a library update failed"); }
                try { catalog.RebuildIfDbChanged(); }
                catch (Exception ex) { log.LogError(ex, "catalog index rebuild after a library update failed"); }
            });
        };
        global::KitveiHakodesh.Core.SeforimDb.SeforimDbQueries.AdditionalLibraryInstalled += handler;
        return handler;
    }

    /// <summary>One id per process: a DB-path change restarts the service and the page waits
    /// until a reply carries a DIFFERENT id before it reloads (see DbPathResult.InstanceId).</summary>
    private static readonly string InstanceId = Guid.NewGuid().ToString("N");

    /// <summary>The running folder searches (no index); the dispatcher is a singleton, so they live as long as the service.</summary>
    private readonly global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderTextSearch userSpaceFolderTextSearch = new();
    private readonly global::KitveiHakodesh.Core.QuickSearch.GlobalQuickSearchSessions globalSearchSessions = new();
    /// <summary>Lossless PDF compression jobs (Core PdfCompressJobs); the ops below only translate.</summary>
    private readonly global::KitveiHakodesh.Core.PdfCompress.PdfCompressJobs pdfCompress = new();
    /// <summary>Running in-book / commentary substring searches by the page's search id (linesSubstringSearchCancel).</summary>
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, CancellationTokenSource> runningSubstringSearches = new(StringComparer.Ordinal);

    /// <summary>Ops a host sends on a timer or to poll state, not because the user did
    /// something. They never touch the idle clock (see DispatchAsync).</summary>
    private static bool IsHousekeepingOp(string op) => op is
        "ping" or "getHttpPort" or "registerOwner" or "releaseOwner" or "stopIfUnowned"
        or "getSeforimDbPath" or "getFtsIndexFolder" or "getUpdateStatus"
        or "ftsIndexingStatus" or "catalogTocStatus" or "localFileIndexStatus" or "hbDownloadProgress"
        or "indexBuildReasons" or "seforimLibraryDownloadStatus" or "localFileConversionProgress" or "fastDocViewWatch";

    /// <param name="clientGone">Completes when the asking client closes its connection (or the token cancels); null when not known.</param>
    public async Task<byte[]> DispatchAsync(byte[] request, CancellationToken ct, Func<CancellationToken, Task>? clientGone = null)
    {
        RpcRequest? req;
        try
        {
            req = MessagePack.MessagePackSerializer.Deserialize<RpcRequest>(request, MsgPack.Options);
        }
        catch (Exception ex)
        {
            return RpcResponse.Err("Invalid request: " + ex.Message, ex.ToString());
        }

        if (req is null || string.IsNullOrEmpty(req.Op))
            return RpcResponse.Err("Missing 'op'.");

        // Re-arm the idle memory trimmer on real work only. An open app sends housekeeping on
        // timers (owner heartbeat every 30 s, DB-health poll every 5 s, status polls); counting
        // those as activity meant an open-but-idle app never let the trim run (80-100 MB kept).
        if (!IsHousekeepingOp(req.Op)) IdleMemoryTrimmer.Touch();

        // A Windows service lives in session 0: no desktop, no user Word, no shell. The hosts do
        // those themselves; a request that still arrives here is answered, not left to hang.
        if ((Hosting.WindowsServiceMode.IsWindowsService && Hosting.WindowsServiceMode.IsDesktopOnlyOp(req.Op)) || Hosting.WindowsServiceMode.IsRefusedOutsideDev(req.Op))
            return RpcResponse.Err(Hosting.WindowsServiceMode.DesktopOnlyOpError(req.Op));

        // The calendar library (kleikodesh_calendar.dll): "calendar.<method>", arguments and answer
        // passed through as MessagePack (Calendar/CalendarLibrary.Rpc; methods in calendar-rs/core/src/api.rs).
        if (req.Op.StartsWith("calendar.", StringComparison.Ordinal))
        {
            try { return Calendar.CalendarLibrary.Rpc(req.Op["calendar.".Length..], req.Args); }
            catch (Exception ex) { return RpcResponse.Err(req.Op, ex); }
        }

        try
        {
            switch (req.Op)
            {
                case "ping":
                    return RpcResponse.Ok(MsgPack.Ser(new PongResult()));

                // The loopback HTTP host's port AND bearer token, handed to the spawner over
                // this PRIVATE pipe (never a file). Awaits the bind so an early call doesn't
                // see 0. The pipe's ACL is what scopes who can get these; the token is then
                // required on every HTTP data request, making the localhost endpoint an
                // enforced boundary. NOTE: this op must never be exposed over HTTP itself —
                // it is, but answering it requires already having the token, so it leaks
                // nothing new to an unauthenticated caller (the 401 gate runs first).
                case "getHttpPort":
                    return RpcResponse.Ok(MsgPack.Ser(new HttpPortResult
                    {
                        Port = await httpState.GetPortAsync(ct),
                        Token = httpState.Token,
                    }));

                // Authorize a local file for serving over GET /file. Fully validates the path
                // (absolute, no traversal, no UNC/device, allowed extension, exists) and mints
                // an unguessable capability handle — the ONLY way a path becomes servable. This
                // op is token-gated on the HTTP host, so a caller must already be authenticated
                // to obtain a handle; GET /file then serves strictly by handle (no raw paths).
                //
                // For HTML files, a FOLDER grant is also minted so the browser can load sibling
                // CSS/JS/image assets. The URL returned uses the folder handle:
                //   /khs-file/<folderHandle>/filename.html
                // This mirrors the hosted mode's SetVirtualHostNameToFolderMapping which already
                // serves the whole containing folder. The file-scoped handle is still returned
                // but is not needed when a folder handle is present.
                //
                // manifest.json next to an HTML file marks it as an Otzaria addin — the Vue
                // HtmlViewPage activates the addin bridge when IsOtzariaAddin is true.
                case "openLocalFile":
                {
                    var a = MsgPack.De<OpenLocalFileArgs>(req.Args);
                    if (!localFileGrants.TryValidateSource(a.FilePath, out string full, out bool needsConvert, out string error))
                        return RpcResponse.Ok(MsgPack.Ser(new OpenLocalFileResult { Error = error }));

                    // Word-family types are rendered first — PDF via Word, or the Office-free
                    // OOXML→HTML fallback (wiki-style footnotes) when Word is unavailable. The
                    // FileName's extension (.pdf/.html) tells the client which viewer to use.
                    string servePath = full;
                    bool renderedAsHtml = false;
                    if (needsConvert)
                    {
                        try { (servePath, renderedAsHtml) = await wordConversion.RenderAsync(full, ct); }
                        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
                        {
                            // User pressed ביטול — abort quietly (partial output already deleted).
                            return RpcResponse.Ok(MsgPack.Ser(new OpenLocalFileResult { Cancelled = true }));
                        }
                        catch (Exception ex)
                        {
                            return RpcResponse.OkWithFailure(MsgPack.Ser(new OpenLocalFileResult { Error = ex.Message }), req.Op, ex);
                        }
                    }
                    string fileName = LocalFileOpenRules.ServedFileName(full, needsConvert, renderedAsHtml);

                    string fileHandle = localFileGrants.Grant(servePath);
                    bool isHtmlFile = LocalFileOpenRules.IsHtml(fileName);

                    // Folder grant for HTML so siblings (CSS/JS/images) load correctly.
                    string folderHandle = "";
                    bool isOtzariaAddin = false;
                    if (isHtmlFile)
                    {
                        string folder = LocalFileOpenRules.AssetFolderOf(full);
                        folderHandle = localFileGrants.GrantFolder(folder);
                        isOtzariaAddin = LocalFileOpenRules.IsOtzariaAddinFolder(folder);
                    }

                    // The page loads it through the dev server's /khs-file proxy (service path /file/...):
                    // HTML by its folder grant so sibling files load, everything else by its own grant.
                    string url = isHtmlFile && folderHandle.Length > 0
                        ? "/khs-file/" + folderHandle + "/" + Uri.EscapeDataString(fileName)
                        : "/khs-file/" + fileHandle;
                    return RpcResponse.Ok(MsgPack.Ser(new OpenLocalFileResult
                    {
                        Url = url,
                        Kind = isHtmlFile ? "html" : "pdf",
                        Handle = fileHandle,
                        FileName = fileName,
                        FolderHandle = folderHandle,
                        IsOtzariaAddin = isOtzariaAddin,
                    }));
                }

                // FastDocView: a Word-family / OpenDocument / RTF / text file read in windows of
                // blocks (Core FastDocView/). Only rendered windows travel, never the whole file.
                // A changed file or an unknown id throws FastDocViewSourceChangedException, whose
                // message the page recognises and reopens on.
                case "fastDocViewOpen":
                {
                    var a = MsgPack.De<FastDocViewOpenArgs>(req.Args);
                    if (!localFileGrants.TryValidateFastDocViewSource(a.Path, out string full, out string error))
                    {
                        // a moved / deleted file and a type we do not read get the page's translated message too
                        string? code = error switch
                        {
                            "file not found" => global::KitveiHakodesh.Core.FastDocView.FastDocViewOpenFailedException.NotFound,
                            "file type not allowed" => global::KitveiHakodesh.Core.FastDocView.FastDocViewOpenFailedException.Unsupported,
                            _ => null,
                        };
                        return RpcResponse.Err(code is null ? error : global::KitveiHakodesh.Core.FastDocView.FastDocViewOpenFailedException.MessageFor(code, error));
                    }
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.Open(full, a.OpenId, ct)));
                }
                // Editing an open .docx (notebooks): edits, undo / redo, the crash journal, save (replies with the reopened document).
                case "fastDocViewEdit":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.Edit(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewEditArgs>(req.Args))));
                case "fastDocViewFind":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.Find(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewFindArgs>(req.Args))));
                case "fastDocViewFindPlain":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.FindPlain(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewFindPlainArgs>(req.Args))));
                case "fastDocViewCellPlaces":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.CellPlaces(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewCellPlacesArgs>(req.Args))));
                case "fastDocViewFindTexts":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.FindTexts(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewFindTextsArgs>(req.Args))));
                case "fastDocViewFindPlaces":
                    return RpcResponse.Ok(MsgPack.SerList(fastDocViewDocuments.FindPlaces(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewFindPlacesArgs>(req.Args))));
                case "fastDocViewParagraphText":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewParagraphTextArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.ParagraphText(a.DocumentId, a.Block, a.KeepsCodes)));
                }
                case "fastDocViewParagraphLooks":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.ParagraphLooks(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewParagraphLooksArgs>(req.Args))));
                case "fastDocViewEditHistory":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.EditHistory(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewEditHistoryArgs>(req.Args))));
                case "fastDocViewQuickStyles":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.QuickStyles(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewQuickStylesArgs>(req.Args))));
                case "fastDocViewNoteProperties":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.NoteProperties(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewNotePropertiesArgs>(req.Args))));
                case "fastDocViewNoteText":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.NoteText(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewNoteTextArgs>(req.Args))));
                case "fastDocViewHeaderFooterText":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.HeaderFooterText(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewHeaderFooterTextArgs>(req.Args))));
                case "fastDocViewHeaderFooterState":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.HeaderFooterState(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewHeaderFooterStateArgs>(req.Args))));
                case "fastDocViewSelectionCopy":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.SelectionCopy(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewSelectionCopyArgs>(req.Args))));
                case "fastDocViewSaveEditsAsCopy":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.SaveEditsAsCopy(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewSaveCopyArgs>(req.Args))));
                case "fastDocViewSaveEdits":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.SaveEdits(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewSaveEditsArgs>(req.Args))));
                case "fastDocViewKeptVersions":
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.FastDocView.FastDocViewKeptVersions.Ask(MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewKeptVersionsArgs>(req.Args))));
                // A book's notebook file under the user's notebooks folder; made (folders + empty notebook) on the first typed character.
                case "notebookFile":
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.Notebooks.NotebookFiles.Locate(MsgPack.De<global::KitveiHakodesh.Core.Notebooks.NotebookFileArgs>(req.Args))));
                // The user changed the notebooks folder in Settings and chose to move the notebooks along.
                case "notebooksMoveTo":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.Notebooks.NotebooksMoveArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await Task.Run(() => global::KitveiHakodesh.Core.Notebooks.NotebookFiles.MoveTo(a), ct)));
                }
                // Notebook backup to Google Drive (one-way; Core NotebookBackupCommands): status, connect, disconnect, back up, restore.
                case "notebookBackupStatus":
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.Notebooks.NotebookBackupCommands.Status()));
                case "notebookBackupSignIn":
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.Notebooks.NotebookBackupCommands.SignIn()));
                case "notebookBackupSignOut":
                    return RpcResponse.Ok(MsgPack.Ser(await global::KitveiHakodesh.Core.Notebooks.NotebookBackupCommands.SignOutAsync(ct)));
                case "notebookBackupRun":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.Notebooks.NotebookBackupFolderArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await Task.Run(() => global::KitveiHakodesh.Core.Notebooks.NotebookBackupCommands.RunAsync(a, CancellationToken.None), ct)));
                }
                case "notebookBackupComputers":
                    return RpcResponse.Ok(MsgPack.Ser(await global::KitveiHakodesh.Core.Notebooks.NotebookBackupCommands.ComputersAsync(ct)));
                case "notebookBackupRestore":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.Notebooks.NotebookBackupRestoreArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await Task.Run(() => global::KitveiHakodesh.Core.Notebooks.NotebookBackupCommands.RestoreAsync(a, ct), ct)));
                }
                // Spell checking (notebooks): Windows' own checker, the user's installed dictionaries (Core SpellCheck).
                case "spellCheck":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SpellCheck.SpellCheckArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await Task.Run(() => global::KitveiHakodesh.Core.SpellCheck.WindowsSpellChecker.CheckTexts(a), ct)));
                }
                case "spellSuggest":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SpellCheck.SpellSuggestArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await Task.Run(() => global::KitveiHakodesh.Core.SpellCheck.WindowsSpellChecker.Suggest(a), ct)));
                }
                case "fastDocViewCancelOpen":
                    fastDocViewDocuments.CancelOpen(MsgPack.De<FastDocViewCancelOpenArgs>(req.Args).OpenId);
                    return RpcResponse.Ok(MsgPack.Ser(new PongResult()));
                case "fastDocViewBlocks":
                {
                    var a = MsgPack.De<FastDocViewBlocksArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.Blocks(a.DocumentId, a.First, a.Count)));
                }
                case "fastDocViewNotes":
                {
                    var a = MsgPack.De<FastDocViewBlocksArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.SerList(fastDocViewDocuments.Notes(a.DocumentId, a.First, a.Count)));
                }
                case "fastDocViewNoteBlocks":
                {
                    var a = MsgPack.De<FastDocViewNoteBlocksArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.NoteBlocks(a.DocumentId, a.First)));
                }
                case "fastDocViewHeadings":
                    return RpcResponse.Ok(MsgPack.SerList(fastDocViewDocuments.Headings(MsgPack.De<FastDocViewDocumentArgs>(req.Args).DocumentId)));
                case "fastDocViewSearch":
                {
                    var a = MsgPack.De<FastDocViewSearchArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.Search(a.DocumentId, a.Query, a.MatchCase, a.FromBlock, a.MaxBlocks, a.Language, a.MaxWordDistance ?? int.MaxValue, a.RequireOrdered, a.Phrase)));
                }
                case "fastDocViewSearchBlocks":
                {
                    var a = MsgPack.De<FastDocViewSearchBlocksArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.SearchBlocks(a.DocumentId, a.Query, a.MatchCase, a.Blocks ?? [], a.Phrase)));
                }
                case "fastDocViewSearchNotes":
                {
                    var a = MsgPack.De<FastDocViewSearchNotesArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.SearchNotes(a.DocumentId, a.Query, a.MatchCase, a.FromNote, a.MaxNotes, a.Language, a.MaxWordDistance ?? int.MaxValue, a.RequireOrdered, a.Phrase)));
                }
                case "fastDocViewBookmark":
                {
                    var a = MsgPack.De<FastDocViewBookmarkArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.Bookmark(a.DocumentId, a.Name)));
                }
                case "toratEmetLinkTarget":
                {
                    var a = MsgPack.De<ToratEmetLinkTargetArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new ToratEmetLinkTargetResult { Path = a.UniqueId > 0 ? ToratEmetLinkTargets.FindById(a.FromPath, a.UniqueId) : ToratEmetLinkTargets.Find(a.FromPath, a.BookName) }));
                }
                case "fastDocViewPicture":
                {
                    // the hosted app's leg (its relay serves POST only); dev <img>s use GET /fast-doc-view-picture
                    // A missing picture, or one asked for after its document closed or changed, is an EMPTY
                    // result, not an error: the page keeps the sized empty box and logs nothing (one error per
                    // picture would flood the console); the block fetches, not pictures, drive a reopen.
                    var a = MsgPack.De<FastDocViewPictureArgs>(req.Args);
                    FastDocViewPicture? picture;
                    try { picture = fastDocViewDocuments.Picture(a.DocumentId, a.PictureId); }
                    catch (global::KitveiHakodesh.Core.FastDocView.FastDocViewSourceChangedException) { picture = null; }
                    return RpcResponse.Ok(picture is null ? null : MsgPack.Ser(picture));
                }
                case "websiteIcon":
                {
                    // Every app leg asks here (no GET route: a missing icon would be a failed <img> load).
                    // An icon that cannot be had is an EMPTY result, not an error: the page shows its globe.
                    var a = MsgPack.De<global::KitveiHakodesh.Core.WebsiteIcons.WebsiteIconArgs>(req.Args);
                    var icon = await websiteIcons.GetAsync(a.Url, ct);
                    return RpcResponse.Ok(icon is null ? null : MsgPack.Ser(icon));
                }
                case "websiteReachable":
                {
                    // The site's own server answering (not a filter's block page) - the icon's broken-link badge.
                    var a = MsgPack.De<global::KitveiHakodesh.Core.WebsiteIcons.WebsiteIconArgs>(req.Args);
                    bool reachable = await global::KitveiHakodesh.Core.WebsiteIcons.WebsiteReachabilityProbe.IsReachableAsync(a.Url, ct);
                    return RpcResponse.Ok(MsgPack.Ser(new global::KitveiHakodesh.Core.WebsiteIcons.WebsiteReachable { Reachable = reachable }));
                }
                // The Websites & add-ins page: Otzaria's installed addins, read from its plugins folder (no index wait).
                case "otzariaInstalledAddins":
                    return RpcResponse.Ok(MsgPack.SerList(global::KitveiHakodesh.Core.LocalFiles.OtzariaInstalledAddins.List()));
                case "otzariaAddinIcon":
                {
                    // An addin's own icon from its manifest.json; empty when it has none (the page shows the puzzle piece).
                    var a = MsgPack.De<global::KitveiHakodesh.Core.LocalFiles.OtzariaAddinIconArgs>(req.Args);
                    var icon = global::KitveiHakodesh.Core.LocalFiles.OtzariaAddinIcon.Read(a.Path);
                    return RpcResponse.Ok(icon is null ? null : MsgPack.Ser(icon));
                }
                case "fastDocViewSections":
                    return RpcResponse.Ok(MsgPack.SerList(fastDocViewDocuments.Sections(MsgPack.De<FastDocViewDocumentArgs>(req.Args).DocumentId)));
                case "fastDocViewPageSections":
                    return RpcResponse.Ok(MsgPack.SerList(fastDocViewDocuments.PageSections(MsgPack.De<FastDocViewDocumentArgs>(req.Args).DocumentId)));
                case "fastDocViewPagedLayoutLoad":
                {
                    var a = MsgPack.De<FastDocViewPagedLayoutArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.PagedLayoutLoad(a.DocumentId, a.Key)));
                }
                case "fastDocViewPagedLayoutSave":
                {
                    var a = MsgPack.De<FastDocViewPagedLayoutArgs>(req.Args);
                    fastDocViewDocuments.PagedLayoutSave(a.DocumentId, a.Key, a.Data);
                    return RpcResponse.Ok(MsgPack.Ser(new PongResult()));
                }
                case "fastDocViewHeaderFooter":
                {
                    var a = MsgPack.De<FastDocViewHeaderFooterArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.HeaderFooter(a.DocumentId, a.Story)));
                }
                case "fastDocViewNoteKinds":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.NoteKinds(MsgPack.De<FastDocViewDocumentArgs>(req.Args).DocumentId)));
                case "fastDocViewWeights":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.Weights(MsgPack.De<FastDocViewDocumentArgs>(req.Args).DocumentId)));
                case "fastDocViewScan":
                {
                    var a = MsgPack.De<FastDocViewScanArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.Scan(a.DocumentId, a.Blocks, a.SectionsVersion)));
                }
                case "fastDocViewWatch":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.FastDocView.FastDocViewWatchArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await fastDocViewDocuments.WatchFile(a.DocumentId, a.Seen, ct).ConfigureAwait(false)));
                }
                case "fastDocViewProperties":
                    return RpcResponse.Ok(MsgPack.Ser(fastDocViewDocuments.Properties(MsgPack.De<FastDocViewDocumentArgs>(req.Args).DocumentId)));
                case "fastDocViewClose":
                    fastDocViewDocuments.Close(MsgPack.De<FastDocViewDocumentArgs>(req.Args).DocumentId);
                    return RpcResponse.Ok(MsgPack.Ser(new PongResult()));

                // Show the NATIVE open-file dialog on the service's desktop (dev's replacement for
                // the browser <input type=file>, which yields only a blob — no absolute path, so no
                // reload persistence). Returns just the chosen PATH; the client then authorizes it
                // through the normal openLocalFile op, so the capability model is unchanged —
                // picking a file grants nothing by itself.
                case "pickLocalFile":
                {
                    // An initial folder is optional: the home page's frequent-folder tiles send one,
                    // the plain open-file action sends an empty string.
                    var pickArgs = MsgPack.De<StringArg>(req.Args);
                    string? picked = await NativeFilePicker.PickAsync(
                        initialDir: pickArgs.Value ?? "");
                    return RpcResponse.Ok(MsgPack.Ser(picked is null
                        ? new PickLocalFileResult { Cancelled = true }
                        : new PickLocalFileResult { Path = picked, FileName = System.IO.Path.GetFileName(picked) }));
                }

                // PDF-only picker for the book view's scanned editions ("add a PDF from the computer").
                case "pickLocalPdf":
                {
                    string? pickedPdf = await NativeFilePicker.PickAsync(filter: NativeFilePicker.PdfFilter);
                    return RpcResponse.Ok(MsgPack.Ser(pickedPdf is null
                        ? new PickLocalFileResult { Cancelled = true }
                        : new PickLocalFileResult { Path = pickedPdf, FileName = System.IO.Path.GetFileName(pickedPdf) }));
                }

                // Database-file picker (SQLite files first), pick only: nothing is saved. The settings page's
                // "add a book library" - the dev counterpart of the hosted app's pickDbPath dialog.
                case "pickDatabaseFile":
                {
                    string? pickedDb = await NativeFilePicker.PickAsync(
                        NativeFilePicker.DatabaseFilter, NativeFilePicker.DatabaseDialogTitle);
                    return RpcResponse.Ok(MsgPack.Ser(pickedDb is null
                        ? new PickLocalFileResult { Cancelled = true }
                        : new PickLocalFileResult { Path = pickedDb, FileName = System.IO.Path.GetFileName(pickedDb) }));
                }

                // Show the NATIVE browse-for-folder dialog on the service's desktop. The browser has
                // no folder picker that yields an absolute path, so dev could not otherwise feed a
                // real folder to the settings page. Returns only the chosen PATH — no grant is
                // created and no bytes are served as a result of picking.
                case "pickFolder":
                {
                    var a = MsgPack.De<StringArg>(req.Args);
                    string title = string.IsNullOrWhiteSpace(a.Value) ? "בחר תיקייה" : a.Value!;
                    string? picked = await NativeFolderPicker.PickAsync(title);
                    return RpcResponse.Ok(MsgPack.Ser(picked is null
                        ? new PickFolderResult { Cancelled = true }
                        : new PickFolderResult { Path = picked }));
                }

                // Calendar reminders: one-off notifications kept by Windows itself (Core WindowsReminders).
                case "remindersList":
                {
                    var a = MsgPack.De<RemindersListArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(WindowsReminders.List(a.From, a.To)));
                }
                case "reminderSave":
                    return RpcResponse.Ok(MsgPack.Ser(WindowsReminders.Save(MsgPack.De<Reminder>(req.Args))));
                case "reminderDelete":
                    return RpcResponse.Ok(MsgPack.Ser(WindowsReminders.Delete(MsgPack.De<StringArg>(req.Args).Value ?? "")));

                // Daily-learning log: a sorted CSV in a folder the user picks (Core DailyLearningLog).
                case "dailyLearningDays":
                    return RpcResponse.Ok(MsgPack.Ser(DailyLearningLog.Days(MsgPack.De<DailyLearningLogArgs>(req.Args).Dates ?? [])));
                case "dailyLearningMark":
                {
                    var a = MsgPack.De<DailyLearningLogArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(DailyLearningLog.Mark(a.Date, a.Cycle, a.Place, a.Review)));
                }
                case "dailyLearningUnmark":
                {
                    var a = MsgPack.De<DailyLearningLogArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(DailyLearningLog.Unmark(a.Date, a.Cycle, a.Review)));
                }
                case "dailyLearningMoveTo":
                    return RpcResponse.Ok(MsgPack.Ser(DailyLearningLog.MoveTo(MsgPack.De<StringArg>(req.Args).Value ?? "")));

                // One level of a folder on disk for UserSpace's tree (Core LocalFolderListing).
                // Names only - opening a file still goes through openLocalFile's grant.
                case "listLocalFolder":
                {
                    var a = MsgPack.De<StringArg>(req.Args);
                    var listing = LocalFolderListing.List(a.Value ?? "");
                    return RpcResponse.Ok(MsgPack.Ser(new ListLocalFolderResult
                    {
                        Folders = listing.Folders,
                        Files = listing.Files,
                        FolderTitles = listing.FolderTitles,
                        FileTitles = listing.FileTitles,
                        FileDates = listing.FileDates,
                        Error = listing.Error,
                    }));
                }

                // Excluded folders for file search — persisted in excluded_folders.json BESIDE
                // the index directory (a reindex deletes that directory) via the SAME shared
                // LocalFileIndexExcludedFolders the hosted DocumentLocator service uses, so the
                // file format and the exclusion semantics are identical. The DIRECTORY is not:
                // each host resolves it from its own base directory, so this dev-only service
                // keeps its own list rather than editing the installed one. Applied at search
                // time, so an edit takes effect immediately with no reindex.
                case "getExcludedFolders":
                    return RpcResponse.Ok(MsgPack.Ser(new ExcludedFoldersResult
                    {
                        Folders = locator.GetExcludedFolders(),
                    }));

                case "setExcludedFolders":
                {
                    var a = MsgPack.De<ExcludedFoldersArgs>(req.Args);
                    try
                    {
                        locator.SetExcludedFolders(a.Folders ?? []);
                        return RpcResponse.Ok(MsgPack.Ser(new ExcludedFoldersResult
                        {
                            Folders = locator.GetExcludedFolders(),
                        }));
                    }
                    catch (Exception ex)
                    {
                        return RpcResponse.OkWithFailure(MsgPack.Ser(new ExcludedFoldersResult
                        {
                            Folders = locator.GetExcludedFolders(), Error = ex.Message,
                        }), req.Op, ex);
                    }
                }

                // The file explorer page (dev only: the app answers these itself, as the user) - Core ExplorerOperations.
                case "explorerList":
                {
                    var listing = await ExplorerOperations.List(MsgPack.De<ExplorerPathArgs>(req.Args).Path ?? "");
                    return RpcResponse.Ok(MsgPack.Ser(new ExplorerListResult
                    {
                        Entries = listing.Entries.ConvertAll(ExplorerEntryResult.Of),
                        Error = listing.Error,
                    }));
                }
                case "explorerPlaces":
                    return RpcResponse.Ok(MsgPack.Ser(new ExplorerPlacesResult
                    {
                        Places = (await ExplorerOperations.ListPlaces()).ConvertAll(p => new ExplorerPlaceResult { Path = p.Path, Name = p.Name, Kind = p.Kind }),
                    }));
                case "explorerNearest":
                    return RpcResponse.Ok(MsgPack.Ser(new ExplorerPathArgs { Path = await ExplorerOperations.Nearest(MsgPack.De<ExplorerPathArgs>(req.Args).Path ?? "") }));
                case "explorerDo":
                {
                    var a = MsgPack.De<ExplorerDoArgs>(req.Args);
                    var answer = await ExplorerActions.Do(new ExplorerAction { Kind = a.Kind ?? "", Folder = a.Folder ?? "", Paths = a.Paths ?? [], Text = a.Text ?? "", Id = a.Id, Flag = a.Flag });
                    return RpcResponse.Ok(MsgPack.Ser(new ExplorerDoResult
                    {
                        Ok = answer.Ok, Text = answer.Text, Version = answer.Version, IsWhole = answer.IsWhole,
                        Names = answer.Names.ConvertAll(n => new ExplorerChangedResult { Name = n.Name, IsOther = n.IsOther, CameOrWent = n.CameOrWent, Entry = n.Entry == null ? null : ExplorerEntryResult.Of(n.Entry) }),
                    }));
                }
                case "explorerIcon":
                {
                    var a = MsgPack.De<ExplorerIconArgs>(req.Args);
                    var (key, png) = await ExplorerOperations.Icon(a.Path ?? "", a.IsFolder, a.Pixels);
                    return RpcResponse.Ok(MsgPack.Ser(new ExplorerIconResult { Key = key, Png = png }));
                }

                // Hand a local file off to the OS's registered default program (shell-execute) —
                // the same op name and args as the hosted app's bridge action.
                // Token-gated like every /rpc op; the path is validated (absolute, canonical, no
                // UNC/device, exists) but ANY extension is allowed since the user is deliberately
                // launching the associated program. No bytes are served over HTTP as a result.
                case "openInDefaultApp":
                {
                    var a = MsgPack.De<OpenInDefaultAppArgs>(req.Args);
                    if (!localFileGrants.TryValidateForShellOpen(a.FilePath, out string full, out string error))
                        return RpcResponse.Ok(MsgPack.Ser(new OkOrErrorResult { Error = error }));
                    string? openError = LocalFileOpenRules.OpenInDefaultApp(full);
                    return RpcResponse.Ok(MsgPack.Ser(openError is null
                        ? new OkOrErrorResult { Ok = true }
                        : new OkOrErrorResult { Error = openError }));
                }

                // Show a local file in Explorer (selected) — same name and args as the hosted
                // "revealInFolder" bridge action. Same path checks as a shell-open.
                case "revealInFolder":
                {
                    var a = MsgPack.De<OpenInDefaultAppArgs>(req.Args);
                    if (!localFileGrants.TryValidateForShellOpen(a.FilePath, out string full, out string error))
                        return RpcResponse.Ok(MsgPack.Ser(new OkOrErrorResult { Error = error }));
                    string? revealError = LocalFileOpenRules.RevealInFolder(full);
                    return RpcResponse.Ok(MsgPack.Ser(revealError is null
                        ? new OkOrErrorResult { Ok = true }
                        : new OkOrErrorResult { Error = revealError }));
                }

                // Delete a notebook (dev only: the app does it itself, in the user's process) - the rules in Core.
                case "deleteNotebookFile":
                {
                    var a = MsgPack.De<DeleteNotebookFileArgs>(req.Args);
                    string? deleteError = NotebookFileDeletion.Delete(a.Folder, a.FilePath, a.Permanent);
                    return RpcResponse.Ok(MsgPack.Ser(new OkOrErrorResult { Ok = deleteError is null, Error = deleteError }));
                }

                // PDF viewer TOC autosave — the dev-mode equivalent of the hosted "writePdfTail"
                // bridge action. Same path checks as a shell-open, then Core's tail writer.
                case "writePdfTail":
                {
                    var a = MsgPack.De<WritePdfTailArgs>(req.Args);
                    if (!localFileGrants.TryValidateForShellOpen(a.Path, out string full, out string error))
                        return RpcResponse.Ok(MsgPack.Ser(new OkOrErrorResult { Error = error }));
                    string? writeError = PdfReadOnlyMark.Write(full, a.ClearReadOnly,
                        () => PdfIncrementalSaveWriter.WriteTail(full, a.Offset, a.Tail, a.Anchor, a.Length));
                    return RpcResponse.Ok(MsgPack.Ser(writeError is null
                        ? new OkOrErrorResult { Ok = true }
                        : new OkOrErrorResult { Error = writeError }));
                }

                // Lossless PDF compression (PDF viewer "Compress", and its folder batch): what happens to a checked result
                // of pdfCompressStream (Core PdfCompressJobs). Errors go back whole.
                case "pdfCompressCommit":
                case "pdfCompressDiscard":
                case "pdfCompressConfirm":
                case "pdfCompressUndo":
                {
                    string id = MsgPack.De<PdfCompressArgs>(req.Args).JobId ?? "";
                    try
                    {
                        switch (req.Op)
                        {
                            case "pdfCompressCommit": pdfCompress.Commit(id); break;
                            case "pdfCompressDiscard": pdfCompress.Discard(id); break;
                            case "pdfCompressConfirm": pdfCompress.Confirm(id); break;
                            default: pdfCompress.Undo(id); break;
                        }
                        return RpcResponse.Ok(MsgPack.Ser(new OkOrErrorResult { Ok = true }));
                    }
                    catch (Exception ex) { return RpcResponse.OkWithFailure(MsgPack.Ser(new OkOrErrorResult { Error = ex.ToString() }), req.Op, ex); }
                }
                case "pdfCompressListFolder":
                {
                    var a = MsgPack.De<PdfCompressArgs>(req.Args);
                    string p = (a.Path ?? "").Trim();
                    if (!Path.IsPathFullyQualified(p) || p.StartsWith(@"\\", StringComparison.Ordinal) || !Directory.Exists(p))
                        return RpcResponse.Ok(MsgPack.Ser(new PdfCompressListResult { Error = "folder not found" }));
                    try { return RpcResponse.Ok(MsgPack.Ser(new PdfCompressListResult { Files = global::KitveiHakodesh.Core.PdfCompress.PdfCompressJobs.ListFolder(Path.GetFullPath(p)) })); }
                    catch (Exception ex) { return RpcResponse.OkWithFailure(MsgPack.Ser(new PdfCompressListResult { Error = ex.ToString() }), req.Op, ex); }
                }

                // PDF viewer Save / page organizer save - the dev-mode equivalent of the hosted
                // "writePdfFile" bridge action: the whole file, written atomically (Core PdfFileWriter).
                case "writePdfFile":
                {
                    var a = MsgPack.De<WritePdfFileArgs>(req.Args);
                    if (!localFileGrants.TryValidateForShellOpen(a.Path, out string full, out string error))
                        return RpcResponse.Ok(MsgPack.Ser(new OkOrErrorResult { Error = error }));
                    string? writeError = PdfReadOnlyMark.Write(full, a.ClearReadOnly,
                        () => PdfFileWriter.Write(full, a.Bytes, mustExist: true));
                    return RpcResponse.Ok(MsgPack.Ser(writeError is null
                        ? new OkOrErrorResult { Ok = true }
                        : new OkOrErrorResult { Error = writeError }));
                }

                // Open assembled HTML as a new Word document — the dev-mode equivalent of the
                // hosted app's "exportToWord" bridge action (WordExporter.ExportCore). Word
                // imports HTML only by opening a file, so the service writes a temp .html named
                // after the book and opens it; the file stays put because Word holds it open.
                case "exportToWord":
                {
                    var a = MsgPack.De<ExportToWordArgs>(req.Args);
                    string? exportError = await WordDocumentExporter.ExportHtmlAsNewDocumentAsync(a.Html, a.Title, a.RequestId);
                    return RpcResponse.Ok(MsgPack.Ser(exportError is null ? new WordOpResult { Ok = true }
                        : exportError == WordDocumentExporter.CancelledResult ? new WordOpResult { Cancelled = true }
                        : new WordOpResult { Error = exportError }));
                }

                // Stop a running exportToWord / pasteIntoWord by its request id: a Word that call started
                // is ended; the user's own Word is never closed (an export's own document is closed once
                // it opens; a paste not yet begun is skipped, one Word has begun is left as Word made it).
                case "cancelWordExport":
                {
                    var a = MsgPack.De<CancelWordExportArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new CancelWordExportResult { Ok = WordDocumentExporter.CancelExport(a.RequestId) }));
                }

                // Paste the Windows clipboard into Word at the cursor — the dev-mode equivalent
                // of the hosted app's "pasteIntoWord" bridge action (WordExporter.PasteAtCursor).
                // The frontend has ALREADY put the formatted HTML on the clipboard via the copy
                // event, so nothing travels over the wire; this only drives Word. Reuses a running
                // Word instance when there is one and never Quits it, so the user is left looking
                // at their document. Runs on an STA thread inside PasteAsync.
                case "pasteIntoWord":
                {
                    var a = req.Args is { Length: > 0 } ? MsgPack.De<PasteIntoWordArgs>(req.Args) : new PasteIntoWordArgs();
                    string? error = await WordDocumentExporter.PasteClipboardAtCursorAsync(a.RequestId);
                    return RpcResponse.Ok(MsgPack.Ser(error is null ? new WordOpResult { Ok = true }
                        : error == WordDocumentExporter.CancelledResult ? new WordOpResult { Cancelled = true }
                        : new WordOpResult { Error = error }));
                }

                // Self-update, the user's decision: the app asks whether a downloaded update is ready,
                // asks the user, and on "install now" the service starts the installer as the user.
                case "getUpdateStatus":
                    return RpcResponse.Ok(MsgPack.Ser(ReadUpdateStatus()));

                // The settings page's "check now": the weekly pass, run on demand (download included,
                // so it can take minutes). Only the installed service updates - see UpdaterService.
                // Runs even while automatic updates are turned off: the user asked for it.
                case "checkForUpdateNow":
                {
                    string checkError = "";
                    Exception? checkException = null;
                    if (!Hosting.WindowsServiceMode.IsInstalledCopy)
                        checkError = "updates are checked only by the installed copy";
                    else
                    {
                        try { await updater.FindOrDownloadNewerInstallerAsync(ct, waitForAddin: true); }
                        catch (OperationCanceledException) { throw; }
                        catch (Exception ex)
                        {
                            logger.LogWarning(ex, "Update check (on demand) failed");
                            checkError = ex.Message;
                            checkException = ex;
                        }
                    }
                    UpdateStatusResult status = ReadUpdateStatus(userAsked: true);
                    status.CheckError = checkError;
                    return checkException is null
                        ? RpcResponse.Ok(MsgPack.Ser(status))
                        : RpcResponse.OkWithFailure(MsgPack.Ser(status), req.Op, checkException);
                }
                case "installUpdate":
                {
                    // A dev build or an unzipped copy never starts the installer (see UpdaterService).
                    if (!Hosting.WindowsServiceMode.IsInstalledCopy)
                        return RpcResponse.Ok(MsgPack.Ser(new OkOrErrorResult { Ok = false, Error = "updates are installed only by the installed copy" }));
                    string? installError = await updater.InstallAsync(clientGone, ct);
                    return RpcResponse.Ok(MsgPack.Ser(new OkOrErrorResult { Ok = installError is null, Error = installError }));
                }

                // The user would not wait for the newer release installUpdate is getting: it goes on at
                // once with the installer already downloaded, and answers its own call.
                case "installUpdateWithoutWaiting":
                    updater.InstallWithoutWaiting();
                    return RpcResponse.Ok(MsgPack.Ser(new OkOrErrorResult { Ok = true }));

                // A host using this console instance says hello / goodbye (Http/OwnerWatcher). The
                // installed Windows service ignores both.
                case "registerOwner":
                    owners.Register(MsgPack.De<OwnerArgs>(req.Args).Pid);
                    return RpcResponse.Ok(MsgPack.Ser(new PongResult()));
                case "releaseOwner":
                    owners.Release(MsgPack.De<OwnerArgs>(req.Args).Pid);
                    return RpcResponse.Ok(MsgPack.Ser(new PongResult()));

                // The Word add-in started this service only for its update check and is done:
                // go away now unless a program owns it (see OwnerRegistry.StopIfUnowned).
                case "stopIfUnowned":
                    owners.StopIfUnowned();
                    return RpcResponse.Ok(MsgPack.Ser(new PongResult()));

                // Graceful shutdown: triggers host stop → FtsIndexingStarter.StopAsync
                // cancels the build cleanly (aborts any merge, releases the index lock)
                // before the process exits. The dev killer calls this before taskkill so
                // a restart never hard-kills a build in progress (index-corruption path).
                case "shutdown":
                    // Stop AFTER the reply has gone out: stopping cancels the pipe server's token,
                    // and the installer that asked reads the acknowledgement.
                    _ = Task.Run(async () => { await Task.Delay(150); lifetime.StopApplication(); });
                    return RpcResponse.Ok(MsgPack.Ser(new ShuttingDownResult()));

                // ── Seforim DB location (settings page / setup wizard) ─────────
                // Persisted in the SAME registry value KitveiHakodeshLib uses
                // (KitveiHakodesh\Database\Path), so the hosted app and this service
                // always agree. Changing it restarts the service (after the reply
                // flushes) so every component re-resolves; the dev courier respawns
                // the service on the next request. A stale FTS index is detected and
                // rebuilt on startup via the fts.ver source-DB marker.
                case "getSeforimDbPath":
                {
                    // Null = nothing found. Core no longer hands back a default path that is
                    // known not to exist, so the settings page is told plainly that there is no
                    // database rather than being shown a path it would report as missing.
                    string? p = SeforimDbLocator.Resolve();
                    var readState = p is null ? SeforimDbService.ReadState.Unreadable : seforim.CheckRead();
                    return RpcResponse.Ok(MsgPack.Ser(new DbPathResult
                    {
                        InstanceId = InstanceId,
                        Path = p ?? "",
                        IsCustom = SeforimDbLocator.IsCustom(),
                        Exists = p is not null,
                        // Detected only, never repaired: deleting the journal would corrupt the
                        // database; Otzaria rolls it back or completes it on its next run.
                        UpdateInterrupted = SeforimDbLibrarySwitcher.IsUpdateInterrupted(p),
                        Readable = readState == SeforimDbService.ReadState.Readable,
                        ReadBusy = readState == SeforimDbService.ReadState.Busy,
                        IsOwn = SeforimLibraryDownloader.IsOwnLibraryInUse,
                        ChoiceAway = global::KitveiHakodesh.Core.Settings.SeforimDbPathResolver.IsChoiceAway(),
                    }));
                }

                // The libraries the setup wizard offers. One in use from anywhere else (a file the
                // user picked) is not listed; the page shows its path from getSeforimDbPath.
                case "listSeforimLibraries":
                {
                    string? inUse = SeforimDbLocator.Resolve();
                    return RpcResponse.Ok(MsgPack.Ser(new SeforimLibrariesResult
                    {
                        Libraries = SeforimDbFoundLibraries.List().ConvertAll(l => new SeforimLibraryRow
                        {
                            App = l.App, Path = l.Path,
                            Current = inUse is not null && SeforimDbFoundLibraries.SamePath(l.Path, inUse),
                        }),
                    }));
                }

                // The user confirmed the library in use (the setup wizard): saved as their choice, so
                // another app installed later does not take its place. Same database: no restart.
                case "keepSeforimDbPath":
                {
                    if (!SeforimDbLocator.IsCustom() && SeforimDbLocator.Resolve() is { } kept)
                        SeforimDbLocator.SaveRegistryPath(kept);
                    return RpcResponse.Ok(MsgPack.Ser(new DbPathResult
                    {
                        InstanceId = InstanceId,
                        Path = SeforimDbLocator.Resolve() ?? "", IsCustom = SeforimDbLocator.IsCustom(),
                    }));
                }

                // A folder may be given too (a portable Otzaria's): the reply names the file found in it.
                case "setSeforimDbPath":
                {
                    var a = MsgPack.De<DbPathArgs>(req.Args);
                    string p = SeforimDbLibrarySwitcher.DatabaseOf(SeforimDbLibrarySwitcher.NormalizePath(a.Path));
                    switch (SwitchLibrary(p))
                    {
                        case SeforimDbLibrarySwitcher.SwitchOutcome.EmptyPath:
                            return RpcResponse.Ok(MsgPack.Ser(new DbPathResult { InstanceId = InstanceId, Error = "empty path" }));
                        case SeforimDbLibrarySwitcher.SwitchOutcome.FileNotFound:
                            return RpcResponse.Ok(MsgPack.Ser(new DbPathResult { InstanceId = InstanceId, Path = p, Error = "file not found" }));
                    }
                    RestartSoon();
                    return RpcResponse.Ok(MsgPack.Ser(new DbPathResult
                    {
                        InstanceId = InstanceId,
                        Path = p, IsCustom = true, Exists = true, Restarting = true,
                    }));
                }

                // Native open-file dialog for the seforim DB, then persist + restart — the dev
                // equivalent of the hosted app's __webviewPickDbPath (which doesn't exist in a
                // browser). Filtered to SQLite files. Cancelling changes nothing; the reply
                // carries Cancelled so the settings page leaves the field untouched.
                case "pickSeforimDbPath":
                {
                    string? picked = await NativeFilePicker.PickAsync(
                        NativeFilePicker.DatabaseFilter, NativeFilePicker.DatabaseDialogTitle);
                    if (picked is null)
                        return RpcResponse.Ok(MsgPack.Ser(new DbPathResult { InstanceId = InstanceId, Cancelled = true }));
                    if (SwitchLibrary(picked) != SeforimDbLibrarySwitcher.SwitchOutcome.Switched)
                        return RpcResponse.Ok(MsgPack.Ser(new DbPathResult { InstanceId = InstanceId, Path = picked, Error = "file not found" }));
                    RestartSoon();
                    return RpcResponse.Ok(MsgPack.Ser(new DbPathResult
                    {
                        InstanceId = InstanceId,
                        Path = picked, IsCustom = true, Exists = true, Restarting = true,
                    }));
                }

                case "clearSeforimDbPath":
                {
                    SeforimDbLocator.ClearRegistryPath();
                    libraryDownload.Cancel(); // as in SwitchLibrary
                    string? p = SeforimDbLocator.Resolve();
                    RestartSoon();
                    return RpcResponse.Ok(MsgPack.Ser(new DbPathResult
                    {
                        InstanceId = InstanceId,
                        Path = p ?? "", IsCustom = false, Exists = p is not null, Restarting = true,
                    }));
                }

                // ── Full-text index folder (settings page) ─────────────────────
                // The choice lives in the registry (Core SeforimDbFtsIndexFolder) so the
                // uninstaller can delete a folder on another drive. A change restarts the
                // service, which moves the existing index to the new folder at its start
                // (FullTextSearchService, before anything opens it). A move that fails is
                // reported by getFtsIndexFolder so the page can name the folder left behind.
                case "getFtsIndexFolder":
                    return RpcResponse.Ok(MsgPack.Ser(DescribeFtsIndexFolder(restarting: false)));

                // Empty path = back to the default folder beside the app.
                case "setFtsIndexFolder":
                {
                    var a = MsgPack.De<DbPathArgs>(req.Args);
                    string folder = SeforimDbFtsIndexFolder.Normalize(a.Path);
                    // A dev index handed in by FTS_INDEX_PATH is used as-is: the service would ignore the
                    // choice, so it is not recorded (and no move queued for later).
                    bool fixedByEnvironment = !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("FTS_INDEX_PATH"));
                    if (fixedByEnvironment || (folder.Length > 0 && !SeforimDbFtsIndexFolder.CanWriteTo(folder)))
                    {
                        var bad = DescribeFtsIndexFolder(restarting: false);
                        bad.Error = fixedByEnvironment ? "index folder fixed by FTS_INDEX_PATH" : "folder not reachable or not writable";
                        return RpcResponse.Ok(MsgPack.Ser(bad));
                    }
                    // Records the move too: the service carries the index over when it restarts.
                    SeforimDbFtsIndexFolder.Change(folder);
                    RestartSoon();
                    return RpcResponse.Ok(MsgPack.Ser(DescribeFtsIndexFolder(restarting: true)));
                }

                case "locateDocuments":
                {
                    var args = MsgPack.De<LocateDocumentsArgs>(req.Args);
                    // Max > 0: that many; 0 (not given): 200; below 0: every match (the file-search page lists them all, windowed).
                    int max = args.Max > 0 ? args.Max : args.Max < 0 ? int.MaxValue : 200;
                    var result = await locator.LocateAsync(args.Query ?? "", args.Offset, max, args.Sort, ct, args.Types, args.Folder);
                    return RpcResponse.Ok(
                        MsgPack.Ser(result));
                }

                case "foldersWithoutFiles":
                {
                    var args = MsgPack.De<FoldersWithoutFilesArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new FoldersWithoutFilesResult { Names = await locator.FoldersWithoutFilesAsync(args.Folder ?? "", args.Names ?? [], ct) }));
                }

                case "locateDocumentsWarmup":
                    locator.Warmup();
                    return RpcResponse.Ok(MsgPack.Ser(new StartedResult()));

                // Polled while a search is in flight so the page can say "building the
                // index" instead of "searching". Must stay non-blocking — see GetIndexStatus.
                case "localFileIndexStatus":
                    return RpcResponse.Ok(MsgPack.Ser(locator.GetIndexStatus()));

                // App-load warm-up: an app that just loaded is about to need the seforim
                // DB — pay the service's one-time cold costs (native lib, first connection,
                // catalog's top level, JIT) in the background now, not on the first book click.
                case "resetDocumentLocatorIndex":
                    await locator.ReindexAsync(ct);
                    return RpcResponse.Ok(MsgPack.Ser(new ResetResult()));

                case "hbSearch":
                {
                    var args = MsgPack.De<HbSearchArgs>(req.Args);
                    var result = hebrewBooks.Search(args.Query ?? "", args.LocalFolder, args.Limit, supersedePrevious: true, ct);
                    return RpcResponse.Ok(
                        MsgPack.Ser(result));
                }

                // Acquire a HebrewBooks PDF ENTIRELY in the service (HttpClient, no browser
                // download interception) and hand back a GET /file capability handle. Lookup
                // order = user's local folder → app cache → download. A missing book (server
                // returns a non-PDF body) comes back as NotFound; a network error as NoInternet.
                // The folder falls back to the shared registry value when the client sends none.
                case "triggerHbDownload":
                {
                    var a = MsgPack.De<HbDownloadArgs>(req.Args);
                    string folder = HebrewBooksLocalFolder.Resolve(a.LocalFolder);
                    if (!a.IsOnline)
                    {
                        // No connectivity — only a local/cache hit can satisfy; otherwise report offline.
                        var offline = await hebrewBooks.AcquireAsync(a.BookId ?? "", folder, allowDownload: false, ct);
                        return RpcResponse.Ok(MsgPack.Ser(offline.Path is null
                            ? new HbDownloadResult { NoInternet = true }
                            : new HbDownloadResult { Handle = localFileGrants.Grant(offline.Path), Path = offline.Path }));
                    }
                    var r = await hebrewBooks.AcquireAsync(a.BookId ?? "", folder, allowDownload: true, ct);
                    if (r.Path != null) return RpcResponse.Ok(MsgPack.Ser(new HbDownloadResult { Handle = localFileGrants.Grant(r.Path), Path = r.Path }));
                    // Detail = full C# failure (exception ToString / response facts), printed to the webview console.
                    if (r.NotFound) return RpcResponse.Ok(MsgPack.Ser(new HbDownloadResult { NotFound = true, Detail = r.Detail }));
                    if (r.Error == "cancelled") return RpcResponse.Ok(MsgPack.Ser(new HbDownloadResult { Cancelled = true }));
                    if (r.Error == "network error") return RpcResponse.Ok(MsgPack.Ser(new HbDownloadResult { NoInternet = true, Detail = r.Detail }));
                    if (r.Error == "stalled") return RpcResponse.Ok(MsgPack.Ser(new HbDownloadResult { Stalled = true, Detail = r.Detail }));
                    return RpcResponse.Ok(MsgPack.Ser(new HbDownloadResult { Error = r.Error ?? "download failed", Detail = r.Detail }));
                }

                // Download Otzaria's library into the app's own folder (no DB installed). Returns at
                // once; progress arrives on seforimLibraryDownloadStream. Resumes from bytes on disk.
                // ── Semantic search (Core SemanticSearch; the service only translates) ──
                case "semanticStatus":
                    return RpcResponse.Ok(MsgPack.Ser(semantic.Status()));
                case "semanticCheckUpdates":
                    return RpcResponse.Ok(MsgPack.Ser(await semantic.CheckNowAsync()));
                case "semanticSearch":
                {
                    IdleMemoryTrimmer.Touch();
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SemanticSearch.SemanticSearchRequest>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await Task.Run(() => semantic.Search(a), ct)));
                }
                case "semanticInstall":
                    semantic.StartInstall();
                    return RpcResponse.Ok(MsgPack.Ser(semantic.Library.Progress));
                case "semanticCancelInstall":
                    semantic.CancelInstall();
                    return RpcResponse.Ok(MsgPack.Ser(semantic.Progress));
                case "semanticPickFolder":
                {
                    string? folder = await global::KitveiHakodesh.Core.LocalFiles.NativeFolderPicker.PickAsync("Semantic search pack folder");
                    if (folder != null) global::KitveiHakodesh.Core.SemanticSearch.SemanticSearchLibrary.SetFolder(folder);
                    return RpcResponse.Ok(MsgPack.Ser(semantic.Status()));
                }
                case "semanticFolderCheck":
                {
                    // The folder picker, then the engine's check-only plan of the folder (the page shows it before installing).
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SemanticSearch.SemanticFolderArgs>(req.Args);
                    string? folder = string.IsNullOrEmpty(a?.MirrorDir)
                        ? await global::KitveiHakodesh.Core.LocalFiles.NativeFolderPicker.PickAsync(a?.Title ?? "")
                        : a!.MirrorDir;
                    if (folder == null) return RpcResponse.Ok(MsgPack.Ser(new global::KitveiHakodesh.Core.SemanticSearch.SemanticFolderPlan()));
                    return RpcResponse.Ok(MsgPack.Ser(await Task.Run(() => semantic.CheckFolder(folder, ct), ct)));
                }
                case "semanticFolderInstall":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SemanticSearch.SemanticFolderArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(semantic.StartFolderInstall(a?.MirrorDir ?? "")));
                }
                case "semanticRemove":
                {
                    var r = new SemanticRemoveResult();
                    try { r.Freed = await Task.Run(semantic.Remove, ct); }
                    catch (global::KitveiHakodesh.Core.SemanticSearch.SemanticRefusedException ex) { r.ErrorCode = ex.Code; r.Error = ex.Message; }
                    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { r.ErrorCode = "inUse"; r.Error = ex.Message; }
                    return RpcResponse.Ok(MsgPack.Ser(r));
                }
                case "semanticResetFolder":
                    global::KitveiHakodesh.Core.SemanticSearch.SemanticSearchLibrary.SetFolder(null);
                    return RpcResponse.Ok(MsgPack.Ser(semantic.Status()));
                case "semanticGrade":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SemanticSearch.SemanticGrade>(req.Args);
                    semantic.Library.Feedback.Grade(a);
                    return RpcResponse.Ok(MsgPack.Ser(new BoolResult { Value = true }));
                }
                case "semanticGrades":
                {
                    var a = MsgPack.De<SemanticGradesArgs>(req.Args);
                    var grades = semantic.Library.Feedback.GradesOf(a.Query ?? "");
                    return RpcResponse.Ok(MsgPack.Ser(new SemanticGradesResult
                    {
                        LineIds = grades.Keys.ToArray(), Grades = grades.Values.ToArray(),
                    }));
                }
                case "semanticFeedbackConsent":
                {
                    var a = MsgPack.De<SemanticConsentArgs>(req.Args);
                    semantic.Library.Feedback.SetConsent(a.Consent, a.Publish);
                    return RpcResponse.Ok(MsgPack.Ser(semantic.Library.Feedback.State()));
                }
                case "semanticFeedbackSend":
                {
                    var r = new SemanticFeedbackSendResult();
                    try { r.Sent = await semantic.SendFeedbackAsync(); }
                    catch (Exception ex) when (ex is HttpRequestException or InvalidOperationException or TaskCanceledException) { (r.ErrorCode, r.Error) = (SemanticFeedbackSendResult.CodeOf(ex), ex.Message); }
                    return RpcResponse.Ok(MsgPack.Ser(r));
                }
                // "Report a mistake": posted by the service, the collector has no CORS headers.
                case "errorReportPost":
                {
                    var a = MsgPack.De<ErrorReportPostArgs>(req.Args);
                    var (status, body, error) = await global::KitveiHakodesh.Core.ErrorReports.ErrorReportPoster.PostAsync(a.Body, CancellationToken.None);
                    return RpcResponse.Ok(MsgPack.Ser(new ErrorReportPostResult { Status = status, Body = body, Error = error }));
                }
                case "semanticFeedbackDelete":
                {
                    var r = new SemanticFeedbackSendResult();
                    try { await semantic.DeleteFeedbackAsync(); }
                    catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException) { (r.ErrorCode, r.Error) = (SemanticFeedbackSendResult.CodeOf(ex), ex.Message); }
                    return RpcResponse.Ok(MsgPack.Ser(r));
                }

                // The reader asked for the Talmud Bavli scans; progress arrives on the download stream.
                case "startTalmudPdfDownload":
                {
                    libraryDownload.StartTalmudPdfs();
                    return RpcResponse.Ok(MsgPack.Ser(libraryDownload.Progress));
                }

                case "startSeforimLibraryDownload":
                {
                    libraryDownload.Start();
                    return RpcResponse.Ok(MsgPack.Ser(libraryDownload.Progress));
                }

                // The user's "check for a library update now": the outcome name (SeforimLibraryUpdateCheck).
                // A newer release installs in the background; progress arrives on the download stream.
                case "checkSeforimLibraryUpdateNow":
                {
                    var check = await libraryDownload.CheckForUpdateNowAsync();
                    return RpcResponse.Ok(MsgPack.Ser(new StringResult { Value = check.ToString() }));
                }

                // Stop it and drop the request; downloaded bytes stay for a later resume.
                case "cancelSeforimLibraryDownload":
                {
                    bool cancelled = libraryDownload.Cancel();
                    return RpcResponse.Ok(MsgPack.Ser(new HbOkResult { Ok = cancelled }));
                }

                // Install a library the user downloaded by hand: any file of it (the .zst, a
                // part, the parts' manifest). Progress arrives on seforimLibraryDownloadStream.
                case "importSeforimLibraryArchive":
                {
                    var a = MsgPack.De<DbPathArgs>(req.Args);
                    if (string.IsNullOrWhiteSpace(a.Path))
                        return RpcResponse.Ok(MsgPack.Ser(libraryDownload.Progress));
                    libraryDownload.Import(a.Path);
                    return RpcResponse.Ok(MsgPack.Ser(libraryDownload.Progress));
                }

                // HebrewBooks DT search (the user's hbsearch.exe, Core HebrewBooksDtSearchHost): its state, started when asked.
                case "hebrewBooksDtSearchStatus":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.HebrewBooks.DtSearch.HebrewBooksDtSearchStatusArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await global::KitveiHakodesh.Core.HebrewBooks.DtSearch.HebrewBooksDtSearchHost.StatusAsync(a.Config ?? new(), a.Start, ct)));
                }

                // The page of a found book's first hit (its search rows have none), asked per book shown.
                case "hebrewBooksDtSearchHitPage":
                    return RpcResponse.Ok(MsgPack.Ser(await global::KitveiHakodesh.Core.HebrewBooks.DtSearch.HebrewBooksDtSearch.HitPageAsync(
                        MsgPack.De<global::KitveiHakodesh.Core.HebrewBooks.DtSearch.HebrewBooksDtSearchHitPageArgs>(req.Args), ct)));

                // The one-time Windows permission an hbsearch without --listen needs (an administrator's consent); Cancelled = declined.
                case "hebrewBooksDtSearchAllowPort":
                    return RpcResponse.Ok(MsgPack.Ser(new PickFolderResult { Cancelled = !await Hosting.DtSearchAsUser.AllowPortAsync(ct) }));

                // Stops our own copy of hbsearch.exe (the page left the DT search); the installed service is never touched.
                case "hebrewBooksDtSearchStop":
                {
                    await global::KitveiHakodesh.Core.HebrewBooks.DtSearch.HebrewBooksDtSearchHost.StopOwnAsync();
                    return RpcResponse.Ok(MsgPack.Ser(new PickFolderResult()));
                }

                // Dev (no WebView2 host): the service shows the open-file dialog for hbsearch.exe.
                case "pickHbsearchExe":
                {
                    string? picked = await NativeFilePicker.PickAsync(
                        global::KitveiHakodesh.Core.HebrewBooks.DtSearch.HebrewBooksDtSearchHost.ExePickerFilter,
                        global::KitveiHakodesh.Core.HebrewBooks.DtSearch.HebrewBooksDtSearchHost.ExePickerTitle);
                    return RpcResponse.Ok(MsgPack.Ser(picked is null
                        ? new PickFolderResult { Cancelled = true }
                        : new PickFolderResult { Path = picked }));
                }

                // Dev (no WebView2 host): the service shows the open-file dialog for the import.
                case "pickSeforimLibraryArchive":
                {
                    string? picked = await NativeFilePicker.PickAsync(
                        NativeFilePicker.LibraryArchiveFilter, NativeFilePicker.LibraryArchiveDialogTitle);
                    return RpcResponse.Ok(MsgPack.Ser(picked is null
                        ? new DbPathResult { InstanceId = InstanceId, Cancelled = true }
                        : new DbPathResult { InstanceId = InstanceId, Path = picked }));
                }

                // The page moved to another library (Otzaria's, Zayit's, a picked file): it asks
                // whether our own downloaded copy is on disk, and — if the user agrees — frees it.
                case "ownSeforimLibraryInfo":
                    return RpcResponse.Ok(MsgPack.Ser(OwnSeforimLibrary.Describe()));

                case "declineOwnSeforimLibraryDeletion":
                    OwnSeforimLibrary.Decline();
                    return RpcResponse.Ok(MsgPack.Ser(new HbOkResult { Ok = true }));

                case "deleteOwnSeforimLibrary":
                {
                    // The user chose to delete it, so a download or update still running is
                    // pointless: stop it first. Core itself refuses while ours is in use.
                    bool deleted = await libraryDownload.CancelAndWaitAsync(ct) && OwnSeforimLibrary.TryDelete();
                    return RpcResponse.Ok(MsgPack.Ser(new HbOkResult { Ok = deleted }));
                }

                // Settings page: the user deletes our library, also while it is the one in use (the service then restarts
                // and deletes it before anything opens it) or still on its way.
                case "removeOwnSeforimLibrary":
                {
                    var (error, needsRestart) = await libraryDownload.RemoveOwnLibraryAsync(ct);
                    if (needsRestart) RestartSoon();
                    return RpcResponse.Ok(MsgPack.Ser(new DbPathResult
                    {
                        InstanceId = InstanceId, Restarting = needsRestart, Error = error,
                    }));
                }

                // Poll the live byte progress of an in-flight HB download (streamed in the service).
                // The frontend calls this every ~300ms while a book tab is in the downloading state
                // and updates the loading text; Active=false means the download already finished.
                case "hbDownloadProgress":
                {
                    var a = MsgPack.De<HbProgressArgs>(req.Args);
                    var p = hebrewBooks.GetProgress(a.BookId ?? "");
                    return RpcResponse.Ok(MsgPack.Ser(p is null
                        ? new HbProgressResult { Active = false }
                        : new HbProgressResult { Active = true, Received = p.Value.received, Total = p.Value.total }));
                }

                // Abort an in-flight HB download (the ביטול button). Trips the per-book cancellation
                // source so the streamed copy unwinds and its .part temp is deleted — a real abort,
                // not just a UI dismiss. Idempotent: reports Ok even when nothing was running.
                case "cancelHbDownload":
                {
                    var a = MsgPack.De<HbProgressArgs>(req.Args);
                    bool cancelled = hebrewBooks.Cancel(a.BookId ?? "");
                    return RpcResponse.Ok(MsgPack.Ser(new HbOkResult { Ok = cancelled }));
                }

                // Abort an in-flight Word/document conversion (the ביטול button). Trips the
                // per-source cancellation so RenderAsync discards the result and deletes the partial
                // cache file; Word self-Quits inside the converter, so nothing orphans. Idempotent.
                case "cancelLocalFileConversion":
                {
                    var a = MsgPack.De<OpenLocalFileArgs>(req.Args);
                    bool cancelled = wordConversion.Cancel(a.FilePath ?? "");
                    return RpcResponse.Ok(MsgPack.Ser(new HbOkResult { Ok = cancelled }));
                }

                // A file written as a .docx through Word (the desktop app does this itself; this is the dev page's).
                case "convertFileToDocx":
                {
                    var a = MsgPack.De<ConvertFileToDocxArgs>(req.Args);
                    await wordConversion.ConvertToDocxAsync(a.FilePath ?? "", a.TargetPath ?? "", ct);
                    return RpcResponse.Ok(MsgPack.Ser(new HbOkResult { Ok = true }));
                }

                // Polled by the page while a Word conversion runs: the step it is at.
                case "localFileConversionProgress":
                {
                    var a = MsgPack.De<OpenLocalFileArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new ConversionProgressResult { Stage = wordConversion.StageOf(a.FilePath ?? "") }));
                }

                // Restore a persisted HB tab: local/cache only, no download. A hit returns a
                // handle; a miss returns Redownload=true so the client re-runs triggerHbDownload.
                case "restoreHbPdf":
                {
                    var a = MsgPack.De<HbDownloadArgs>(req.Args);
                    string folder = HebrewBooksLocalFolder.Resolve(a.LocalFolder);
                    var r = await hebrewBooks.AcquireAsync(a.BookId ?? "", folder, allowDownload: false, ct);
                    return RpcResponse.Ok(MsgPack.Ser(r.Path != null
                        ? new HbDownloadResult { Handle = localFileGrants.Grant(r.Path), Path = r.Path }
                        : new HbDownloadResult { Redownload = true }));
                }

                case "getHebrewBooksEditions":
                {
                    var a = MsgPack.De<HebrewBooksEditionsArgs>(req.Args);
                    string folder = HebrewBooksLocalFolder.Resolve(a.LocalFolder);
                    var tractate = global::KitveiHakodesh.Core.TalmudPdf.TalmudBavliPdfLocator.Describe(a.BookId);
                    return RpcResponse.Ok(MsgPack.Ser(new HebrewBooksEditionsResult
                    {
                        Editions = hebrewBooks.EditionsOf(a.BookId, folder),
                        TalmudPdfPath = tractate.Path,
                        TalmudPdfDownloadable = tractate.Downloadable,
                    }));
                }

                // The reverse of the editions list: the text books a PDF is an edition of - the reader's own
                // attachments, Otzaria's tractate scans, the HebrewBooks map - else the book titled like the PDF.
                case "getScannedEditionTextBooks":
                {
                    var a = MsgPack.De<ScannedEditionTextBooksArgs>(req.Args);
                    string? path = string.IsNullOrWhiteSpace(a.FilePath) ? null : a.FilePath;
                    string? hbId = !string.IsNullOrWhiteSpace(a.HbId) ? a.HbId
                        : path is null ? null : HebrewBooksService.BookIdOfFile(path, HebrewBooksLocalFolder.Resolve(null));
                    var ids = userSettings.BooksOfEdition(path, hbId);
                    if (path != null && global::KitveiHakodesh.Core.TalmudPdf.TalmudBavliPdfLocator.IsInScansFolder(path))
                        foreach (var row in seforim.Queries.GetBookIdByExactTitle(Path.GetFileNameWithoutExtension(path)))
                            if (string.Equals(global::KitveiHakodesh.Core.TalmudPdf.TalmudBavliPdfLocator.TalmudPdfPathOf(row.Id), path, StringComparison.OrdinalIgnoreCase))
                                ids.Add(row.Id);
                    ids.AddRange(hebrewBooks.TextBooksOf(hbId));
                    // The library's own titles, in this order; a book it no longer has is left out.
                    var books = ids.Count == 0 ? [] : seforim.Queries.GetBookSummaries(ids.Distinct().ToList())
                        .ConvertAll(b => new ScannedEditionTextBook { BookId = b.Id, Title = b.Title });
                    if (books.Count == 0)
                    {
                        var names = new List<string>(a.Names ?? []);
                        // A {id}.pdf in the HebrewBooks folder: its name is a number, its catalog title is the book's.
                        if (path != null) names.Add(HebrewBooksFileTitles.Titles([path], [false])[0]);
                        names.RemoveAll(string.IsNullOrWhiteSpace);
                        int named = names.Count == 0 ? 0 : seforim.Queries.FindBooksByName(
                            [names.ConvertAll(n => new global::KitveiHakodesh.Core.SeforimDb.BookNameQuery { Title = n })])[0];
                        if (named != 0)
                            books = seforim.Queries.GetBookSummaries([named])
                                .ConvertAll(b => new ScannedEditionTextBook { BookId = b.Id, Title = b.Title, ByName = true });
                    }
                    return RpcResponse.Ok(MsgPack.Ser(new ScannedEditionTextBooksResult { Books = books }));
                }

                case "listUserEditions":
                {
                    var a = MsgPack.De<ListUserEditionsArgs>(req.Args);
                    string folder = HebrewBooksLocalFolder.Resolve(a.LocalFolder);
                    var states = userSettings.ListEditions(a.BookId)
                        .ConvertAll(e => global::KitveiHakodesh.Core.UserEditions.UserEditionState.Of(e, hbId => hebrewBooks.IsOnDisk(hbId, folder)));
                    return RpcResponse.Ok(MsgPack.Ser(new ListUserEditionsResult { Editions = states }));
                }

                case "addUserEdition":
                {
                    var a = MsgPack.De<AddUserEditionArgs>(req.Args);
                    var row = userSettings.AddEdition(a.BookId, a.Kind ?? "", a.FilePath, a.HbId, a.Title);
                    string folder = HebrewBooksLocalFolder.Resolve(null);
                    return RpcResponse.Ok(MsgPack.Ser(new AddUserEditionResult { Edition = row is null ? null : global::KitveiHakodesh.Core.UserEditions.UserEditionState.Of(row, hbId => hebrewBooks.IsOnDisk(hbId, folder)) }));
                }

                case "removeUserEdition":
                {
                    var a = MsgPack.De<RemoveUserEditionArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new RemoveUserEditionResult { Ok = userSettings.RemoveEdition(a.Id) }));
                }

                case "checkHbLocalFiles":
                {
                    var a = MsgPack.De<HbCheckLocalArgs>(req.Args);
                    string folder = HebrewBooksLocalFolder.Resolve(a.LocalFolder);
                    var existing = hebrewBooks.CheckLocalFiles(a.BookIds ?? new(), folder);
                    return RpcResponse.Ok(MsgPack.Ser(new HbCheckLocalResult { ExistingIds = existing }));
                }

                // HB local folder in the SHARED registry (same key the hosted AppSettings uses),
                // so dev and the hosted app agree on where books are saved.
                case "getHbLocalFolder":
                    return RpcResponse.Ok(MsgPack.Ser(new StringResult { Value = AppSettingsRegistry.GetHebrewBooksLocalFolder() }));

                case "setHbLocalFolder":
                {
                    var a = MsgPack.De<StringArg>(req.Args);
                    AppSettingsRegistry.SetHebrewBooksLocalFolder(a.Value ?? "");
                    return RpcResponse.Ok(MsgPack.Ser(new StringResult { Value = AppSettingsRegistry.GetHebrewBooksLocalFolder() }));
                }

                // Automatic update check, in the registry value SHARED with the hosted app and the
                // KleiKodesh Word add-in (KleiKodesh\UpdateChecker\TurnOffUpdates) — one toggle
                // governs all three. true = the automatic check is turned OFF.
                case "getTurnOffUpdates":
                    return RpcResponse.Ok(MsgPack.Ser(new BoolResult { Value = AppSettingsRegistry.GetTurnOffUpdates() }));

                case "setTurnOffUpdates":
                {
                    var a = MsgPack.De<BoolArg>(req.Args);
                    AppSettingsRegistry.SetTurnOffUpdates(a.Value);
                    return RpcResponse.Ok(MsgPack.Ser(new BoolResult { Value = AppSettingsRegistry.GetTurnOffUpdates() }));
                }

                // Automatic update of the library this app downloaded. true = turned OFF.
                // THIRD-PARTY-NOTICES.txt shipped beside the service exe (or the app folder);
                // "" when missing. Settings -> About opens it with openInDefaultApp.
                case "thirdPartyNoticesPath":
                    return RpcResponse.Ok(MsgPack.Ser(new StringResult
                    {
                        Value = global::KitveiHakodesh.Core.Common.AppFileLocator.FindFile("THIRD-PARTY-NOTICES.txt") ?? "",
                    }));

                case "isOwnSeforimLibraryInUse":
                    return RpcResponse.Ok(MsgPack.Ser(new BoolResult { Value = global::KitveiHakodesh.Core.SeforimLibraryDownload.SeforimLibraryDownloader.IsOwnLibraryInUse }));

                case "getTurnOffLibraryUpdates":
                    return RpcResponse.Ok(MsgPack.Ser(new BoolResult { Value = AppSettingsRegistry.GetTurnOffLibraryUpdates() }));

                case "setTurnOffLibraryUpdates":
                {
                    var a = MsgPack.De<BoolArg>(req.Args);
                    AppSettingsRegistry.SetTurnOffLibraryUpdates(a.Value);
                    return RpcResponse.Ok(MsgPack.Ser(new BoolResult { Value = AppSettingsRegistry.GetTurnOffLibraryUpdates() }));
                }

                // ── Biographies (Biographies.db) ─────────────────
                case "biographiesInfo":
                    return RpcResponse.Ok(MsgPack.Ser(biographies.Info()));

                case "biographiesSearch":
                {
                    var a = MsgPack.De<BiographiesSearchArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new BiographiesIdsResult { Ids = biographies.Search(a.Query, a.EraId) }));
                }

                case "biographiesCards":
                {
                    var a = MsgPack.De<BiographiesCardsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new BiographiesCardsResult { Cards = biographies.Cards(a.Ids) }));
                }

                case "biographyBooks":
                {
                    var a = MsgPack.De<BiographiesDetailsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new BibliographyIdsResult { BookIds = biographies.BooksOf(a.Id) }));
                }

                case "bookBiography":
                {
                    var a = MsgPack.De<BiographiesDetailsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new BookBiographyResult { Id = biographies.AuthorOf(a.Id) }));
                }

                case "biographiesDetails":
                {
                    var a = MsgPack.De<BiographiesDetailsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new BiographiesDetailsResult { Details = biographies.Details(a.Id) }));
                }

                // ── Dictionary (Dictionary.db) ──────────────────
                // The dictionary page's one lookup (Core DictionaryWordLookup).
                case "dictLookup":
                    return RpcResponse.Ok(MsgPack.Ser(await dictionary.WordPageAsync(Term(req.Args), ct)));

                case "dictAbbrevSenses":
                    return RpcResponse.Ok(MsgPack.Ser(dictionary.AbbrevSenses(Candidates(req.Args))));

                // ── Offline nikud for the Word add-in's Nakdan pane (Core Nakdan\NakdimonNakdan) ──
                // CPU work (about 1,800 characters a second): off the pipe thread.
                case "nakdanVowelize":
                {
                    string text = MsgPack.De<NakdanVowelizeArgs>(req.Args).Text ?? "";
                    return RpcResponse.Ok(MsgPack.Ser(await Task.Run(() => global::KitveiHakodesh.Core.Nakdan.NakdimonNakdan.Vowelize(text, ct), ct)));
                }

                case "nakdanWordOptions":
                {
                    var nakdanArgs = MsgPack.De<NakdanWordOptionsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await Task.Run(() => global::KitveiHakodesh.Core.Nakdan.NakdimonNakdan.WordOptions(nakdanArgs.Context ?? "", nakdanArgs.Offset, nakdanArgs.Length), ct)));
                }

                // ── Seforim DB — catalog ───────────────────────────────────────
                case "getBookById":
                {
                    var a = MsgPack.De<BookByIdArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new BookByIdResult { Book = seforim.Queries.GetBookById(a.Id) }));
                }

                // A scanned edition's bookmark -> the book's line of that TOC entry (one indexed lookup).
                case "findTocLineByTitle":
                {
                    var a = MsgPack.De<TocLineByTitleArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new TocLineByTitleResult { LineIndex = seforim.Queries.FindTocLineByTitle(a.BookId, a.PreviousTitle, a.Title ?? "", a.NextTitle) }));
                }

                // The flow layout's stretch weights, asked per stretch on demand (indexed range sums).
                case "getLineCharSums":
                {
                    var a = MsgPack.De<LineCharSumsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new LineCharSumsResult { Sums = seforim.Queries.GetLineCharSums(a.BookId, a.From ?? Array.Empty<int>(), a.To ?? Array.Empty<int>()) }));
                }

                // A book's open, in ONE call: its bare metadata and the window it opens on (Core BookOpen).
                case "getBookOpen":
                {
                    var a = MsgPack.De<BookOpenArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.BookView.BookOpen.Read(
                        seforim.Queries, userSettings.AnnotationsOrNull, a.BookId, a.FromLineIndex, a.Limit, a.VersionId, a.WithDecorations)));
                }

                // A window of lines with everything drawn on them: text, library decorations,
                // the user's notes and highlights (Core BookLineWindow; one call per window).
                case "getBookLineWindow":
                {
                    var a = MsgPack.De<LinesPagedArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.BookView.BookLineWindow.Read(
                        seforim.Queries, userSettings.AnnotationsOrNull, a.BookId, a.Limit, a.Offset, a.VersionId, a.WithDecorations)));
                }

                // The search result preview's window, one call: position, lines, anchors, notes (Core).
                case "getPreviewWindow":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.BookView.SearchResultPreviewWindowRequest>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.BookView.SearchResultPreviewWindow.Read(seforim.Queries, a)));
                }

                case "getLinesPaged":
                {
                    var a = MsgPack.De<LinesPagedArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new LinesResult { Rows = seforim.Queries.GetLinesPaged(a.BookId, a.Limit, a.Offset, a.VersionId) }));
                }

                // The in-book / commentary substring search, whole: index when it can, native scan otherwise (Core).
                case "linesSubstringSearch":
                {
                    var a = MsgPack.De<LinesSubstringSearchArgs>(req.Args);
                    var triples = a.RangeTriples ?? Array.Empty<int>();
                    var ranges = new List<global::KitveiHakodesh.Core.SeforimDbFullTextSearch.FtsLineRange>(triples.Length / 3);
                    for (int i = 0; i + 2 < triples.Length; i += 3)
                        ranges.Add(new global::KitveiHakodesh.Core.SeforimDbFullTextSearch.FtsLineRange { BookId = triples[i], FirstLineIndex = triples[i + 1], LastLineIndex = triples[i + 2] });
                    // A search the page tagged with an id can be stopped by linesSubstringSearchCancel (a newer
                    // query made it stale); the request's own token (connection closed) stops it too.
                    using var searchCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                    string? searchId = string.IsNullOrEmpty(a.SearchId) ? null : a.SearchId;
                    if (searchId != null) runningSubstringSearches[searchId] = searchCts;
                    List<global::KitveiHakodesh.Core.SeforimDb.SeforimDbLineTextScan.RangeHit> hits;
                    try
                    {
                        hits = seforim.SubstringSearch(fts.Coordinator, a.Query ?? "", ranges, a.VersionId, searchCts.Token);
                    }
                    catch (OperationCanceledException) when (searchCts.IsCancellationRequested && !ct.IsCancellationRequested)
                    {
                        return RpcResponse.Ok(MsgPack.Ser(new LinesSubstringSearchResult { Cancelled = true }));
                    }
                    finally
                    {
                        if (searchId != null) runningSubstringSearches.TryRemove(new KeyValuePair<string, CancellationTokenSource>(searchId, searchCts));
                    }
                    var bookIds = new int[hits.Count]; var lineIndexes = new int[hits.Count]; var counts = new int[hits.Count];
                    for (int i = 0; i < hits.Count; i++) { bookIds[i] = hits[i].BookId; lineIndexes[i] = hits[i].LineIndex; counts[i] = hits[i].Count; }
                    return RpcResponse.Ok(MsgPack.Ser(new LinesSubstringSearchResult { BookIds = bookIds, LineIndexes = lineIndexes, Counts = counts }));
                }

                case "linesSubstringSearchCancel":
                {
                    var a = MsgPack.De<LinesSubstringSearchCancelArgs>(req.Args);
                    bool found = runningSubstringSearches.TryGetValue(a.SearchId ?? "", out var running);
                    if (found) running!.Cancel();
                    return RpcResponse.Ok(MsgPack.Ser(new HbOkResult { Ok = found }));
                }

                // Texts the page read (a PDF's pages) matched in the library search's query language (Core).
                case "textLanguageSearch":
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.UserSpace.UserSpaceTextLanguageSearch.Search(
                        MsgPack.De<global::KitveiHakodesh.Core.UserSpace.TextLanguageSearchArgs>(req.Args))));

                // The PDF reader's in-document search: one bounded step over the file's pages, read with PDFium (Core).
                case "pdfDocumentSearch":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.PdfText.PdfDocumentSearchArgs>(req.Args);
                    if (a.Pages is { } pages)
                        return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.PdfText.PdfDocumentSearch.SearchPages(a.Path, a.Query, a.MatchCase, pages, ct)));
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.PdfText.PdfDocumentSearch.Search(
                        a.Path, a.Query, a.MatchCase, a.FromPage, a.MaxPages, a.Language, a.MaxWordDistance ?? int.MaxValue, a.RequireOrdered, ct)));
                }

                // Where each PDF was left (page, zoom, modes): one store beside the app for every window and host (Core).
                case "pdfViewHistoryGet":
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.PdfText.PdfViewHistoryStore.Get(
                        MsgPack.De<global::KitveiHakodesh.Core.PdfText.PdfViewHistoryArgs>(req.Args).Fingerprint)));
                case "pdfViewHistorySet":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.PdfText.PdfViewHistoryArgs>(req.Args);
                    global::KitveiHakodesh.Core.PdfText.PdfViewHistoryStore.Set(a.Fingerprint, a.Properties ?? "{}");
                    return RpcResponse.Ok(MsgPack.Ser(true));
                }

                // What the reader needs to show each PDF again at once, on disk beside the app (Core).
                case "pdfStartPagesLoad":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.PdfText.PdfStartPageArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.PdfText.PdfStartPageStore.Load(a.File, a.StampOnly)));
                }
                case "pdfStartPagesSave":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.PdfText.PdfStartPageArgs>(req.Args);
                    global::KitveiHakodesh.Core.PdfText.PdfStartPageStore.Save(a.File, a.Data);
                    return RpcResponse.Ok(MsgPack.Ser(true));
                }

                // The in-book search in the library search's query language (Core); Language=false: use the substring search.
                case "linesLanguageSearch":
                {
                    var a = MsgPack.De<LinesLanguageSearchArgs>(req.Args);
                    var languageTriples = a.RangeTriples ?? Array.Empty<int>();
                    var languageRanges = new List<(int, int, int)>(languageTriples.Length / 3);
                    for (int i = 0; i + 2 < languageTriples.Length; i += 3) languageRanges.Add((languageTriples[i], languageTriples[i + 1], languageTriples[i + 2]));
                    var found = seforim.LanguageSearch(a.Query ?? "", languageRanges, a.VersionId,
                                                       a.MaxWordDistance ?? int.MaxValue, a.RequireOrdered);
                    return RpcResponse.Ok(MsgPack.Ser(found is null ? new LinesLanguageSearchResult()
                        : new LinesLanguageSearchResult { Language = true, BookIds = found.BookIds, LineIndexes = found.LineIndexes, Counts = found.Counts, Words = found.Words }));
                }

                case "getLineIds":
                {
                    var a = MsgPack.De<LineIdsByRangeArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new LineIdsByRangeResult { Ids = seforim.Queries.GetLineIds(a.BookId, a.FromIndex, a.ToIndex) }));
                }

                case "resolveParallelPlace":
                {
                    var a = MsgPack.De<ParallelPlaceArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.ResolveParallelPlace(a.ReaderBookId, a.ReaderLineId, a.TargetBookId, a.TitlePath)));
                }

                case "prepareParallelPlace":
                {
                    var a = MsgPack.De<ParallelPlacePrepareArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.PrepareParallelPlace(a.BookIds ?? new List<int>())));
                }

                case "getBookMetadata":
                {
                    var a = MsgPack.De<BookMetadataArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new BookMetadataResult { Metadata = seforim.Queries.GetBookMetadata(a.BookId) }));
                }

                case "getBookVersions":
                {
                    var a = MsgPack.De<BookVersionsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new BookVersionsResult { Rows = seforim.Queries.GetBookVersions(a.BookId) }));
                }

                // ── Seforim DB — TOC ───────────────────────────────────────────
                case "getAllTocEntries":
                {
                    var a = MsgPack.De<TocByBookArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(TocEntriesResult.From(seforim.Queries.GetAllTocEntries(a.BookId))));
                }

                case "getAltTocForBook":
                {
                    var a = MsgPack.De<TocByBookArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(AltTocForBookResult.From(seforim.Queries.GetAltTocForBook(a.BookId))));
                }

                // ── Seforim DB — commentary/links ──────────────────────────────
                case "getLineContents":
                {
                    var a = MsgPack.De<LineIdsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new LineContentsResult { Rows = seforim.Queries.GetLineContentsAcrossLibraries(a.LineIds ?? new()) }));
                }

                case "getWordLinkAnchorsForLines":
                {
                    var a = MsgPack.De<LineIdsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.GetWordLinkAnchorsForLines(a.Primary())));
                }

                case "getLineNotesForLines":
                {
                    var a = MsgPack.De<LineIdsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.GetLineNotesForLines(a.Primary())));
                }

                case "getLineDecorationsForLines":
                {
                    var a = MsgPack.De<LineDecorationsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.GetLineDecorationsForLines(a.AnchorLineIds, a.NoteLineIds)));
                }

                case "getWordLinkPreview":
                {
                    var a = MsgPack.De<LineIdArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.GetWordLinkPreview(a.LineId)));
                }

                case "getWordLinkAnchorTargetsForBook":
                {
                    var a = MsgPack.De<BookIdArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.GetWordLinkAnchorTargetsForBook(a.BookId)));
                }

                case "getAllConnectionTypes":
                    return RpcResponse.Ok(MsgPack.Ser(new ConnectionTypesResult { Rows = seforim.Queries.GetAllConnectionTypes() }));

                case "getDefaultCommentators":
                {
                    var a = MsgPack.De<BookIdArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new DefaultCommentatorsResult { Rows = seforim.Queries.GetDefaultCommentators(a.BookId) }));
                }

                case "getSectionWithCommentary":
                {
                    var a = MsgPack.De<SectionNavArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new SectionNavResult { Rows = seforim.Queries.GetSectionWithCommentary(a.MainBookId, a.CommentaryBookId, a.LineIndex, a.Direction != "prev") }));
                }

                case "getTocSectionWithCommentary":
                {
                    var a = MsgPack.De<TocSectionArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new TocSectionResult { Rows = seforim.Queries.GetTocSectionWithCommentary(a.MainBookId, a.CommentaryBookId, a.RangePairs, a.Direction != "prev") }));
                }

                // The commentary panel, windowed: a line change is ONE call (the list as metadata,
                // the start row, the window there with its text); scrolling asks for more rows.
                case "getCommentaryWindow":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDb.CommentaryWindowRequest>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.BookView.CommentaryWindowContents.ReadWindow(
                        seforim.Queries, userSettings.AnnotationsOrNull, a)));
                }

                case "getCommentaryRows":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDb.CommentaryRowsRequest>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.BookView.CommentaryWindowContents.ReadRows(
                        seforim.Queries, userSettings.AnnotationsOrNull, a)));
                }

                // Every group's details (no rows): the filter tree and the commentator picker, when opened.
                case "getCommentaryGroupDetails":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDb.CommentaryPanelListRequest>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.GetCommentaryGroupDetails(a)));
                }

                // The commentary panel's search, over its list's lines in Core: answers the matching rows.
                case "commentarySearch":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDb.CommentarySearchRequest>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.SearchCommentaryList(fts.Coordinator, a, ct)));
                }

                case "getCommentaryFilterGroups":
                {
                    var a = MsgPack.De<BookIdArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.GetCommentaryFilterGroups(a.BookId)));
                }

                case "getRelatedBooks":
                {
                    var a = MsgPack.De<RelatedBooksArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.GetRelatedBooks(a.BookId)));
                }

                case "resolveRelatedTarget":
                {
                    var a = MsgPack.De<RelatedTargetArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new RelatedTargetResult
                    {
                        LineIndex = seforim.Queries.ResolveRelatedTarget(a.FromBookId, a.TopLineIndex, a.Target),
                    }));
                }

                case "getTocPathsForLines":
                {
                    var a = MsgPack.De<LineIdsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.GetTocPathsForLinesAcrossLibraries(a.LineIds ?? new())));
                }

                case "getBookSummaries":
                {
                    var a = MsgPack.De<BookIdsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new BookSummariesResult { Rows = seforim.Queries.GetBookSummaries(a.BookIds) }));
                }

                // The bibliography: a thin ranked id list, then print places / dates per shown row.
                case "searchBibliography":
                {
                    var a = MsgPack.De<BibliographySearchArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new BibliographyIdsResult { BookIds = seforim.Queries.SearchBibliography(a.Query) }));
                }

                case "getBookPublications":
                {
                    var a = MsgPack.De<BookIdsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new BookPublicationsResult { Rows = seforim.Queries.GetBookPublications(a.BookIds) }));
                }

                case "findCatalogBooks":
                {
                    var a = MsgPack.De<FindCatalogBooksArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new CatalogBooksResult { Rows = seforim.Queries.FindCatalogBooks(a.Query, a.Limit, a.Prefix) }));
                }

                case "findCatalogCategoryTitles":
                {
                    var a = MsgPack.De<FindCatalogCategoryTitlesArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new CatalogCategoryTitlesResult { Titles = seforim.Queries.FindCatalogCategoryTitles(a.Query, a.Limit) }));
                }

                case "resolveCatalogBook":
                {
                    var a = MsgPack.De<ResolveCatalogBookArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new CatalogBookResult { Book = seforim.Queries.ResolveCatalogBook(a.BookId, a.Title) }));
                }

                case "getCatalogTree":
                {
                    var a = MsgPack.De<CatalogTreeArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new CatalogTreeResult { Tree = seforim.Queries.GetCatalogTree(a.Path, a.IncludeBooks) }));
                }

                case "orderBooks":
                {
                    var a = MsgPack.De<OrderBooksArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new OrderBooksResult { BookIds = seforim.Queries.OrderBooks(a.BookIds, a.Order) }));
                }

                case "getCategoryContents":
                {
                    var a = MsgPack.De<CategoryIdArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.GetCategoryContents(a.CategoryId)));
                }

                case "listAdditionalLibraries":
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.GetAdditionalLibraries()));

                case "addAdditionalLibrary":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDb.AddAdditionalLibraryArgs>(req.Args);
                    var added = seforim.Queries.AddAdditionalLibrary(a.Path, a.Label);
                    RebuildSearchIndexForLibraries(fts);
                    // Its links to main books are ready before the user opens one (seconds, in the background).
                    _ = Task.Run(() =>
                    {
                        try { seforim.Queries.PrepareAdditionalLibraryLinks(); }
                        catch (Exception ex) { logger.LogError(ex, "extra library back-link index build failed"); }
                    });
                    return RpcResponse.Ok(MsgPack.Ser(added));
                }

                // The user pressed "check for update" on an extra library: its own signed manifest is fetched and
                // verified (nothing is downloaded or changed).
                case "checkAdditionalLibraryUpdate":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDb.AdditionalLibrarySlotArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await seforim.Queries.CheckAdditionalLibraryUpdateAsync(a.Slot)));
                }

                // Installs the newer version (background, resumable); the page polls the status while it runs.
                case "startAdditionalLibraryUpdate":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDb.AdditionalLibrarySlotArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.StartAdditionalLibraryUpdate(a.Slot)));
                }

                case "additionalLibraryUpdateStatus":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDb.AdditionalLibrarySlotArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.GetAdditionalLibraryUpdateStatus(a.Slot)));
                }

                // Turns automatic updates on or off for one library (off until the user turns them on).
                case "setAdditionalLibraryAutoUpdate":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDb.AdditionalLibraryAutoUpdateArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.SetAdditionalLibraryAutoUpdate(a.Slot, a.Enabled)));
                }

                // Switches one library on or off (off: its books are hidden everywhere; nothing is deleted).
                case "setAdditionalLibraryEnabled":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDb.AdditionalLibraryOptionArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.SetAdditionalLibraryEnabled(a.Slot, a.Value)));
                }

                // Hides one library's books that the main library already has (same folder, same title).
                case "setAdditionalLibraryHideDuplicates":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDb.AdditionalLibraryOptionArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.SetAdditionalLibraryHideDuplicates(a.Slot, a.Value)));
                }

                // Renames the badge of one library (the short tag shown in the tooltip after a book's title).
                case "renameAdditionalLibrary":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDb.AdditionalLibraryRenameArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.RenameAdditionalLibrary(a.Slot, a.Label)));
                }

                // What the user has on a library's books (asked before removing it).
                case "countAdditionalLibraryUserData":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDb.AdditionalLibrarySlotArgs>(req.Args);
                    var counts = userSettings.AnnotationsOrNull?.CountOfLibrarySlot(a.Slot)
                                 ?? new global::KitveiHakodesh.Core.UserAnnotations.UserDataCounts();
                    return RpcResponse.Ok(MsgPack.Ser(counts));
                }

                // Deletes the user's highlights, notes, bookmarks and editions on a (removed) library's books.
                case "deleteAdditionalLibraryUserData":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDb.AdditionalLibrarySlotArgs>(req.Args);
                    userSettings.AnnotationsOrNull?.DeleteOfLibrarySlot(a.Slot);
                    return RpcResponse.Ok(MsgPack.Ser(true));
                }

                // The app reset's opt-in choice: all of the user's own highlights, notes, bookmarks and editions.
                case "deleteAllUserData":
                {
                    userSettings.AnnotationsOrNull?.DeleteAll();
                    return RpcResponse.Ok(MsgPack.Ser(true));
                }

                case "removeAdditionalLibrary":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDb.AdditionalLibrarySlotArgs>(req.Args);
                    var left = seforim.Queries.RemoveAdditionalLibrary(a.Slot);
                    RebuildSearchIndexForLibraries(fts);
                    return RpcResponse.Ok(MsgPack.Ser(left));
                }

                case "getCategoryChain":
                {
                    var a = MsgPack.De<CategoryIdArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new CategoryChainResult { Rows = seforim.Queries.GetCategoryChain(a.CategoryId ?? 0) }));
                }

                case "getCategoryChains":
                {
                    var a = MsgPack.De<CategoryIdsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new CategoryChainsResult { Chains = seforim.Queries.GetCategoryChains(a.CategoryIds ?? new()) }));
                }

                case "resolveCatalogPath":
                {
                    var a = MsgPack.De<CatalogPathArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(seforim.Queries.ResolveCatalogPath(a.Titles)));
                }

                case "getBookCategoryChains":
                {
                    var a = MsgPack.De<BookIdsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new BookCategoryChainsResult { Rows = seforim.Queries.GetBookCategoryChains(a.BookIds) }));
                }

                case "filterBooksBySelection":
                {
                    var a = MsgPack.De<FilterBooksBySelectionArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new OrderBooksResult { BookIds = seforim.Queries.FilterBooksBySelection(a.BookIds, a.Rules) }));
                }

                // A search filter change: does the new selection only narrow the searched one?
                case "isSelectionWithin":
                {
                    var a = MsgPack.De<IsSelectionWithinArgs>(req.Args);
                    var outers = a.Outers.Select(o => (o.Selection, o.AtBookIds)).ToList();
                    return RpcResponse.Ok(MsgPack.Ser(new IsSelectionWithinResult { Within = seforim.Queries.IsSelectionWithin(a.Rules, a.AtBookIds, outers) }));
                }

                // Book and lineIndex of each line id, in one call.
                case "getLinePositions":
                {
                    var a = MsgPack.De<LineIdsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new LinePositionsResult { Rows = seforim.Queries.GetLinePositionsAcrossLibraries(a.LineIds ?? new()) }));
                }

                // ── Seforim DB — dictionary sources (מצודת/מלבי״ם/מנחם/ערוך) ────
                // Library books by name (daily-learning cycles): per group, the first found; 0 = none.
                // Daily-learning cards: each card's book and place, all cards in one call (Core).
                case "resolveDailyLearning":
                {
                    var a = MsgPack.De<DailyLearningTargetsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new DailyLearningPlacesResult
                    {
                        Places = global::KitveiHakodesh.Core.SeforimDb.SeforimDbDailyLearningTargets.Resolve(seforim.Queries, a.Targets ?? []),
                    }));
                }

                case "findBooksByName":
                {
                    var a = MsgPack.De<FindBooksByNameArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new FindBooksByNameResult { BookIds = seforim.Queries.FindBooksByName(a.Groups) }));
                }

                // Many lines by (bookId, lineIndex) in one call; rows in no particular order.
                // These line indexes of one book, through a version's overlay when versionId > 0.
                case "getLinesByIndexes":
                {
                    var a = MsgPack.De<LinesByIndexesArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new LinesResult { Rows = seforim.Queries.GetLinesByIndexes(a.BookId, a.LineIndexes ?? [], a.VersionId) }));
                }

                // ── Error-report provenance ────────────────────────────────────
                case "getBookSourceName":
                {
                    var a = MsgPack.De<BookIdArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new BookSourceNameResult { Rows = seforim.Queries.GetBookSourceName(a.BookId) }));
                }

                case "getLibraryDbVersion":
                    return RpcResponse.Ok(MsgPack.Ser(new SchemaMetaValueResult { Rows = seforim.Queries.GetLibraryDbVersion() }));

                case "getLineRefAndContent":
                {
                    var a = MsgPack.De<LineByIndexArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new LineRefResult { Rows = seforim.Queries.GetLineRefAndContent(a.BookId, a.LineIndex) }));
                }

                // ── User settings (highlights/notes) — read + write ────────────
                // ── User annotations (highlights, notes, bookmarks) ──
                case "getUserHighlights":
                {
                    var a = MsgPack.De<UserHighlightsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(userSettings.GetHighlights(a.BookIds ?? [])));
                }

                case "getUserHighlightsForLines":
                {
                    var a = MsgPack.De<UserNotesArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(userSettings.GetHighlightsForLines(a.BookIds ?? [], a.LineIds ?? [])));
                }

                case "applyUserHighlightEdits":
                {
                    var a = MsgPack.De<UserHighlightEditsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new UserHighlightEditsResult { Ids = userSettings.ApplyHighlightEdits(a.Edits ?? []) }));
                }

                case "getUserNotes":
                {
                    var a = MsgPack.De<UserNotesArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(userSettings.GetNotes(a.BookIds ?? [], a.LineIds ?? [])));
                }

                case "getUserBookNotes":
                {
                    var a = MsgPack.De<UserBookNotesArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(userSettings.GetBookNotes(a.BookId)));
                }

                case "getUserAnnotationListPage":
                {
                    var a = MsgPack.De<UserAnnotationListArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(userSettings.GetListPage(
                        a.Kind == "highlights", a.Search, a.Color, a.From, a.To, a.Offset, a.Limit, seforim.Queries)));
                }

                case "addUserNote":
                {
                    var a = MsgPack.De<AddUserNoteArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(userSettings.AddNote(a.BookId, a.LineId, a.StartOffset, a.EndOffset, a.Quote ?? "")));
                }

                case "updateUserNote":
                {
                    var a = MsgPack.De<UpdateUserNoteArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new UpdateUserNoteResult { UpdatedAt = userSettings.UpdateNoteText(a.Id, a.Text ?? "") }));
                }

                case "getOtzariaNotesState":
                    return RpcResponse.Ok(MsgPack.Ser(userSettings.GetOtzariaNotesState()));

                case "moveNotesToOtzaria":
                    return RpcResponse.Ok(MsgPack.Ser(new MoveNotesToOtzariaResult { Moved = userSettings.MoveNotesToOtzaria() }));

                case "deleteUserNote":
                {
                    var a = MsgPack.De<DeleteUserNoteArgs>(req.Args);
                    userSettings.DeleteNote(a.Id);
                    return RpcResponse.Ok(MsgPack.Ser(new DoneResult()));
                }

                case "discardNotesNotInOtzaria":
                    userSettings.DiscardNotesNotInOtzaria();
                    return RpcResponse.Ok(MsgPack.Ser(new DoneResult()));

                case "getUserBookmarks":
                {
                    var a = MsgPack.De<UserBookmarksArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(userSettings.GetBookmarks(a.Owner ?? "")));
                }

                case "applyUserBookmarkEdits":
                {
                    var a = MsgPack.De<UserBookmarkEditsArgs>(req.Args);
                    userSettings.ApplyBookmarkEdits(a.Owner ?? "", a.DeleteIds ?? [], a.Upserts ?? []);
                    return RpcResponse.Ok(MsgPack.Ser(new DoneResult()));
                }

                // ── Full-text search (FtsLib) ──────────────────────────────────
                // Snippet texts for the rows a page shows (the hits already carry their descriptors).
                case "ftsSnippetTexts":
                {
                    var a = MsgPack.De<FtsSnippetTextsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(fts.SnippetTexts(a.LineIds ?? new(), a.ShortLineIds ?? new())));
                }

                // The results list's rows, one call per window: snippet text, TOC path and book (Core FtsResultRows).
                case "ftsResultRows":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDbFullTextSearch.FtsResultRowsRequest>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.SeforimDbFullTextSearch.FtsResultRows.Read(
                        fts.Coordinator, seforim.Queries, a)));
                }

                // The rows a page shows marked with their search's saved matcher - no search, no index.
                case "ftsMarkLines":
                {
                    var a = MsgPack.De<FtsMarkLinesArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(fts.MarkLines(a.Matcher ?? Array.Empty<byte>(), a.LineIds ?? new(), a.ContextWords)));
                }

                // A clicked or previewed hit: where its marked words stand in the stored line and its footnotes.
                case "ftsHitPlace":
                {
                    var a = MsgPack.De<FtsHitPlaceArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(fts.HitPlace(a.LineId, a.Marks ?? new())));
                }

                // The identity of the index now: cached results of another one are searched again.
                case "ftsIndexStamp":
                    return RpcResponse.Ok(MsgPack.Ser(new FtsIndexStampResult { Stamp = fts.IndexStamp() }));

                // Notebook autocomplete: the words that follow the text before the caret (Core
                // SeforimDbFtsCompletion). A newer call from the same editor cancels this one.
                case "ftsComplete":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDbFullTextSearch.FtsCompleteRequest>(req.Args);
                    try { return RpcResponse.Ok(MsgPack.Ser(fts.Coordinator.Complete(a, seforim.Queries, catalogToc.Coordinator.TryGetSearchableIndex(out var catalogIndex) ? catalogIndex : null, ct))); }
                    catch (OperationCanceledException) { return RpcResponse.Ok(MsgPack.Ser(new global::KitveiHakodesh.Core.SeforimDbFullTextSearch.FtsCompleteResult { Text = a.Text })); }
                }

                // The editor closed: free its autocomplete run.
                case "ftsCompleteClose":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.SeforimDbFullTextSearch.FtsCompleteRequest>(req.Args);
                    fts.Coordinator.CloseCompletion(a.EditorId);
                    return RpcResponse.Ok(MsgPack.Ser(new global::KitveiHakodesh.Core.SeforimDbFullTextSearch.FtsCompleteResult()));
                }

                case "ftsResetIndex":
                    fts.ResetIndex();
                    return RpcResponse.Ok(MsgPack.Ser(new ResetResult()));

                // Rebuild the index in a book order the user made the default (results stream in it).
                case "ftsSetBookOrder":
                {
                    var a = MsgPack.De<FtsSetBookOrderArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new FtsSetBookOrderResult { BookOrder = fts.SetBookOrder(a.BookOrder) }));
                }

                // ── Catalog TOC-path search (engine) ───────────────────────────
                case "catalogTocSearch":
                {
                    var a = MsgPack.De<CatalogTocSearchArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(catalogToc.Search(a.Query ?? "")));
                }

                // Book-title search over the same index (level-0 docs only), book ids in rank order.
                case "catalogTitleSearch":
                {
                    var a = MsgPack.De<CatalogTitleSearchArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(catalogToc.SearchTitles(a.Query ?? "")));
                }

                case "catalogTocStatus":
                    return RpcResponse.Ok(MsgPack.Ser(catalogToc.Status()));

                // The home and address bars' quick search: catalog, HebrewBooks, files; the page asks each
                // source in its own call (Sources) so a slow one never blocks the rest (Core GlobalQuickSearch).
                case "globalSearch":
                {
                    var a = MsgPack.De<GlobalSearchArgs>(req.Args);
                    int[] order = a.SegmentOrder is { Length: 4 } o ? o : [0, 2, 3, 1];
                    return RpcResponse.Ok(MsgPack.Ser(await global::KitveiHakodesh.Core.QuickSearch.GlobalQuickSearch.SearchAsync(
                        a.Query ?? "", string.IsNullOrWhiteSpace(a.FileQuery) ? a.Query ?? "" : a.FileQuery,
                        a.LocalFolder, order, a.SegmentMask == 0 ? 15 : a.SegmentMask, a.Sources == 0 ? 15 : a.Sources,
                        catalogToc.Coordinator, locator.Coordinator,
                        (query, localFolder, limit, token) => hebrewBooks.Search(query, localFolder, limit, supersedePrevious: false, token, quickSearch: true).Books,
                        globalSearchSessions, ct)));
                }

                // The book catalog page's own search: the catalog only, optionally narrowed to some shelves.
                case "catalogSearch":
                {
                    var a = MsgPack.De<CatalogSearchArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await global::KitveiHakodesh.Core.QuickSearch.CatalogQuickSearch.SearchAsync(
                        a.Query ?? "", a.CategoryIds, a.FirstRows, catalogToc.Coordinator, globalSearchSessions, ct, a.BooksOnly)));
                }

                // Rows [from, to) of an open quick search: read from its stored fields now, nothing cached.
                case "globalSearchRows":
                {
                    var a = MsgPack.De<GlobalSearchRowsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(globalSearchSessions.ReadRows(
                        a.SearchId ?? "", a.Mask == 0 ? 15 : a.Mask, a.From, a.To, ct)));
                }

                // ── UserSpace: one ranked search over the user's catalog categories + folders ──
                // Full-text search of computer folders without an index (Core UserSpaceFolderTextSearch):
                // start returns an id, the page polls for the files found so far, cancel stops it.
                case "userSpaceFolderTextSearchStart":
                {
                    var a = MsgPack.De<UserSpaceFolderTextSearchStartArgs>(req.Args);
                    string id = userSpaceFolderTextSearch.Start(a.Query ?? "", a.Folders ?? new(), a.Skipped ?? new(), a.MatchCase, a.Searched, a.MaxWordDistance ?? int.MaxValue, a.RequireOrdered, a.SkipFiles, a.OnlyFiles, a.SkipAfterPath);
                    return RpcResponse.Ok(MsgPack.Ser(new StringResult { Value = id }));
                }
                // A stored search is brought up to date by reading only the files that changed since (Core UserSpaceFolderChangeScan):
                // the marker is taken before the search starts, the scan afterwards reports what changed under the folders since it.
                case "userSpaceFolderChangeMarker":
                {
                    var a = MsgPack.De<UserSpaceFolderChangeArgs>(req.Args);
                    var marker = await Task.Run(() => global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderChangeScan.Capture(a.Folders ?? new()));
                    return RpcResponse.Ok(MsgPack.Ser(marker));
                }
                case "userSpaceFolderChangeScan":
                {
                    var a = MsgPack.De<UserSpaceFolderChangeArgs>(req.Args);
                    var changes = await Task.Run(() => global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderChangeScan.Scan(
                        a.Folders ?? new(), a.Skipped ?? new(), a.Marker ?? new(), a.KnownPaths ?? new()));
                    return RpcResponse.Ok(MsgPack.Ser(changes));
                }
                case "userSpaceFolderTextSearchPoll":
                {
                    var a = MsgPack.De<UserSpaceFolderTextSearchPollArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(userSpaceFolderTextSearch.Poll(a.SearchId ?? "", a.FromFile)));
                }
                case "userSpaceFolderTextSearchCancel":
                    userSpaceFolderTextSearch.Cancel(MsgPack.De<UserSpaceFolderTextSearchPollArgs>(req.Args).SearchId ?? "");
                    return RpcResponse.Ok(MsgPack.Ser(new PongResult()));
                case "userSpaceSearch":
                {
                    var a = MsgPack.De<UserSpaceSearchArgs>(req.Args);
                    var roots = (a.Roots ?? new()).Select(r => new global::KitveiHakodesh.Core.UserSpace.UserSpaceRoot(r.CategoryId, r.Folder, r.Volume)).ToList();
                    return RpcResponse.Ok(MsgPack.Ser(await global::KitveiHakodesh.Core.UserSpace.UserSpaceSearch.SearchAsync(
                        a.Query ?? "", roots, catalogToc.Coordinator, locator.Coordinator, ct)));
                }

                // Torat Emet book folders found on this computer (Core UserSpaceDefaultFolders): the host decides which it has added.
                // The directory walk runs on the pool, off the request thread, and stops when the request is cancelled.
                case "claimDefaultUserSpaceFolders":
                    return RpcResponse.Ok(MsgPack.Ser(await Task.Run(
                        () => global::KitveiHakodesh.Core.UserSpace.UserSpaceDefaultFolders.Find(null, ct), ct)));

                // The Hebrew names of the default roots among the given computer folders (Core UserSpaceDefaultFolders.Titles).
                case "userSpaceRootTitles":
                {
                    var a = MsgPack.De<StringListArg>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await Task.Run(
                        () => global::KitveiHakodesh.Core.UserSpace.UserSpaceDefaultFolders.Titles(a.Values ?? [], null, ct), ct)));
                }

                // Hebrew title + path line of recent files/folders (Core LocalPathDisplay), one batch.
                case "displayLocalPaths":
                {
                    var a = MsgPack.De<DisplayLocalPathsArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.LocalFiles.ToratEmet.LocalPathDisplay.Resolve(a.Paths ?? [], a.IsFolder ?? [])));
                }

                // ── Indexed full-text search of computer folders (Core UserSpaceFolderIndexes): one index per added folder ──
                // Adds a folder: a new index built in the background, or the indexed folder that already holds it.
                case "userSpaceFolderIndexAdd":
                {
                    var a = MsgPack.De<UserSpaceFolderIndexFolderArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await userSpaceFolderIndexes.AddFolderAsync(a.Folder ?? "", a.Location)));
                }

                // Where a place's indexes are kept (beside the app, or the folder the user chose).
                case "userSpaceFolderIndexGetLocation":
                {
                    var a = MsgPack.De<UserSpaceFolderIndexFolderArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexes.Location(a.Location ?? "")));
                }

                // Keeps a place's indexes in another folder ("" = beside the app) and moves the existing ones there now.
                case "userSpaceFolderIndexSetLocation":
                {
                    var a = MsgPack.De<UserSpaceFolderIndexFolderArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await userSpaceFolderIndexes.MoveLocationAsync(a.Location ?? "", a.Folder ?? "")));
                }

                // Removes a folder's index: its build is cancelled and its whole directory deleted (the result names a failed delete).
                case "userSpaceFolderIndexRemove":
                {
                    var a = MsgPack.De<UserSpaceFolderIndexFolderArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await userSpaceFolderIndexes.RemoveFolderAsync(a.Folder ?? "")));
                }

                // The indexes of another installation or computer in a folder the user picked.
                case "userSpaceFolderIndexFindImportable":
                {
                    var a = MsgPack.De<UserSpaceFolderIndexFolderArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await userSpaceFolderIndexes.FindImportableAsync(a.Folder ?? "")));
                }

                // Copies one of them here, as the index of the folder that holds the same files on this computer.
                case "userSpaceFolderIndexImport":
                {
                    var a = MsgPack.De<UserSpaceFolderIndexImportArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await userSpaceFolderIndexes.ImportAsync(a.Source ?? "", a.Folder ?? "", a.Replace)));
                }

                // Deletes a place's indexes and builds them again from nothing ("" or what went wrong, one line per index).
                case "userSpaceFolderIndexReset":
                {
                    var a = MsgPack.De<UserSpaceFolderIndexFolderArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await userSpaceFolderIndexes.ResetLocationAsync(a.Location ?? "")));
                }

                // Pauses or resumes a folder's index (kept across restarts): a pause stops its pass and PDF reading, a resume goes on.
                case "userSpaceFolderIndexSetPaused":
                {
                    var a = MsgPack.De<UserSpaceFolderIndexFolderArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await userSpaceFolderIndexes.SetPausedAsync(a.Folder ?? "", a.Paused)));
                }

                // TOC paths of indexed-search hits in FastDocView formats (their kept index's headings; Core UserSpaceFolderIndexes).
                case "userSpaceFolderIndexTocPaths":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexTocPathsRequest>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await userSpaceFolderIndexes.TocPathsAsync(a, ct)));
                }

                // A range of an indexed file's blocks (a result row's preview; Core UserSpaceFolderIndexes).
                case "userSpaceFolderIndexBlocks":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexBlocksRequest>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await userSpaceFolderIndexes.BlocksAsync(a, ct)));
                }

                // Snippets of indexed-search hits the page shows (its rows on screen), from the live search (Core UserSpaceFolderIndexes).
                case "userSpaceFolderIndexSnippets":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexSnippetsRequest>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await userSpaceFolderIndexes.SnippetsAsync(a, ct)));
                }

                // Pages of indexed-search PDF hits shown as page strips (no text read; Core UserSpaceFolderIndexes).
                case "userSpaceFolderIndexHitPlaces":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexHitPlacesRequest>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await userSpaceFolderIndexes.HitPlacesAsync(a, ct)));
                }

                // TOC paths of pages of a PDF's results on screen (its outline, read once per file; Core PdfiumOutline).
                case "pdfTocPaths":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.PdfText.PdfTocPathsRequest>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await Task.Run(() => global::KitveiHakodesh.Core.PdfText.PdfiumOutline.Run(a), ct)));
                }

                // A strip (or whole page, or page top) of a PDF result on screen: one image per call, the file kept open between calls.
                case "pdfPageImages":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.PdfText.PdfPageImagesRequest>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await Task.Run(() => global::KitveiHakodesh.Core.PdfText.PdfPageImagesCommand.Run(a, ct), ct)));
                }

                // OCR of an area the PDF reader selected (Core PdfOcr: PDFium draws it, native Tesseract reads it).
                case "pdfOcrArea":
                {
                    IdleMemoryTrimmer.Touch();
                    var a = MsgPack.De<global::KitveiHakodesh.Core.Ocr.PdfOcrAreaArgs>(req.Args);
                    var areas = (a.Areas ?? []).Select(p => new global::KitveiHakodesh.Core.Ocr.PdfPageArea(p.PageIndex, p.Left, p.Top, p.Right, p.Bottom)).ToList();
                    string text = await global::KitveiHakodesh.Core.Ocr.PdfOcr.ReadAreaAsync(a.Source ?? new(), areas, global::KitveiHakodesh.Core.Ocr.PdfOcrScripts.Parse(a.Script), ct);
                    return RpcResponse.Ok(MsgPack.Ser(new global::KitveiHakodesh.Core.Ocr.PdfOcrAreaResult { Text = text }));
                }

                // What the indexes hold under a search's folders, as one text (a restored tab searches again only when it differs).
                case "userSpaceFolderIndexStamp":
                {
                    var a = MsgPack.De<UserSpaceFolderIndexSearchArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexStampResult
                    {
                        Stamp = await userSpaceFolderIndexes.StampAsync(a.Folders ?? new(), ct),
                    }));
                }

                // The index holding a changed file takes it in; answers when that is over ("search again" waits for it).
                case "userSpaceFolderIndexUpdateFile":
                {
                    var a = MsgPack.De<UserSpaceFolderIndexFileArgs>(req.Args);
                    await userSpaceFolderIndexes.UpdateFileAsync(a.Path ?? "", ct);
                    return RpcResponse.Ok(MsgPack.Ser(new PongResult()));
                }

                case "userSpaceFolderIndexStatus":
                    return RpcResponse.Ok(MsgPack.Ser(await userSpaceFolderIndexes.StatusAsync()));

                // The files of a folder a search does not find (no text, text not read yet): the filter panel marks them.
                case "userSpaceFolderIndexUnsearchableFiles":
                {
                    var a = MsgPack.De<UserSpaceFolderIndexFolderArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(await userSpaceFolderIndexes.UnsearchableFilesAsync(a.Folder ?? "")));
                }

                // User-space folders kept by drive identity, added (never removed by this call: a page that could not read its list
                // must not empty the indexes) - their per-volume file indexes (Core LocalVolumeFileIndexes).
                case "addUserSpaceVolumeFolders":
                {
                    var a = MsgPack.De<UserSpaceVolumeFoldersArgs>(req.Args);
                    var volumes = locator.Coordinator.Volumes;
                    await Task.Run(() => { volumes.Start(); volumes.AddFolders(a.Folders ?? new()); }, ct);
                    return RpcResponse.Ok(MsgPack.Ser(new PongResult()));
                }

                // One user-space folder kept by drive identity, removed by the user.
                case "removeUserSpaceVolumeFolder":
                {
                    var a = MsgPack.De<global::KitveiHakodesh.Core.LocalFiles.LocalVolumeFolder>(req.Args);
                    var volumes = locator.Coordinator.Volumes;
                    await Task.Run(() => { volumes.Start(); volumes.RemoveFolder(a); }, ct);
                    return RpcResponse.Ok(MsgPack.Ser(new PongResult()));
                }

                // Each folder kept by drive identity under its drive's current letter ("" while the drive is not connected; Core LocalVolumes.Resolve).
                case "resolveUserSpaceVolumeFolders":
                {
                    var a = MsgPack.De<UserSpaceVolumeFoldersArgs>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(new UserSpaceVolumeFoldersResult { Paths = global::KitveiHakodesh.Core.LocalFiles.LocalVolumes.Resolve(a.Folders ?? new()) }));
                }

                // A page saved something every page shares: the others read it again (SharedDataChanges).
                case "announceSharedDataChange":
                {
                    var a = MsgPack.De<SharedDataChange>(req.Args);
                    SharedDataChanges.Announce(a.Name ?? "", a.Sender ?? "");
                    return RpcResponse.Ok(MsgPack.Ser(new PongResult()));
                }

                case "checkUserSpaceFolder":
                {
                    var a = MsgPack.De<StringArg>(req.Args);
                    return RpcResponse.Ok(MsgPack.Ser(global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderCheck.Check(
                        a.Value ?? "", locator.GetSearchExcludedFolders())));
                }

                // Why each index last (re)built — polled by the frontend, which logs each new
                // reason to its console. Read-only: never starts a build.
                case "indexBuildReasons":
                    return RpcResponse.Ok(MsgPack.Ser(new global::KitveiHakodesh.Core.Common.IndexBuildReasons
                    {
                        FullTextSearch = fts.Coordinator.LastBuildReason,
                        CatalogToc = catalogToc.Coordinator.LastBuildReason,
                        LocalFiles = locator.LastBuildReason,
                    }));

                case "catalogTocResetIndex":
                    catalogToc.ResetIndex();
                    return RpcResponse.Ok(MsgPack.Ser(new ResetResult()));

                default:
                    return RpcResponse.Err("Unknown op: " + req.Op);
            }
        }
        catch (OperationCanceledException)
        {
            return RpcResponse.Err("Cancelled.");
        }
        catch (Exception ex)
        {
            return RpcResponse.Err(req.Op, ex);
        }
    }

    // ── Streaming ops: many response frames pushed over the caller's ONE connection ──
    // The connection is the stream: each emitted frame is a normal {ok,result} envelope,
    // the last one carrying the op's terminal marker, then the service closes the pipe.
    // Client disconnect (broken pipe) is the cancel signal — no cancel op, no polling.

    /// <summary>Handles the streaming ops. Returns false when <paramref name="request"/> is
    /// a regular single-response op (the caller then uses <see cref="DispatchAsync"/>).</summary>
    public async Task<bool> TryDispatchStreamAsync(byte[] request, Func<byte[], Task> writeFrame, CancellationToken ct)
    {
        RpcRequest? req;
        try { req = MessagePack.MessagePackSerializer.Deserialize<RpcRequest>(request, MsgPack.Options); }
        catch { return false; }

        try
        {
            return await DispatchStreamOpAsync(req, writeFrame, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Send the failure as a frame so the client console shows the whole exception
            // instead of a dropped connection. When the client has gone (page reload, closed
            // view: a broken pipe), that write fails too: the stream simply ends - a normal
            // disconnect, not an error. Any other write failure is still reported.
            try { await writeFrame(RpcResponse.Err(req!.Op!, ex)); }
            catch (Exception gone) when (gone is System.IO.IOException or ObjectDisposedException or OperationCanceledException)
            {
                // Client disconnected: end the stream quietly - unless the op itself failed for
                // another reason, which still deserves a trace.
                if (ex is not System.IO.IOException and not ObjectDisposedException)
                    HandledErrorLog.Report("Dispatcher.TryDispatchStreamAsync (client gone)", ex);
            }
            catch (Exception swallowed) { HandledErrorLog.Report("Dispatcher.TryDispatchStreamAsync", swallowed); }
            return true;
        }
    }

    private async Task<bool> DispatchStreamOpAsync(RpcRequest? req, Func<byte[], Task> writeFrame, CancellationToken ct)
    {
        switch (req?.Op)
        {
            // Full-text search: result batches stream until Done.
            case "ftsSearchStream":
            {
                IdleMemoryTrimmer.Touch();
                var a = MsgPack.De<FtsSearchStreamArgs>(req.Args);
                await fts.StreamSearch(
                    a.Query ?? "", a.MaxWordDistance, a.RequireOrdered, a.ContextWords,
                    chunk => writeFrame(RpcResponse.Ok(MsgPack.Ser(chunk))), ct, a.ResumeAfterPosition,
                    selection: a.Selection, atBookIds: a.AtBookIds,
                    searchedScopes: a.SearchedScopes, skipPositions: a.SkipPositions,
                    indexStamp: a.IndexStamp, afterOthers: a.AfterOthers);
                return true;
            }

            // Combined search (words and meaning, one list): the full-text stream above and the search by meaning on the
            // app's current semantic source, merged in Core SemanticSearch.CombinedSearch; frames as ftsSearchStream's.
            case "combinedSearchStream":
            {
                IdleMemoryTrimmer.Touch();
                var a = MsgPack.De<FtsSearchStreamArgs>(req.Args);
                await global::KitveiHakodesh.Core.SemanticSearch.CombinedSearch.StreamAsync(a.Query ?? "", a.Selection, a.AtBookIds,
                    semantic.Search,
                    emit => fts.StreamSearch(a.Query ?? "", a.MaxWordDistance, a.RequireOrdered, a.ContextWords, emit, ct,
                        selection: a.Selection, atBookIds: a.AtBookIds, afterOthers: a.AfterOthers),
                    chunk => writeFrame(RpcResponse.Ok(MsgPack.Ser(chunk))), ct);
                return true;
            }

            // OCR text layer: one frame per page as it is read (any order); the stream ends when every page is done.
            case "pdfOcrTextLayerStream":
            {
                IdleMemoryTrimmer.Touch();
                var a = MsgPack.De<global::KitveiHakodesh.Core.Ocr.PdfOcrPagesArgs>(req.Args);
                await global::KitveiHakodesh.Core.Ocr.PdfOcr.TextLayerAsync(a.Source ?? new(), a.Pages ?? [],
                    global::KitveiHakodesh.Core.Ocr.PdfOcrScripts.Parse(a.Script), a.Dpi > 0 ? a.Dpi : 200,
                    page => writeFrame(RpcResponse.Ok(MsgPack.Ser(page))), ct);
                return true;
            }

            // Page headers read by OCR (the contents-from-headers scan of pages with no text): one frame per page.
            case "pdfOcrHeadersStream":
            {
                IdleMemoryTrimmer.Touch();
                var a = MsgPack.De<global::KitveiHakodesh.Core.Ocr.PdfOcrPagesArgs>(req.Args);
                await global::KitveiHakodesh.Core.Ocr.PdfOcr.HeadersAsync(a.Source ?? new(), a.Pages ?? [],
                    line => writeFrame(RpcResponse.Ok(MsgPack.Ser(line))), ct);
                return true;
            }

            // Lossless compression of one PDF, compressed and checked in a helper process (Core PdfCompressJobs): progress frames, then one
            // with Done. The page closing the stream is its Stop: the helper is ended and its file deleted.
            case "pdfCompressStream":
            {
                IdleMemoryTrimmer.Touch();
                var a = MsgPack.De<PdfCompressArgs>(req.Args);
                if (!localFileGrants.TryValidateForShellOpen(a.Path, out string full, out string error))
                    await writeFrame(RpcResponse.Ok(MsgPack.Ser(new global::KitveiHakodesh.Core.PdfCompress.PdfCompressFrame { Done = true, Status = "Failed", Error = error })));
                else
                    await pdfCompress.RunAsync(full, frame => writeFrame(RpcResponse.Ok(MsgPack.Ser(frame))), ct);
                return true;
            }

            // Index-build progress: a snapshot per change, ends at the terminal state.
            case "ftsIndexProgressStream":
            {
                IdleMemoryTrimmer.Touch();
                await fts.StreamIndexingProgress(
                    s => writeFrame(RpcResponse.Ok(MsgPack.Ser(s))), ct);
                return true;
            }

            // Indexed folder search: frames of located hits in arrival order until one with Done (Core UserSpaceFolderIndexes).
            case "userSpaceFolderIndexSearchStream":
            {
                IdleMemoryTrimmer.Touch();
                var a = MsgPack.De<UserSpaceFolderIndexSearchArgs>(req.Args);
                await userSpaceFolderIndexes.SearchAsync(a.Options ?? new(), a.Folders ?? new(),
                    frame => writeFrame(RpcResponse.Ok(MsgPack.Ser(frame))), ct);
                return true;
            }

            // HebrewBooks search through the user's DT search (hbsearch.exe): frames shaped as the indexed folder search's (Core HebrewBooksDtSearch).
            case "hebrewBooksDtSearchStream":
            {
                IdleMemoryTrimmer.Touch();
                var a = MsgPack.De<global::KitveiHakodesh.Core.HebrewBooks.DtSearch.HebrewBooksDtSearchArgs>(req.Args);
                await global::KitveiHakodesh.Core.HebrewBooks.DtSearch.HebrewBooksDtSearch.SearchAsync(a,
                    frame => writeFrame(RpcResponse.Ok(MsgPack.Ser(frame))), ct);
                return true;
            }

            // Volumes came or went (a drive plugged in, pulled, or given another letter): a frame now and on every change (Core LocalVolumeWatcher).
            case "userSpaceVolumesStream":
            {
                global::KitveiHakodesh.Core.LocalFiles.LocalVolumeWatcher.Start();
                while (!ct.IsCancellationRequested)
                {
                    long version = global::KitveiHakodesh.Core.LocalFiles.LocalVolumeWatcher.Version;
                    await writeFrame(RpcResponse.Ok(MsgPack.Ser(new UserSpaceVolumesChangedFrame { Version = version })));
                    try { await global::KitveiHakodesh.Core.LocalFiles.LocalVolumeWatcher.WaitForChangeAsync(version, ct); }
                    catch (OperationCanceledException) { break; }
                }
                return true;
            }

            // Shared data another page changed: a frame now and one per change, open for the page's life (SharedDataChanges).
            case "sharedDataChangesStream":
            {
                await SharedDataChanges.StreamAsync(change => writeFrame(RpcResponse.Ok(MsgPack.Ser(change))), ct);
                return true;
            }

            // Folder index builds: a snapshot per change, ends when no index is queued or building.
            case "userSpaceFolderIndexStatusStream":
            {
                IdleMemoryTrimmer.Touch();
                await userSpaceFolderIndexes.StreamStatusAsync(s => writeFrame(RpcResponse.Ok(MsgPack.Ser(s))), ct);
                return true;
            }

            // Self-update download: progress while downloading, then the ready update - pushed
            // the moment it lands, so the app shows its prompt at once. Open for the app's session.
            case "updateProgressStream":
            {
                await updater.StreamProgressAsync(
                    f => writeFrame(RpcResponse.Ok(MsgPack.Ser(f))), ct);
                return true;
            }

            // Library download: a snapshot per change, open for the app's session.
            case "semanticProgressStream":
            {
                await semantic.StreamProgressAsync(p => writeFrame(RpcResponse.Ok(MsgPack.Ser(p))), ct);
                return true;
            }

            case "seforimLibraryDownloadStream":
            {
                await libraryDownload.StreamProgressAsync(
                    p => writeFrame(RpcResponse.Ok(MsgPack.Ser(p))), ct);
                return true;
            }

            default:
                return false;
        }
    }

    /// <summary>Graceful restart shortly after the current reply flushes: host shutdown
    /// cancels the FTS build cleanly (resumable) and releases the index lock; the dev
    /// courier (or the SCM, when installed) starts a fresh instance that re-resolves
    /// the seforim DB path.</summary>
    private void RestartSoon() =>
        _ = Task.Run(async () =>
        {
            await Task.Delay(400);
            // If the stop request itself fails, the service keeps running against the OLD db path
            // while the frontend has already been told Restarting=true - so it must be logged, not
            // swallowed into an unobserved task fault.
            try { lifetime.StopApplication(); }
            catch (Exception ex) { logger.LogError(ex, "restart after DB path change failed"); }
        });

    /// <summary>Core's library switch (validate, carry annotations over, persist), with the
    /// carry-over outcome logged.</summary>
    private SeforimDbLibrarySwitcher.SwitchOutcome SwitchLibrary(string path)
    {
        // The user chose this one: a download asked for earlier must not take its place when it ends. Before the
        // choice is saved, so that one ending right now cannot save its own over it.
        if (File.Exists(path)) libraryDownload.Cancel();
        return SeforimDbLibrarySwitcher.SwitchTo(
            path,
            onCarriedOver: result =>
                logger.LogInformation("Merged user settings {Source} -> {Destination}: {Counts}", result.Source, result.Destination, result.ToString()),
            onCarryOverFailed: ex =>
                logger.LogWarning(ex, "Could not carry user settings over to the new library"));
    }

    private static FtsIndexFolderResult DescribeFtsIndexFolder(bool restarting)
    {
        string folder = SeforimDbFtsIndexFolder.Resolve();
        return new FtsIndexFolderResult
        {
            Folder = folder,
            DefaultFolder = SeforimDbFtsIndexFolder.DefaultPath,
            IsCustom = SeforimDbFtsIndexFolder.GetSavedFolder() is not null,
            Reachable = SeforimDbFtsIndexFolder.IsReachable(folder),
            Restarting = restarting,
            InstanceId = InstanceId,
            // The old index could not be moved and is still there: the page names it.
            LeftoverFolder = SeforimDbFtsIndexFolder.PendingMoveSource() ?? "",
            MoveError = SeforimDbFtsIndexFolder.LastMoveError ?? "",
        };
    }


    /// <summary>The full-text index and the catalog (title and TOC) index cover the extra libraries: a changed set
    /// rebuilds them (their stamps name the libraries). Off the request thread; the check itself is cheap.</summary>
    private void RebuildSearchIndexForLibraries(FullTextSearchService search) =>
        _ = Task.Run(() =>
        {
            try { search.RebuildIfDbChanged(); }
            catch (Exception ex) { logger.LogError(ex, "full-text index rebuild after a library change failed"); }
            try { catalogToc.RebuildIfDbChanged(); }
            catch (Exception ex) { logger.LogError(ex, "catalog index rebuild after a library change failed"); }
        });

    private static UpdateStatusResult ReadUpdateStatus(bool userAsked = false)
    {
        var ready = KitveiHakodeshService.KitveiHakodesh.Updater.ReadyInstaller(userAsked);
        return new UpdateStatusResult
        {
            Ready = ready is not null,
            Version = ready?.Version ?? "",
            InstalledVersion = KitveiHakodeshService.KitveiHakodesh.Updater.InstalledVersion() ?? "",
        };
    }

    private static string Term(byte[]? args) => MsgPack.De<DictTermArgs>(args).Term ?? "";

    private static List<string> Candidates(byte[]? args) => MsgPack.De<DictCandidatesArgs>(args).Candidates ?? [];
}
