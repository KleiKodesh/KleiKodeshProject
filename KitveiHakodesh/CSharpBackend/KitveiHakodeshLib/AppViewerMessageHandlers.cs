using KitveiHakodeshLib.Diagnostics;
using KitveiHakodeshLib.Dictionary;
using KitveiHakodeshLib.HebrewBooks;
using KitveiHakodesh.Core.LocalFiles;
using KitveiHakodesh.Core.Settings;
using Microsoft.Web.WebView2.Core;
using System;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Forms;
using KitveiHakodeshLib.Bridge;

namespace KitveiHakodeshLib
{
    // Bridge message dispatch and individual action handlers for AppViewer.
    // Owns: OnMessageReceived, OnMessageReceivedAsync, and all Handle* methods.
    public partial class AppViewer
    {
        private void OnDownloadStarting(object sender, CoreWebView2DownloadStartingEventArgs e)
        {
            // A file the page itself builds (blob: link, e.g. a failed Word export saved as HTML):
            // the user picks where it goes, never the default Downloads folder.
            if ((e.DownloadOperation.Uri ?? "").StartsWith("blob:", StringComparison.OrdinalIgnoreCase))
            {
                AskWhereToSave(e);
                return;
            }
            _hb.OnDownloadStarting(sender, e);
        }

        private void AskWhereToSave(CoreWebView2DownloadStartingEventArgs e)
        {
            var deferral = e.GetDeferral();
            BeginInvoke(new Action(() =>
            {
                try
                {
                    string suggested = e.ResultFilePath ?? "";
                    string ext = System.IO.Path.GetExtension(suggested).TrimStart('.');
                    using (var dlg = new SaveFileDialog())
                    {
                        dlg.Title = HostText.SaveFileTitle;
                        dlg.FileName = System.IO.Path.GetFileName(suggested);
                        dlg.Filter = ext.Length > 0 ? ext.ToUpperInvariant() + " (*." + ext + ")|*." + ext : "*.*|*.*";
                        if (dlg.ShowDialog(this) == DialogResult.OK)
                        {
                            e.ResultFilePath = dlg.FileName;
                            e.Handled = true; // no download bubble: the user just chose the place
                        }
                        else e.Cancel = true;
                    }
                }
                catch { e.Cancel = true; }
                finally { deferral.Complete(); }
            }));
        }

        private async void OnMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            try
            {
                await OnMessageReceivedAsync(e);
            }
            catch (Exception ex)
            {
                Console.WriteLine("[AppViewer] Unhandled exception in OnMessageReceived: " + ex);
            }
        }

        private async Task OnMessageReceivedAsync(CoreWebView2WebMessageReceivedEventArgs e)
        {
            string id = null;
            // Only the app's own document talks to the host (this view's top document; frames have no way here, and
            // a navigation away from the app - e.g. a download page - must not reach it either).
            if (!Uri.TryCreate(e.Source, UriKind.Absolute, out Uri source) || !IsAppShellUrl(source))
            {
                Log("message from a non-app document ignored: " + e.Source);
                return;
            }
            try
            {
                using (var doc = JsonDocument.Parse(e.WebMessageAsJson))
                {
                    var root = doc.RootElement;
                    id = root.GetProperty("id").GetString();
                    // No implicit "sql" fallback any more: a message without an action used to
                    // mean the raw-SQL passthrough, which is retired.
                    string action = root.TryGetProperty("action", out var a) ? a.GetString() : null;

                    // No data op is answered here. Seforim and dictionary queries go from the
                    // page straight to the KitveiHakodesh service through ServiceRpcRelay; this
                    // switch is for what only the host process can do (window, Word, files, chrome).
                    switch (action)
                    {
                        // The dialog only: the chosen path goes to the service from the page.
                        case "pickDbPath": HandlePickDbPathDialog(id); break;
                        // Speed rig only (host test mode): an echo, to time this channel's round trip.
                        case "khPing" when HostTestMode.IsOn: _bridge.Reply(id, new { ok = true }); break;
                        case "pickLibraryArchive": HandlePickLibraryArchiveDialog(id); break;
                        case "pickHbsearchExe": HandlePickHbsearchExeDialog(id); break;
                        case "resetSettings": HandleResetSettings(id); break;
                        // The page's "try again" after the service was unavailable: bring the
                        // service (or a console copy) up again. Never an admin prompt.
                        case "retryService": await HandleRetryService(id); break;
                        // The settings page's "open setup to install the service" row (shown while
                        // a console copy serves instead of the Windows service).
                        case "getServiceStatus":
                            _bridge.Reply(id, new
                            {
                                canInstall = KitveiHakodeshLib.Service.KitveiHakodeshServiceLauncher.CanInstallService(),
                                setupAvailable = KitveiHakodeshLib.Service.KitveiHakodeshServiceLauncher.IsSetupAvailable(),
                            });
                            break;
                        // Settings row / banner: open the installed setup's Modify / Repair screen.
                        case "openServiceSetup": HandleOpenServiceSetup(id); break;
                        // Replies before reloading on purpose, unlike DeleteFtsIndex: the caller
                        // cannot meaningfully await a navigation that destroys the page making the
                        // call, so the reply exists only to settle the promise. Both frontend
                        // callers ignore it for that reason.
                        // clearBrowsingData is opt-in — see HandleReload; only the app reset sets it.
                        case "reload":
                            _bridge.Reply(id, new { });
                            await HandleReload(
                                root.TryGetProperty("clearBrowsingData", out var cbd) &&
                                cbd.ValueKind == JsonValueKind.True);
                            break;
                        case "pickFile": _localFile.HandlePickFile(root, id, this); break;
                        case "pickFolder": _localFile.HandlePickFolder(id, this); break;
                        case "openLocalFile": await _localFile.HandleOpenLocalFile(root, id); break;
                        // The conversion cancel button: ends only the Word instance the converter started.
                        case "cancelLocalFileConversion":
                            _bridge.Reply(id, new
                            {
                                cancelled = root.TryGetProperty("filePath", out var cancelPath)
                                    && KitveiHakodeshLib.Pdf.WordToPdfConverter.Cancel(cancelPath.GetString()),
                            });
                            break;
                        // Polled by the page while a conversion runs: the step it is at (0 = none runs).
                        case "localFileConversionProgress":
                            _bridge.Reply(id, new
                            {
                                stage = root.TryGetProperty("filePath", out var progressPath)
                                    ? KitveiHakodeshLib.Pdf.WordToPdfConverter.StageOf(progressPath.GetString()) : 0,
                            });
                            break;
                        case "explorerList": case "explorerPlaces": case "explorerNearest": case "explorerIcon": case "explorerDo":
                            _fileExplorer.TryHandle(action, root, id); break;
                        case "openInDefaultApp": _localFile.HandleOpenInDefaultApp(root, id); break;
                        case "revealInFolder": _localFile.HandleRevealInFolder(root, id); break;
                        case "deleteNotebookFile": _localFile.HandleDeleteNotebookFile(root, id); break;
                        case "openUrlInSystemBrowser": HandleOpenUrlInSystemBrowser(root, id); break;
                        case "saveProblemLog": HandleSaveProblemLog(root, id); break;
                        // A website's iframe gained / lost focus: app shortcuts are taken from it meanwhile (AppViewerSiteShortcuts.cs).
                        case "siteFrameMemory": await HandleSiteFrameMemory(id); break;
                        case "siteFrameFocus":
                            SetSiteFrameFocus(root.TryGetProperty("focused", out var sff) && sff.ValueKind == JsonValueKind.True);
                            _bridge.Reply(id, new { });
                            break;
                        case "writePdfTail": _localFile.HandleWritePdfTail(root, id); break;
                        case "writePdfFile": _localFile.HandleWritePdfFile(root, id); break;
                        case "convertFileToDocx": await _localFile.HandleConvertFileToDocx(root, id); break;
                        case "pickDocxSavePath": _localFile.HandlePickDocxSavePath(root, id, this); break;
                        case "savePdfAs": _localFile.HandleSavePdfAs(root, id, this); break;
                        case "printPdfFile": _localFile.HandlePrintPdfFile(root, id, this); break;
                        case "cancelPrintPdfFile": _localFile.HandleCancelPrintPdfFile(id); break;
                        case "readTxtFileContent":await _localFile.HandleReadTxtFileContent(root, id); break;
                        case "disposeLocalFileHost": _localFile.HandleDisposeLocalFileHost(root, id); break;
                        case "htmlPageMode": _localFile.HandleHtmlPageMode(root, id); break;
                        case "appReady": PdfOpenLog.Startup("page appReady"); HandleAppReady(id); break;
                        // The restored view has fetched and painted (a no-op hide when the splash already went).
                        case "contentReady": PdfOpenLog.Startup("page contentReady"); _HideSplash(); OnContentReady(); break;
                        case "persistenceFlushed": _persistenceFlushAck?.TrySetResult(true); break;
                        case "unsavedQuitConfirmed": UnsavedQuitConfirmed(); break;
                        // The page pushes whether any open PDF has unsaved edits, whenever that changes.
                        case "unsavedPdfState":
                            _pageHasUnsavedPdf = root.TryGetProperty("dirty", out var ud) && ud.ValueKind == JsonValueKind.True;
                            break;
                        // The page's own steps of opening a file, for logs\pdf-open.log (PdfOpenLog).
                        case "diagLog":
                            PdfOpenLog.Log("page " + (root.TryGetProperty("topic", out var dt) ? dt.GetString() : "?"),
                                root.TryGetProperty("text", out var dx) ? dx.GetString() : "");
                            break;
                        case "tabMoveResult": HandleTabMoveResult(root); break;
                        case "triggerHbSaveAs": _hb.HandleTriggerHbSaveAs(root, id); break;
                        case "revealHbLocalFile": _hb.HandleRevealHbLocalFile(root, id); break;
                        case "toggleFullscreen": HandleToggleFullscreen(id); break;
                        case "getWordSynonyms": HandleGetWordSynonyms(root, id); break;
                        case "getDiagnostics": HandleGetDiagnostics(id); break;
                        case "getFonts": await HandleGetFonts(id); break;
                        case "exportToWord": await HandleExportToWord(root, id); break;
                        case "pasteIntoWord": await HandlePasteIntoWord(root, id); break;
                        case "cancelWordExport": HandleCancelWordExport(root, id); break;
                        case "copyImageToClipboard": HandleCopyImageToClipboard(root, id); break;
                        case "setTheme": HandleSetTheme(root, id); break;
                        case "setPageZoom": HandleSetPageZoom(root, id); break;
                        case "tabsChanged": HandleTabsChanged(root, id); break;
                        case "tabIcons": HandleTabIcons(root, id); break;
                        case "captionAreas": HandleCaptionAreas(id); break;
                        case "captureTabPreview": HandleCaptureTabPreview(root, id); break;
                        case "tabDrag": HandleTabDrag(root, id); break;
                        case "swapWindowLayout": HandleSwapWindowLayout(root, id); break;
                        case "swapStartupLayout": HandleSwapStartupLayout(root, id); break;
                        case "raiseAppWindow": HandleRaiseAppWindow(root, id); break;
                        case "stripLayout": HandleStripLayout(root, id); break;
                        // The home page history and the workspaces, for the taskbar jump list (desktop app only; a no-op elsewhere).
                        case "taskbarJumpList": HandleTaskbarJumpList(root, id); break;
                        case "taskbarJumpListIcons": HandleTaskbarJumpListIcons(root, id); break;
                        default: _bridge.Reply(id, new { error = "Unknown action: " + action }); break;
                    }
                }
            }
            catch (Exception ex)
            {
                // Full exception (type + message + stack + inner exceptions), not just
                // ex.Message — this is the only place a handler that throws before its
                // own try/catch gets reported, and
                // the truncated form made those failures undiagnosable from the field.
                if (id != null) _bridge.Reply(id, new { error = ex.ToString() });
            }
        }

        private static string JsonText(JsonElement e, string name) =>
            e.ValueKind == JsonValueKind.Object && e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

        // { category, items: [{ id, title, description, iconKey }], workspaces: [the same] }; items most used first.
        // Replies { missingIcons: [iconKey] }: the keys with no saved .ico yet.
        private void HandleTaskbarJumpList(JsonElement root, string id)
        {
            var items = JumpListItems(root, "items", RecentLocationLink.For);
            var workspaces = JumpListItems(root, "workspaces", WorkspaceLink.For);
            TaskbarJumpList.Set(JsonText(root, "category"), items, workspaces);
            // A list of its own: TaskbarJumpList keeps the two it was given.
            var all = new System.Collections.Generic.List<TaskbarJumpList.Item>(items);
            all.AddRange(workspaces);
            _bridge.Reply(id, new { missingIcons = TaskbarJumpList.MissingIcons(all) });
        }

        private static System.Collections.Generic.List<TaskbarJumpList.Item> JumpListItems(JsonElement root, string name, Func<string, string> linkFor)
        {
            var items = new System.Collections.Generic.List<TaskbarJumpList.Item>();
            if (root.TryGetProperty(name, out var list) && list.ValueKind == JsonValueKind.Array)
                foreach (var e in list.EnumerateArray())
                {
                    string itemId = JsonText(e, "id");
                    if (string.IsNullOrEmpty(itemId)) continue;
                    items.Add(new TaskbarJumpList.Item
                    {
                        Arguments = linkFor(itemId), Title = JsonText(e, "title"),
                        Description = JsonText(e, "description"), IconKey = JsonText(e, "iconKey"),
                    });
                }
            return items;
        }

        // { icons: [{ key, pngs: [data URI per size] }] }: saved as .ico files, then the list is shown again with them.
        private void HandleTaskbarJumpListIcons(JsonElement root, string id)
        {
            _bridge.Reply(id, new { });
            var icons = new System.Collections.Generic.List<System.Collections.Generic.KeyValuePair<string, byte[][]>>();
            if (root.TryGetProperty("icons", out var arr) && arr.ValueKind == JsonValueKind.Array)
                foreach (var e in arr.EnumerateArray())
                {
                    string key = JsonText(e, "key");
                    if (string.IsNullOrEmpty(key) || !e.TryGetProperty("pngs", out var pngs) || pngs.ValueKind != JsonValueKind.Array) continue;
                    try
                    {
                        var bytes = new System.Collections.Generic.List<byte[]>();
                        foreach (var p in pngs.EnumerateArray())
                        {
                            string data = p.GetString() ?? "";
                            int comma = data.IndexOf(',');
                            bytes.Add(Convert.FromBase64String(comma >= 0 ? data.Substring(comma + 1) : data));
                        }
                        if (bytes.Count > 0) icons.Add(new System.Collections.Generic.KeyValuePair<string, byte[][]>(key, bytes.ToArray()));
                    }
                    catch (FormatException ex) { HostErrorLog.Report("taskbarJumpListIcons: bad PNG for " + key, ex); }
                }
            TaskbarJumpList.SaveIcons(icons);
        }

        private void HandleGetWordSynonyms(JsonElement root, string id)
        {
            string word = root.TryGetProperty("word", out var w) ? w.GetString() : null;
            var groups = WordThesaurusProvider.GetSynonyms(word);
            _bridge.Reply(id, new { groups });
        }

        private void HandleToggleFullscreen(string id)
        {
            _bridge.Reply(id, new { });
            if (InvokeRequired)
                Invoke(new Action(() => ToggleFormFullscreen()));
            else
                ToggleFormFullscreen();
        }

        // The window state saved just before entering fullscreen, so we can restore
        // it exactly (Normal or Maximized) when the user exits fullscreen.
        private FormWindowState _preFullscreenWindowState = FormWindowState.Normal;

        private void ToggleFormFullscreen()
        {
            Form hostForm = _webView.FindForm();

            // Not in a window (the Word task pane): the host puts the viewer into a full-screen window.
            if (hostForm == null)
            {
                _preFullscreenWindowState = FormWindowState.Normal;   // leaving full screen there = a normal window
                RequestFullscreenWindow?.Invoke();
                return;
            }

            // A tab-strip window: the one the user is in (the page host itself stays hidden and
            // the page draws every window), same toggle as the strip's full-screen button.
            var chromeTabsForm = Form.ActiveForm as KitveiHakodeshLib.AppWindow.FluentChromeTabsForm
                ?? hostForm as KitveiHakodeshLib.AppWindow.FluentChromeTabsForm;
            if (chromeTabsForm != null)
            {
                chromeTabsForm.ToggleFullscreen();
                return;
            }

            // Any other window: toggle its fullscreen.

            if (hostForm.FormBorderStyle == FormBorderStyle.None && hostForm.WindowState == FormWindowState.Maximized)
            {
                // Exit fullscreen — restore to whatever state we were in before entering.
                hostForm.FormBorderStyle = FormBorderStyle.Sizable;
                hostForm.WindowState = _preFullscreenWindowState;

                // Bring the native tab strip back once the frame is restored.
                if (chromeTabsForm != null)
                    chromeTabsForm.StripVisible = true;
            }
            else
            {
                // Save the current state before entering fullscreen so we can restore it on exit.
                _preFullscreenWindowState = hostForm.WindowState;

                // Fullscreen means no chrome at all — hide the native tab strip so the
                // WebView2 content fills the entire screen.
                if (chromeTabsForm != null)
                    chromeTabsForm.StripVisible = false;

                // Enter fullscreen — must be Normal before removing the border,
                // otherwise setting Maximized again does nothing and chrome doesn't get removed.
                if (hostForm.WindowState == FormWindowState.Maximized)
                    hostForm.WindowState = FormWindowState.Normal;

                hostForm.FormBorderStyle = FormBorderStyle.None;
                hostForm.WindowState = FormWindowState.Maximized;
            }
        }

        private async Task HandleRetryService(string id)
        {
            KitveiHakodeshLib.Service.KitveiHakodeshServiceLauncher.AllowAnotherStartAttempt();
            try
            {
                await Task.Run(() => _serviceLauncher.EnsureRunningAsync(System.Threading.CancellationToken.None));
                _bridge.Reply(id, new { ok = true });
            }
            catch (KitveiHakodeshLib.Service.KitveiHakodeshServiceUnavailableException ex)
            {
                _bridge.Reply(id, new { ok = false, reason = ex.Reason.ToString(), detail = ex.Message });
            }
        }

        private void HandleOpenServiceSetup(string id)
        {
            string error = KitveiHakodeshLib.Service.KitveiHakodeshServiceLauncher.OpenSetupForService(out string detail);
            _bridge.Reply(id, new { ok = error == null, error, detail });
        }

        /// <summary>
        /// The native open-file dialog for a seforim database. Only the dialog: the page hands
        /// the chosen path to the service (setSeforimDbPath), which validates, persists and
        /// restarts. An installed service may have no desktop to show a dialog on, which is
        /// why this one stays with the window.
        /// </summary>
        private void HandlePickDbPathDialog(string id)
        {
            // WinForms dialog on the UI thread, not Core's NativeFilePicker: its await can resume
            // off the UI thread in VSTO, and _bridge.Reply must run on it.
            BeginInvoke(new Action(() =>
            {
                try
                {
                    using (var dlg = new OpenFileDialog())
                    {
                        dlg.Title  = HostText.PickDatabaseTitle;
                        dlg.Filter = HostText.DatabaseFiles + " (*.db;*.sqlite;*.sqlite3)|*.db;*.sqlite;*.sqlite3|" + HostText.AllFiles + " (*.*)|*.*";
                        dlg.CheckFileExists = true;
                        if (dlg.ShowDialog(this) != DialogResult.OK) { _bridge.Reply(id, new { cancelled = true }); return; }
                        _bridge.Reply(id, new { path = dlg.FileName });
                    }
                }
                catch (Exception ex)
                {
                    _bridge.Reply(id, new { error = ex.ToString() });
                }
            }));
        }

        /// <summary>
        /// Open-file dialog for a book library downloaded by hand (the .zst, one of its parts,
        /// or the parts' manifest). Replies with the path only; the page sends it to the
        /// service (importSeforimLibraryArchive), which finds the other parts beside it.
        /// </summary>
        private void HandlePickLibraryArchiveDialog(string id)
        {
            BeginInvoke(new Action(() =>
            {
                try
                {
                    using (var dlg = new OpenFileDialog())
                    {
                        dlg.Title  = HostText.PickLibraryArchiveTitle;
                        dlg.Filter = HostText.LibraryArchiveFiles + " (*.zst;*.part-*;*.manifest.json)|*.zst;*.part-*;*.manifest.json|" + HostText.AllFiles + " (*.*)|*.*";
                        dlg.CheckFileExists = true;
                        if (dlg.ShowDialog(this) != DialogResult.OK) { _bridge.Reply(id, new { cancelled = true }); return; }
                        _bridge.Reply(id, new { path = dlg.FileName });
                    }
                }
                catch (Exception ex)
                {
                    _bridge.Reply(id, new { error = ex.ToString() });
                }
            }));
        }

        /// <summary>The HebrewBooks search page's DT search: the user picks hbsearch.exe (only picks - the page saves it).</summary>
        private void HandlePickHbsearchExeDialog(string id)
        {
            BeginInvoke(new Action(() =>
            {
                try
                {
                    using (var dlg = new OpenFileDialog())
                    {
                        dlg.Title  = HostText.PickHbsearchExeTitle;
                        dlg.Filter = "hbsearch.exe|hbsearch.exe|" + HostText.Programs + " (*.exe)|*.exe|" + HostText.AllFiles + " (*.*)|*.*";
                        dlg.CheckFileExists = true;
                        if (dlg.ShowDialog(this) != DialogResult.OK) { _bridge.Reply(id, new { cancelled = true }); return; }
                        _bridge.Reply(id, new { path = dlg.FileName });
                    }
                }
                catch (Exception ex)
                {
                    _bridge.Reply(id, new { error = ex.ToString() });
                }
            }));
        }

        /// <summary>
        /// Wipes the KitveiHakodesh settings (window geometry, popup bounds, the theme mirror),
        /// except where the index and the added libraries are (see ResetAllExceptDataLocations). The data settings are reset through the service by the
        /// page before it calls this. Clearing the persisted dark mode means the app comes back
        /// light, so the title bar goes light at once to match the theme Vue applies after the
        /// reload that follows.
        /// </summary>
        private void HandleResetSettings(string id)
        {
            try { AppSettingsRegistry.ResetAllExceptDataLocations(); } catch (Exception swallowed) { HostErrorLog.Report("AppViewerMessageHandlers.HandleResetSettings", swallowed); }
            if (InvokeRequired)
                Invoke(new Action(() => ApplyTitleBarTheme(false)));
            else
                ApplyTitleBarTheme(false);
            ApplySplashTheme(false);
            _bridge.Reply(id, new { });
        }

        /// <summary>"Create log file": one text file of the recent logs, where the user chooses (ProblemLogFile).
        /// Replies { filePath } | { cancelled } | { error }.</summary>
        private void HandleSaveProblemLog(JsonElement root, string id)
        {
            string appVersion = root.TryGetProperty("appVersion", out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
            // After this message returns: a dialog opened inside WebView2's own event would block it.
            BeginInvoke(new Action(async () =>
            {
                try
                {
                    string path;
                    using (var dlg = new SaveFileDialog())
                    {
                        dlg.Title = HostText.SaveFileTitle;
                        dlg.Filter = HostText.TextFiles + " (*.txt)|*.txt";
                        dlg.DefaultExt = "txt";
                        dlg.FileName = KitveiHakodeshLib.Common.ProblemLogFile.SuggestedName;
                        if (dlg.ShowDialog(this) != DialogResult.OK) { _bridge.Reply(id, new { cancelled = true }); return; }
                        path = dlg.FileName;
                    }
                    await Task.Run(() => System.IO.File.WriteAllText(path, KitveiHakodeshLib.Common.ProblemLogFile.Build(appVersion), System.Text.Encoding.UTF8));
                    _bridge.Reply(id, new { filePath = path });
                }
                catch (Exception ex) { _bridge.ReplyError(id, ex); }
            }));
        }

        /// <summary>
        /// Opens a web address in the user's default browser. Only absolute http/https URLs are
        /// accepted - anything else (file:, javascript:, a bare path) is refused rather than
        /// handed to the shell, which would happily run it.
        /// </summary>
        private void HandleOpenUrlInSystemBrowser(JsonElement root, string id)
        {
            try
            {
                string url = root.TryGetProperty("url", out var u) ? u.GetString() : null;
                if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) ||
                    (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeMailto))
                {
                    _bridge.Reply(id, new { error = "invalid url" });
                    return;
                }
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
                {
                    FileName = uri.AbsoluteUri,
                    UseShellExecute = true,
                });
                _bridge.Reply(id, new { ok = true });
            }
            catch (Exception ex) { _bridge.ReplyError(id, ex); }
        }

        private void HandleAppReady(string id)
        {
            _bridge.Reply(id, new { });
            _appReady = true;
            _pageStarting = false;
            _localFile.RecoverUnfinishedSaves();
            _pageReady.TrySetResult(true);
            // Only the start is hidden: a later reload (a workspace switch) must open the app's windows.
            if (StartHidden)
            {
                StartHidden = false;
                _ = RegisterHostFactsAsync();
            }
            // The page has applied the launch files and workspace at boot; a reload must not open them again.
            if (_startupEventsScriptId != null)
            {
                _webView.CoreWebView2.RemoveScriptToExecuteOnDocumentCreated(_startupEventsScriptId);
                _startupEventsScriptId = null;
            }
            if (_pendingFilePaths.Count > 0)
            {
                string[] paths = _pendingFilePaths.ToArray();
                _pendingFilePaths.Clear();
                foreach (string path in paths)
                    _ = _localFile.OpenFileFromPathAsync(path);
            }
            if (_pendingSearch != null)
            {
                var (text, target) = _pendingSearch.Value;
                _pendingSearch = null;
                _bridge.PushEvent(new { @event = "hostSearch", target, text });
            }
            if (_pendingOpenBook != null)
            {
                var link = _pendingOpenBook;
                _pendingOpenBook = null;
                PushOpenBook(link);
            }
            if (_pendingDailyLearning != null)
            {
                var dailyLearning = _pendingDailyLearning;
                _pendingDailyLearning = null;
                PushOpenDailyLearning(dailyLearning);
            }
            if (_pendingPdf != null)
            {
                var pdf = _pendingPdf;
                _pendingPdf = null;
                PushOpenPdf(pdf);
            }
            if (_pendingRecentLocation != null)
            {
                var recent = _pendingRecentLocation;
                _pendingRecentLocation = null;
                PushOpenRecentLocation(recent);
            }
            if (_pendingWorkspace != null)
            {
                var workspace = _pendingWorkspace;
                _pendingWorkspace = null;
                PushSwitchWorkspace(workspace);
            }
            if (_pendingCalendarWindow)
            {
                _pendingCalendarWindow = false;
                _bridge.PushEvent(new { @event = "openCalendarAppWindow" });
            }
        }

        /// <summary>The Hebrew-capable font families on THIS machine, enumerated in this process
        /// through DirectWrite (Common/HebrewFonts, linked from Core): the picker needs no service
        /// round trip for something the window already knows. A cold enumeration walks the cmap of
        /// every typeface, so it runs off the UI thread; Reply marshals itself back.</summary>
        private async Task HandleGetFonts(string id)
        {
            var fonts = await Task.Run(() => KitveiHakodesh.Core.Common.HebrewFonts.GetHebrewFonts());
            _bridge.Reply(id, new { fonts });
        }

        private void HandleGetDiagnostics(string id)
        {
            var report = EnvironmentDiagnostics.Collect();
            _bridge.Reply(id, new { diagnostics = report });
        }

        // Both Word actions AWAIT the result and report it. They used to reply ok=true
        // immediately and drop the task on the floor, so every failure inside Word automation
        // ended at a Debug.WriteLine — a no-op in Release. A user whose paste did nothing had
        // no way to find out why, and neither did anyone reading a bug report about it.
        // WordExporter never throws: it returns null on success or a message to show.

        private async Task HandleExportToWord(JsonElement root, string id)
        {
            string html = root.TryGetProperty("html", out var h) ? h.GetString() ?? "" : "";
            string title = root.TryGetProperty("title", out var t) ? t.GetString() ?? "" : "";
            string requestId = root.TryGetProperty("requestId", out var r) && r.ValueKind == JsonValueKind.String ? r.GetString() : null;
            string error = await WordExporter.ExportAsync(html, title, requestId);
            _bridge.Reply(id, error == null ? (object)new { ok = true }
                : error == WordExporter.CancelledResult ? (object)new { cancelled = true } : new { error });
        }

        private async Task HandlePasteIntoWord(JsonElement root, string id)
        {
            string requestId = root.TryGetProperty("requestId", out var r) && r.ValueKind == JsonValueKind.String ? r.GetString() : null;
            string error = await WordExporter.PasteAtCursorAsync(requestId);
            _bridge.Reply(id, error == null ? (object)new { ok = true }
                : error == WordExporter.CancelledResult ? (object)new { cancelled = true } : new { error });
        }

        /// <summary>Stops the exportToWord / pasteIntoWord started with this requestId (see WordExporter.CancelExport).</summary>
        private void HandleCancelWordExport(JsonElement root, string id)
        {
            string requestId = root.TryGetProperty("requestId", out var r) && r.ValueKind == JsonValueKind.String ? r.GetString() : null;
            _bridge.Reply(id, new { ok = WordExporter.CancelExport(requestId) });
        }

        /// <summary>
        /// Places a PNG image (sent as a data: URL from the frontend) on the Windows
        /// clipboard. Used by the PDF viewer's "copy page as image" — the browser's
        /// navigator.clipboard.write() for images is unreliable inside WebView2, so we
        /// set it host-side where System.Windows.Forms.Clipboard just works.
        /// </summary>
        private void HandleCopyImageToClipboard(JsonElement root, string id)
        {
            string dataUrl = root.TryGetProperty("dataUrl", out var d) ? d.GetString() ?? "" : "";
            bool ok = SetClipboardImageFromDataUrl(dataUrl);
            _bridge.Reply(id, new { ok });
        }

        // Clipboard access requires an STA thread; the WebView2 message pump may run
        // this handler on a thread that isn't STA, so do the work on a dedicated one.
        private static bool SetClipboardImageFromDataUrl(string dataUrl)
        {
            byte[] bytes;
            try
            {
                if (string.IsNullOrEmpty(dataUrl)) return false;
                int comma = dataUrl.IndexOf(',');
                string b64 = comma >= 0 ? dataUrl.Substring(comma + 1) : dataUrl;
                bytes = Convert.FromBase64String(b64);
            }
            catch (Exception ex)
            {
                System.Diagnostics.Debug.WriteLine("[Clipboard] bad data URL: " + ex.Message);
                return false;
            }

            bool ok = false;
            var thread = new System.Threading.Thread(() =>
            {
                try
                {
                    using (var ms = new System.IO.MemoryStream(bytes))
                    using (var source = System.Drawing.Image.FromStream(ms))
                    // Copy into a standalone bitmap so the image survives the stream being disposed.
                    using (var bmp = new System.Drawing.Bitmap(source))
                    {
                        // SetImage flushes to the OLE clipboard (persists after the bitmap is freed).
                        Clipboard.SetImage(bmp);
                        ok = true;
                    }
                }
                catch (Exception ex)
                {
                    HostErrorLog.Report("Clipboard SetImage", ex);
                }
            });
            thread.SetApartmentState(System.Threading.ApartmentState.STA);
            thread.Start();
            thread.Join();
            return ok;
        }

    }
}
