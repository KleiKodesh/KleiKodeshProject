using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.LocalFiles;
using KitveiHakodeshLib.Bridge;
using KitveiHakodeshLib.Pdf;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace KitveiHakodeshLib.LocalFile
{
    /// <summary>
    /// The WebView2 host's side of local files: the native pickers, Word-to-PDF conversion,
    /// virtual host registration, and session restore for local file tabs.
    ///
    /// The RULES are Core's, shared with the service as linked source (see the csproj): which
    /// types open (LocalFileOpenRules), text decoding (TextEncodingDetector), served content
    /// types (LocalFileContentTypes), the folder picker (NativeFolderPicker). They
    /// run HERE, in the host's process, because the production service is LocalSystem and
    /// refuses desktop-only ops. The WebView2 virtual-host mapping is this host's alone.
    /// </summary>
    public class LocalFileHandler
    {
        private static readonly string WordCacheDir =
            Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "KitveiHakodesh", "word-cache");

        private const string WordCacheUrl = "http://kitveihakodesh-app/word-cache/";

        private readonly WebBridge _bridge;
        private readonly WebView2 _webView;
        // Answers the PDFs tabs have open (see OpenedFileServer).
        private readonly OpenedFileServer _files = new OpenedFileServer();
        // Full paths of the non-HTML files tabs have open (ref-counted): the only files
        // writePdfFile accepts.
        private readonly Dictionary<string, int> _openedFiles =
            new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        // Local HTML folders, ONE ORIGIN EACH (LocalHtmlPages, HtmlPageHostPool): the open folders (ref-counted) and
        // the slot -> folder of each. A served host answers only an open folder's slot.
        private readonly Dictionary<string, FolderMapping> _servedHosts =
            new Dictionary<string, FolderMapping>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<int, string> _servedFolderBySlot = new Dictionary<int, string>();
        // Which folder holds which page origin, saved beside the app; one per process.
        private static readonly Lazy<HtmlPageHostPool> HtmlHosts = new Lazy<HtmlPageHostPool>(() => HtmlPageHostPool.ForApp(AppViewer.HtmlPageHostCount, AppViewer.HtmlPagesProfile));
        // One origin cleared at a time (PrepareFreeHtmlHostAsync).
        private readonly SemaphoreSlim _htmlHostClearing = new SemaphoreSlim(1, 1);
        // The views whose served-host filter and handler this handler set (removed with the view).
        private readonly HashSet<CoreWebView2> _servedCores = new HashSet<CoreWebView2>();

        private struct FolderMapping { public int Slot; public int RefCount; }
        // Folders shown by a plain folder mapping of their slot's host (no service worker): slot -> folder. The rest are
        // served by the host handler through the pages' service worker (RegisterServedFolder decides per folder).
        private readonly Dictionary<int, string> _nativeFolderBySlot = new Dictionary<int, string>();

        public LocalFileHandler(WebBridge bridge, WebView2 webView)
        {
            _bridge = bridge;
            _webView = webView;
            // Before the page loads: the page's fetch() only sees interception set up by then.
            _files.Attach(_webView.CoreWebView2);
            AttachServedFolders(_webView.CoreWebView2);
        }

        // Every served folder's host (kitvei-localhtml-<slot>), with ONE filter set before the page loads. Measured: a
        // filter added when a folder opened later was not raised for the pages' service worker (its requests failed),
        // while one set at startup was. A wildcard is fine in a filter (only the secure-origin flag needs exact hosts).
        private const string ServedHostFilter = "http://" + LocalHtmlPages.ServedHostPrefix + "*";

        private void AttachServedFolders(CoreWebView2 core)
        {
            if (core == null || !_servedCores.Add(core)) return;
            core.AddWebResourceRequestedFilter(ServedHostFilter, CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += OnServedResourceRequested;
        }

        private void DetachServedFolders(CoreWebView2 core)
        {
            if (core == null || !_servedCores.Remove(core)) return;
            try { core.WebResourceRequested -= OnServedResourceRequested; } catch (Exception swallowed) { HostErrorLog.Report("LocalFileHandler.DetachServedFolders", swallowed); }
            try { core.RemoveWebResourceRequestedFilter(ServedHostFilter, CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All); } catch (Exception swallowed) { HostErrorLog.Report("LocalFileHandler.DetachServedFolders", swallowed); }
        }

        /// <summary>
        /// Opens a file directly by path - the Windows "Open With" context menu or a command-line
        /// argument. Same events as a user pick (see <see cref="OpenAsync"/>), in a new tab.
        /// </summary>
        public Task OpenFileFromPathAsync(string filePath) => OpenAsync(filePath, openInNewTab: true, replyId: null);

        /// <summary>
        /// Opens the native folder picker and replies with the selected folder path, or
        /// { cancelled: true }. Call on the UI thread (it reads the owner's handle).
        /// </summary>
        public void HandlePickFolder(string id, Control owner)
        {
            IntPtr ownerHandle = owner.Handle;
            _ = PickFolderAsync(id, ownerHandle, owner);
        }

        // Core's picker runs on its own STA thread and, in VSTO (no WinForms sync context), the
        // await can resume off the UI thread - every reply hops back via owner.BeginInvoke.
        private async Task PickFolderAsync(string id, IntPtr ownerHandle, Control owner)
        {
            object reply;
            try
            {
                string folder = await NativeFolderPicker.PickAsync(HostText.PickLocalBooksFolder, ownerHandle);
                reply = folder == null ? (object)new { cancelled = true } : new { folderPath = folder };
            }
            catch (Exception ex) { reply = new { error = ex.Message, detail = ex.ToString() }; }
            owner.BeginInvoke(new Action(() => _bridge.Reply(id, reply)));
        }

        /// <summary>Show the open-file dialog. <paramref name="root"/> may carry an optional
        /// <c>initialDir</c> (the home page's frequent-folder tiles send one). The dialog and
        /// the open that follows run on the UI thread (BeginInvoke): the open touches CoreWebView2.</summary>
        public void HandlePickFile(JsonElement root, string id, Control owner)
        {
            // Read out of `root` HERE, before any await: the JsonDocument it belongs to is
            // disposed by OnMessageReceivedAsync's `using` as soon as this returns. Touching it
            // later throws ObjectDisposedException and the picker silently never opens.
            string initialDir =
                root.ValueKind == JsonValueKind.Object
                && root.TryGetProperty("initialDir", out var initialDirProp)
                && initialDirProp.ValueKind == JsonValueKind.String
                    ? initialDirProp.GetString()
                    : null;
            // pickOnly: reply with the chosen path and open nothing (the book view's editions
            // dropdown saves the path as a user item and opens it itself, at the current section).
            bool pickOnly =
                root.ValueKind == JsonValueKind.Object
                && root.TryGetProperty("pickOnly", out var pickOnlyProp)
                && pickOnlyProp.ValueKind == JsonValueKind.True;
            // pdfOnly: offer PDF files only (the editions dropdown's "add a PDF from the computer").
            bool pdfOnly =
                root.ValueKind == JsonValueKind.Object
                && root.TryGetProperty("pdfOnly", out var pdfOnlyProp)
                && pdfOnlyProp.ValueKind == JsonValueKind.True;
            // Lib's own WinForms dialog, not Core's NativeFilePicker: that one runs on its own STA
            // thread, and in VSTO (no WinForms sync context) the await resumed off the UI thread,
            // so RegisterFolder threw "CoreWebView2 can only be accessed from the UI thread".
            owner.BeginInvoke(new Action(async () =>
            {
                string filePath;
                try
                {
                    using (var dlg = new OpenFileDialog())
                    {
                        dlg.Title  = HostText.OpenFileTitle;
                        if (pdfOnly) dlg.Filter = "PDF (*.pdf)|*.pdf";
                        else dlg.Filter = HostText.Documents + " (*.pdf;*.doc;*.docx;*.docm;*.dot;*.dotx;*.dotm;*.htm;*.html;*.odt;*.rtf;*.txt;*.xml)|*.pdf;*.doc;*.docx;*.docm;*.dot;*.dotx;*.dotm;*.htm;*.html;*.odt;*.rtf;*.txt;*.xml|" + HostText.AllFiles + " (*.*)|*.*";
                        // A folder that has since been deleted must not sink the pick: the dialog
                        // silently falls back to its default when InitialDirectory does not exist.
                        if (!string.IsNullOrEmpty(initialDir)) dlg.InitialDirectory = initialDir;
                        if (dlg.ShowDialog(owner) != DialogResult.OK) { _bridge.Reply(id, new { cancelled = true }); return; }
                        filePath = dlg.FileName;
                    }
                }
                catch (Exception ex) { _bridge.ReplyError(id, ex); return; }

                if (pickOnly) { _bridge.Reply(id, new { filePath, fileName = System.IO.Path.GetFileName(filePath) }); return; }

                // async void: an escaped exception would crash the host, so catch it here.
                try { await OpenAsync(filePath, openInNewTab: false, replyId: id); }
                catch (Exception ex) { _bridge.ReplyError(id, ex); }
            }));
        }

        /// <summary>
        /// The one open path behind a pick (<paramref name="replyId"/> set) and Open-With
        /// (<paramref name="replyId"/> null). Pushes the events the Vue localFileStore handles:
        ///
        ///   TXT / Word   ->  localFileTxtReady { fileName, filePath } (the page opens it in FastDocView)
        ///   PDF / HTML   ->  localFileReady { url, fileName, filePath, isOtzariaAddin }
        ///   Word family  ->  localFileConversionStarted { fileName, filePath }, then
        ///                    localFileConversionReady { url, fileName, filePath } (fast path:
        ///                    a FileSystemWatcher on the cache file, before Word has quit)
        ///
        /// A pick also gets a reply (with the url for PDF/HTML/Word). A failure is the reply's
        /// error for a pick, and a localFileError event for Open-With.
        /// </summary>
        private async Task OpenAsync(string filePath, bool openInNewTab, string replyId)
        {
            void Fail(string message)
            {
                if (replyId != null) _bridge.Reply(replyId, new { error = message });
                else _bridge.PushEvent(new { @event = "localFileError", message, filePath });
            }

            try
            {
                if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath))
                {
                    Fail(HostText.FileNotFound + ": " + filePath);
                    return;
                }

                if (!LocalFileOpenRules.IsSupported(filePath, out bool needsConvert))
                {
                    Fail(Path.GetExtension(filePath).Equals(".xml", StringComparison.OrdinalIgnoreCase) ? HostText.NotAWordXmlFile : HostText.FileTypeNotSupported + ": " + Path.GetExtension(filePath).ToLowerInvariant());
                    return;
                }

                // HTML: its origin is acquired (freeing one if needed) before the event is built.
                string served = !needsConvert && !LocalFileOpenRules.IsText(filePath) && LocalHtmlPages.IsHtml(filePath)
                    ? await RegisterServedFolderAsync(filePath) : null;
                object readyEvent = ReadyEvent(filePath, needsConvert, openInNewTab, out string url, served);
                if (readyEvent != null)
                {
                    _bridge.PushEvent(readyEvent);
                    if (replyId != null)
                        _bridge.Reply(replyId, url == null
                            ? (object)new { cancelled = false }
                            : new { cancelled = false, url, fileName = Path.GetFileName(filePath), filePath });
                    return;
                }

                string displayName = LocalFileOpenRules.ServedFileName(filePath, rendered: true, renderedAsHtml: false);
                _bridge.PushEvent(new { @event = "localFileConversionStarted", fileName = displayName, filePath, openInNewTab });

                bool readyPushed = false;
                string readyUrl = WordCacheUrl + Path.GetFileName(GetCachePath(filePath));
                string cached;
                using (WatchForCachedPdf(filePath, () =>
                {
                    readyPushed = true;
                    _bridge.PushEvent(new { @event = "localFileConversionReady", url = readyUrl, fileName = displayName, filePath });
                }))
                {
                    cached = await ConvertToPdfAsync(filePath);
                }

                if (cached == null) { Fail(HostText.CannotConvertFile + ". " + HostText.MakeSureWordInstalled); return; }

                string cachedUrl = WordCacheUrl + Path.GetFileName(cached);
                if (replyId != null)
                    _bridge.Reply(replyId, new { cancelled = false, url = cachedUrl, fileName = displayName, filePath });
                else if (!readyPushed)
                    _bridge.PushEvent(new { @event = "localFileConversionReady", url = cachedUrl, fileName = displayName, filePath });
            }
            catch (Exception ex)
            {
                Fail(ex.Message);
            }
        }

        /// <summary>
        /// The event that opens a supported <paramref name="filePath"/> in the page. Text and the
        /// Word family open in the page's FastDocView (windowed reading through the service): the
        /// page is told the path only - never the file's content - and no Word -> PDF conversion
        /// starts. "Open as PDF" on that page converts on request (openLocalFile). PDF and HTML
        /// are served from a virtual host, whose url comes back in <paramref name="url"/> (null for
        /// the others). The page's localFileStore routes these events by extension.
        /// Call on the UI thread (RegisterFolder touches CoreWebView2).
        /// </summary>
        private object ReadyEvent(string filePath, bool needsConvert, bool openInNewTab, out string url, string registeredUrl = null)
        {
            url = null;
            WindowsRecentDocuments.Add(filePath);
            string fileName = Path.GetFileName(filePath);
            if (LocalFileOpenRules.IsText(filePath) || needsConvert)
                return new { @event = "localFileTxtReady", fileName, filePath, openInNewTab };

            url = registeredUrl ?? RegisterFolder(filePath);
            bool isOtzariaAddin = LocalFileOpenRules.IsOtzariaAddinFolder(LocalFileOpenRules.AssetFolderOf(filePath));
            return new { @event = "localFileReady", url, fileName, filePath, openInNewTab, isOtzariaAddin };
        }

        /// <summary>
        /// The open event for a file the host was launched with, built BEFORE the page loads so
        /// the page can open its tab at boot, ahead of the rest of the session (AppViewer's
        /// startup-events script). Null when the file is missing, unsupported or fails to
        /// register: the caller then opens it the normal way, which reports the error.
        /// </summary>
        public object StartupOpenEvent(string filePath)
        {
            try
            {
                if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath)) return null;
                if (!LocalFileOpenRules.IsSupported(filePath, out bool needsConvert)) return null;
                return ReadyEvent(filePath, needsConvert, openInNewTab: true, out _);
            }
            catch (Exception) { return null; }
        }

        /// <summary>
        /// Calls <paramref name="onReady"/> once, the moment Word finishes writing the cached
        /// PDF - before the converter returns (Word's quit takes a while). Null when the PDF is
        /// already cached. Dispose stops watching.
        /// </summary>
        private static IDisposable WatchForCachedPdf(string sourcePath, Action onReady)
        {
            string destPath = GetCachePath(sourcePath);
            if (File.Exists(destPath)) return null;

            Directory.CreateDirectory(WordCacheDir);
            var watcher = new FileSystemWatcher(WordCacheDir, Path.GetFileName(destPath))
            {
                NotifyFilter = NotifyFilters.FileName | NotifyFilters.LastWrite,
            };
            bool fired = false;
            FileSystemEventHandler handler = (s, e) =>
            {
                if (fired || !IsFileReady(e.FullPath)) return;
                fired = true;
                watcher.EnableRaisingEvents = false;
                onReady();
            };
            watcher.Created += handler;
            watcher.Changed += handler;
            watcher.EnableRaisingEvents = true;
            return watcher;
        }

        public async Task HandleOpenLocalFile(JsonElement root, string id)
        {
            try
            {
                string filePath = root.GetProperty("filePath").GetString();
                PdfOpenLog.Log("host", "openLocalFile " + filePath);
                if (!File.Exists(filePath)) { PdfOpenLog.Log("host", "openLocalFile: file not found"); _bridge.Reply(id, new { error = HostText.FileNotFound }); return; }

                string ext = Path.GetExtension(filePath).ToLowerInvariant();
                if (!LocalFileOpenRules.IsSupported(filePath, out _)) { _bridge.Reply(id, new { error = ext == ".xml" ? HostText.NotAWordXmlFile : HostText.FileTypeNotSupported }); return; }
                if (ext == ".txt")
                {
                    // Read + serialize the whole file off the UI thread (see DbHandler.HandleSql).
                    // The branches below stay on the UI thread — RegisterFolder touches CoreWebView2.
                    string content = await Task.Run(() => TextEncodingDetector.ReadAllText(filePath)).ConfigureAwait(false);
                    _bridge.Reply(id, new { textContent = content });
                    return;
                }
                if (ext == ".pdf" || ext == ".htm" || ext == ".html")
                {
                    string openUrl = await RegisterFolderAsync(filePath);
                    PdfOpenLog.Log("host", "openLocalFile -> " + openUrl + " (" + new FileInfo(filePath).Length + " bytes)");
                    _bridge.Reply(id, new { url = openUrl, kind = ext == ".pdf" ? "pdf" : "html", fileName = Path.GetFileName(filePath) });
                    return;
                }

                string cached = GetCachePath(filePath);
                if (!File.Exists(cached)) cached = await ConvertToPdfAsync(filePath);
                if (cached == null) { _bridge.Reply(id, new { error = HostText.CannotConvertFile }); return; }
                _bridge.Reply(id, new { url = "http://kitveihakodesh-app/word-cache/" + Path.GetFileName(cached), kind = "pdf", fileName = Path.GetFileName(cached) });
            }
            catch (Exception ex)
            {
                PdfOpenLog.LogException("host", "openLocalFile", ex);
                _bridge.ReplyError(id, ex);
            }
        }

        /// <summary>
        /// Opens a file in the system's default program for its type - the equivalent of
        /// double-clicking it in Explorer. Any file type is allowed here (unlike the in-app
        /// viewer's allow-list): the user is deliberately handing the file to the OS.
        /// </summary>
        public void HandleOpenInDefaultApp(JsonElement root, string id)
        {
            try
            {
                string filePath = root.GetProperty("filePath").GetString();
                if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath))
                {
                    _bridge.Reply(id, new { error = HostText.FileNotFound });
                    return;
                }

                string error = LocalFileOpenRules.OpenInDefaultApp(filePath);
                _bridge.Reply(id, error == null ? (object)new { ok = true } : new { error });
            }
            catch (Exception ex) { _bridge.ReplyError(id, ex); }
        }

        /// <summary>Shows a file in Explorer with it selected ("Open file location").</summary>
        public void HandleRevealInFolder(JsonElement root, string id)
        {
            try
            {
                string filePath = root.GetProperty("filePath").GetString();
                if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath))
                {
                    _bridge.Reply(id, new { error = HostText.FileNotFound });
                    return;
                }

                string error = LocalFileOpenRules.RevealInFolder(filePath);
                _bridge.Reply(id, error == null ? (object)new { ok = true } : new { error });
            }
            catch (Exception ex) { _bridge.ReplyError(id, ex); }
        }

        /// <summary>Deletes a notebook (to the Recycle Bin, or for good): the rules in NotebookFileDeletion.</summary>
        public void HandleDeleteNotebookFile(JsonElement root, string id)
        {
            try
            {
                string error = NotebookFileDeletion.Delete(root.GetProperty("folder").GetString(), root.GetProperty("filePath").GetString(),
                    root.GetProperty("permanent").GetBoolean());
                _bridge.Reply(id, error == null ? (object)new { ok = true } : new { error });
            }
            catch (Exception ex) { _bridge.ReplyError(id, ex); }
        }

        /// <summary>Converts a Word-readable file to a .docx where the user picked, through Word. Replies { ok } | { error }; its
        /// steps and cancel are the PDF conversion's (localFileConversionProgress, cancelLocalFileConversion).</summary>
        public async Task HandleConvertFileToDocx(JsonElement root, string id)
        {
            try
            {
                string source = root.GetProperty("filePath").GetString();
                string target = root.GetProperty("targetPath").GetString();
                if (!File.Exists(source)) { _bridge.Reply(id, new { error = HostText.FileNotFound }); return; }
                await WordToPdfConverter.ConvertWordToDocxAsync(source, target);
                _bridge.Reply(id, new { ok = true });
            }
            catch (Exception ex) { _bridge.ReplyError(id, ex); }
        }

        /// <summary>Where to write a .docx (Save As, a converted file): the Save dialog, opened on the file's own name and folder. Replies { filePath } |
        /// { cancelled }; the service writes the file (fastDocViewSaveEditsAsCopy).</summary>
        public void HandlePickDocxSavePath(JsonElement root, string id, Control owner)
        {
            // Read out of `root` before BeginInvoke: its JsonDocument is disposed when this returns.
            string current = root.TryGetProperty("filePath", out var fp) && fp.ValueKind == JsonValueKind.String ? fp.GetString() : null;
            owner.BeginInvoke(new Action(() =>
            {
                try
                {
                    using (var dlg = new SaveFileDialog())
                    {
                        dlg.Title = HostText.SaveFileTitle;
                        dlg.Filter = "Word (*.docx)|*.docx";
                        dlg.DefaultExt = "docx";
                        dlg.AddExtension = true;
                        dlg.OverwritePrompt = true;
                        if (!string.IsNullOrEmpty(current))
                        {
                            dlg.FileName = Path.GetFileName(current);
                            string folder = Path.GetDirectoryName(current);
                            if (Directory.Exists(folder)) dlg.InitialDirectory = folder;
                        }
                        _bridge.Reply(id, dlg.ShowDialog(owner) == DialogResult.OK ? (object)new { filePath = dlg.FileName } : new { cancelled = true });
                    }
                }
                catch (Exception ex) { _bridge.ReplyError(id, ex); }
            }));
        }

        /// <summary>PDF viewer TOC autosave: write an incremental-save tail back into the file
        /// (rules in PdfIncrementalSaveWriter). Bytes arrive base64 over the JSON bridge.</summary>
        public void HandleWritePdfTail(JsonElement root, string id)
        {
            try
            {
                string filePath = root.GetProperty("filePath").GetString();
                // Only a PDF a tab has open may be written (as HandleWritePdfFile).
                if (!IsOpenedPdf(filePath)) { _bridge.Reply(id, new { error = "file is not open" }); return; }
                long offset = root.GetProperty("offset").GetInt64();
                byte[] tail = Convert.FromBase64String(root.GetProperty("tail").GetString() ?? "");
                byte[] anchor = Convert.FromBase64String(root.GetProperty("anchor").GetString() ?? "");
                long? length = root.TryGetProperty("length", out var len) && len.ValueKind == JsonValueKind.Number ? len.GetInt64() : (long?)null;
                string error = PdfReadOnlyMark.Write(filePath, ClearReadOnly(root),
                    () => PdfIncrementalSaveWriter.WriteTail(filePath, offset, tail, anchor, length));
                _bridge.Reply(id, error == null ? (object)new { ok = true } : new { error });
            }
            catch (Exception ex) { _bridge.ReplyError(id, ex); }
        }

        /// <summary>PDF viewer Save / page organizer save: write the whole PDF over a file a tab has
        /// open (its folder is mapped for viewing). Atomic write rules: Core PdfFileWriter.</summary>
        public void HandleWritePdfFile(JsonElement root, string id)
        {
            try
            {
                string filePath = root.GetProperty("filePath").GetString();
                if (!IsOpenedPdf(filePath)) { _bridge.Reply(id, new { error = "file is not open" }); return; }
                byte[] bytes = Convert.FromBase64String(root.GetProperty("bytes").GetString() ?? "");
                string error = PdfReadOnlyMark.Write(filePath, ClearReadOnly(root),
                    () => PdfFileWriter.Write(filePath, bytes, mustExist: true));
                _bridge.Reply(id, error == null ? (object)new { ok = true } : new { error });
            }
            catch (Exception ex) { _bridge.ReplyError(id, ex); }
        }

        /// <summary>The reader agreed to take the file's read-only mark off (PdfReadOnlyMark).</summary>
        private static bool ClearReadOnly(JsonElement root) =>
            root.TryGetProperty("clearReadOnly", out var clear) && clear.ValueKind == JsonValueKind.True;

        /// <summary>PDF viewer Save As: the user picks the place in the save dialog, then the PDF is
        /// written there: the open file copied on disk plus its update section, or whole bytes (Core PdfFileWriter). Replies { filePath, fileName } | { cancelled } | { error }.</summary>
        public void HandleSavePdfAs(JsonElement root, string id, Control owner)
        {
            // Read out of `root` before BeginInvoke: its JsonDocument is disposed when this returns.
            string suggested = root.TryGetProperty("suggestedName", out var sn) && sn.ValueKind == JsonValueKind.String ? sn.GetString() : null;
            string initialDir = root.TryGetProperty("initialDir", out var idr) && idr.ValueKind == JsonValueKind.String ? idr.GetString() : null;
            // Either the whole PDF ("bytes"), or "sourcePath" = the open file, copied on disk by the
            // host, plus PDF.js's update section ("tail" at "offset", checked by "anchor"/"length";
            // no tail = an unchanged copy). The second way never sends the file's bytes over the bridge.
            byte[] bytes = null, tail = null, anchor = null;
            string sourcePath = null;
            long offset = 0;
            long? length = null;
            try
            {
                if (root.TryGetProperty("sourcePath", out var sp) && sp.ValueKind == JsonValueKind.String)
                {
                    sourcePath = sp.GetString();
                    if (!IsOpenedPdf(sourcePath)) { _bridge.Reply(id, new { error = "file is not open" }); return; }
                    if (root.TryGetProperty("tail", out var tl) && tl.ValueKind == JsonValueKind.String)
                    {
                        tail = Convert.FromBase64String(tl.GetString() ?? "");
                        anchor = Convert.FromBase64String(root.GetProperty("anchor").GetString() ?? "");
                        offset = root.GetProperty("offset").GetInt64();
                        if (root.TryGetProperty("length", out var len) && len.ValueKind == JsonValueKind.Number) length = len.GetInt64();
                    }
                }
                else bytes = Convert.FromBase64String(root.GetProperty("bytes").GetString() ?? "");
            }
            catch (Exception ex) { _bridge.ReplyError(id, ex); return; }
            owner.BeginInvoke(new Action(() =>
            {
                try
                {
                    string filePath;
                    using (var dlg = new SaveFileDialog())
                    {
                        dlg.Title = HostText.SaveFileTitle;
                        dlg.Filter = "PDF (*.pdf)|*.pdf";
                        dlg.DefaultExt = "pdf";
                        dlg.AddExtension = true;
                        dlg.OverwritePrompt = true;
                        if (!string.IsNullOrEmpty(suggested)) dlg.FileName = PdfReadOnlyMark.SuggestName(initialDir, suggested);
                        if (!string.IsNullOrEmpty(initialDir) && Directory.Exists(initialDir)) dlg.InitialDirectory = initialDir;
                        if (dlg.ShowDialog(owner) != DialogResult.OK) { _bridge.Reply(id, new { cancelled = true }); return; }
                        filePath = dlg.FileName;
                    }
                    string error = sourcePath != null
                        ? PdfFileWriter.CopyWithTail(sourcePath, filePath, offset, tail, anchor, length)
                        : PdfFileWriter.Write(filePath, bytes, mustExist: false);
                    // The saved copy becomes the tab's file: later in-place saves to it must pass IsOpenedPdf.
                    string savedFull = error == null ? FullPathOrNull(filePath) : null;
                    if (savedFull != null && !_openedFiles.ContainsKey(savedFull)) _openedFiles[savedFull] = 1;
                    _bridge.Reply(id, error == null
                        ? (object)new { filePath, fileName = Path.GetFileName(filePath) }
                        : new { error });
                }
                catch (Exception ex) { _bridge.ReplyError(id, ex); }
            }));
        }

        /// <summary>PDF viewer Print: print a PDF a tab has open, from disk (PdfFilePrinter) - the
        /// page never sends its bytes. Replies { ok } | { cancelled } | { error }.</summary>
        public void HandlePrintPdfFile(JsonElement root, string id, Control owner)
        {
            // One print preparation at a time; the page can end it (cancelPrintPdfFile).
            if (_printCts != null) { _bridge.Reply(id, new { error = "a print is already being prepared" }); return; }
            string filePath = root.TryGetProperty("filePath", out var fp) && fp.ValueKind == JsonValueKind.String ? fp.GetString() : null;
            int pageCount = root.TryGetProperty("pageCount", out var pc) && pc.ValueKind == JsonValueKind.Number && pc.TryGetInt32(out int n) && n > 0 ? n : 1;
            // No file on disk (a downloaded document): its http(s) address, printed the same way.
            string url = root.TryGetProperty("url", out var u) && u.ValueKind == JsonValueKind.String ? u.GetString() : null;
            Uri address;
            if (!string.IsNullOrEmpty(filePath))
            {
                if (!IsOpenedPdf(filePath)) { _bridge.Reply(id, new { error = "file is not open" }); return; }
                address = new Uri(Path.GetFullPath(filePath));
            }
            else if (Uri.TryCreate(url, UriKind.Absolute, out address) && (address.Scheme == Uri.UriSchemeHttps || address.Scheme == Uri.UriSchemeHttp)) { }
            else { _bridge.Reply(id, new { error = "nothing to print" }); return; }
            // The password the page opened the document with (memory only: never logged or stored).
            string password = root.TryGetProperty("password", out var pw) && pw.ValueKind == JsonValueKind.String ? pw.GetString() : null;
            if (string.IsNullOrEmpty(password)) password = null;
            var cts = _printCts = new CancellationTokenSource();
            // This runs as an async void callback: a failing Reply must never end the host process.
            void SafeReply(object result) { try { _bridge.Reply(id, result); } catch (Exception ex) { HostErrorLog.Report("PdfPrint reply", ex); } }
            // The delegate may never run (host window closing before the message is pumped): then the
            // slot is freed and the page told, by the window's own teardown.
            bool started = false;
            EventHandler onWindowGone = null;
            onWindowGone = (_, __) =>
            {
                if (started) return;
                started = true;
                owner.HandleDestroyed -= onWindowGone;
                if (ReferenceEquals(_printCts, cts)) _printCts = null;
                cts.Dispose();
                SafeReply(new { cancelled = true });
            };
            try
            {
                owner.HandleDestroyed += onWindowGone;
                owner.BeginInvoke(new Action(async () =>
                {
                    if (started) return;
                    started = true;
                    owner.HandleDestroyed -= onWindowGone;
                    try
                    {
                        var outcome = await PdfFilePrinter.PrintAsync(owner, _webView.CoreWebView2.Environment, address, pageCount, cts.Token, password);
                        SafeReply(outcome == PdfFilePrinter.Outcome.Cancelled ? (object)new { cancelled = true } : new { ok = true });
                    }
                    catch (OperationCanceledException) { SafeReply(new { cancelled = true }); }
                    catch (PdfLoadException ex) { SafeReply(new { error = ex.Message, detail = ex.ToString(), code = ex.Code == PdfLoadException.PasswordRequired ? "password" : ex.Code == PdfLoadException.WrongPassword ? "wrongpassword" : ex.Code }); }
                    catch (Exception ex) { SafeReply(new { error = ex.Message, detail = ex.ToString() }); }
                    finally { if (ReferenceEquals(_printCts, cts)) _printCts = null; cts.Dispose(); }
                }));
            }
            catch (Exception ex)
            {
                // The window is gone: nothing will run, so free the slot and tell the page.
                started = true;
                owner.HandleDestroyed -= onWindowGone;
                if (ReferenceEquals(_printCts, cts)) _printCts = null;
                cts.Dispose();
                SafeReply(new { error = ex.Message, detail = ex.ToString() });
            }
        }

        private CancellationTokenSource _printCts;

        /// <summary>Ends a print preparation that is still waiting for its document (the print then replies cancelled).</summary>
        public void HandleCancelPrintPdfFile(string id)
        {
            try { _printCts?.Cancel(); } catch (ObjectDisposedException) { }
            _bridge.Reply(id, new { });
        }

        /// <summary>True when the path is an existing .pdf file that a tab has open (exact file,
        /// full path, case-insensitive).</summary>
        internal bool IsOpenedPdf(string filePath)
        {
            string full = FullPathOrNull(filePath);
            if (full == null || !File.Exists(full)) return false;
            if (!string.Equals(Path.GetExtension(full), ".pdf", StringComparison.OrdinalIgnoreCase)) return false;
            return _openedFiles.ContainsKey(full);
        }

        private static string FullPathOrNull(string filePath)
        {
            if (string.IsNullOrWhiteSpace(filePath)) return null;
            try { return Path.GetFullPath(filePath); } catch { return null; }
        }

        public async Task HandleReadTxtFileContent(JsonElement root, string id)
        {
            try
            {
                string filePath = root.GetProperty("filePath").GetString();
                if (!File.Exists(filePath)) { _bridge.Reply(id, new { error = HostText.FileNotFound }); return; }
                // Read + decode off the UI thread. Many Hebrew .txt files are legacy
                // Windows-1255, which TextEncodingDetector detects.
                string content = await Task.Run(() => TextEncodingDetector.ReadAllText(filePath)).ConfigureAwait(false);
                _bridge.Reply(id, new { textContent = content });
            }
            catch (Exception ex)
            {
                _bridge.ReplyError(id, ex);
            }
        }

        public void HandleDisposeLocalFileHost(JsonElement root, string id)
        {
            string filePath = root.GetProperty("filePath").GetString();
            string folder = File.Exists(filePath) ? Path.GetDirectoryName(filePath) : filePath;
            string ext = Path.GetExtension(filePath);

            // Route the release to the same table RegisterFolder used, so a folder holding both
            // a served (.html) and a natively mapped (.pdf) host releases only the right one.
            if (ext.Equals(".html", StringComparison.OrdinalIgnoreCase) ||
                ext.Equals(".htm", StringComparison.OrdinalIgnoreCase))
            {
                string key = HtmlPageHostPool.FolderKey(folder);
                if (_servedHosts.TryGetValue(key, out var s))
                {
                    s.RefCount--;
                    if (s.RefCount <= 0)
                    {
                        _servedHosts.Remove(key);
                        _servedFolderBySlot.Remove(s.Slot);
                        ReleaseHtmlSlot(s.Slot);
                    }
                    else _servedHosts[key] = s;
                }
            }
            else
            {
                string full = FullPathOrNull(filePath);
                if (full != null && _openedFiles.TryGetValue(full, out int n))
                {
                    if (n <= 1) _openedFiles.Remove(full); else _openedFiles[full] = n - 1;
                }
                _files.Release(filePath);
            }
            _bridge.Reply(id, new { ok = true });
        }

        // The views of the extra app windows the page draws (AppViewer.AppWindowRequested): a
        // file opened in a tab there loads through that window's view, so every folder this
        // handler maps is mapped there too.
        private readonly List<CoreWebView2> _extraCores = new List<CoreWebView2>();

        private IEnumerable<CoreWebView2> AllCores()
        {
            if (_webView.CoreWebView2 != null) yield return _webView.CoreWebView2;
            foreach (var core in _extraCores) yield return core;
        }

        /// <summary>An extra app window's view: gets every folder mapped now and from here on.</summary>
        public void AddCore(CoreWebView2 core)
        {
            if (core == null || _extraCores.Contains(core)) return;
            _extraCores.Add(core);
            _files.Attach(core);
            AttachServedFolders(core);
            foreach (var native in _nativeFolderBySlot) MapNativeSlot(core, native.Key, native.Value);
        }

        /// <summary>The extra app window closed.</summary>
        public void RemoveCore(CoreWebView2 core)
        {
            if (!_extraCores.Remove(core)) return;
            _files.Detach(core);
            DetachServedFolders(core);
        }

        /// <summary>
        /// Releases all remaining virtual host mappings. Call on app shutdown so WebView2
        /// does not hold folder handles after the process exits.
        /// </summary>
        public void DisposeAllHosts()
        {
            _files.Clear();
            // Shutdown: the handler keeps this instance rooted on the long-lived CoreWebView2.
            foreach (var core in new List<CoreWebView2>(_servedCores)) DetachServedFolders(core);
            _openedFiles.Clear();
            foreach (var m in _servedHosts.Values) ReleaseHtmlSlot(m.Slot);
            _servedHosts.Clear();
            _servedFolderBySlot.Clear();
        }

        private readonly HashSet<string> _journalDoubtTold = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        /// <summary>Tells the page when an unfinished save was undone, or could not be checked safely.</summary>
        private void ReportJournalRecovery(string fullFile, PdfSaveRecoveryOutcome outcome)
        {
            if (outcome != PdfSaveRecoveryOutcome.RolledBack && outcome != PdfSaveRecoveryOutcome.Doubt) return;
            // A journal left in doubt stays until the file's next save; telling about it on every open would nag.
            if (outcome == PdfSaveRecoveryOutcome.Doubt && !_journalDoubtTold.Add(fullFile)) return;
            _bridge.PushEvent(new { @event = "pdfSaveJournalRecovered", filePath = fullFile, undone = outcome == PdfSaveRecoveryOutcome.RolledBack });
        }

        /// <summary>App start: settles every journal of a save that was cut short (page is ready to show the notice).</summary>
        public void RecoverUnfinishedSaves()
        {
            try
            {
                foreach (var r in PdfSaveJournal.RecoverAll()) ReportJournalRecovery(r.Key, r.Value);
            }
            catch { /* a journal problem never stops the app */ }
        }

        private string RegisterFolder(string filePath)
        {
            string ext = Path.GetExtension(filePath);
            if (ext.Equals(".html", StringComparison.OrdinalIgnoreCase) ||
                ext.Equals(".htm", StringComparison.OrdinalIgnoreCase))
                return RegisterServedFolder(filePath);

            // PDFs are answered by OpenedFileServer (an intercepted host, opaque token per opened
            // file), not by a folder mapping: the page can fetch() only hosts that existed when
            // its document loaded, and a mapping per folder is made at open time - later.
            string fullFile = FullPathOrNull(filePath);
            // A save cut short by a power loss or a kill is settled before the file is served (PdfSaveJournal).
            if (fullFile != null) ReportJournalRecovery(fullFile, PdfSaveJournal.Recover(fullFile));
            if (fullFile != null)
                _openedFiles[fullFile] = _openedFiles.TryGetValue(fullFile, out int c) ? c + 1 : 1;
            return _files.Register(filePath);
        }

        /// <summary>
        /// Registers an HTML file's folder and returns the page's address on the folder's own origin,
        /// http://kitvei-pages-&lt;slot&gt;/&lt;name&gt; (HtmlPageHostPool: the folder keeps its slot across runs). The page
        /// frame (HtmlViewPage.vue) shows it through the pages' service worker, which reads the folder from
        /// <see cref="OnServedResourceRequested"/> - served by us, not by a folder mapping, for the detected charset,
        /// the containment checks and the Content-Security-Policy.
        /// Throws when no origin is free: call <see cref="EnsureHtmlHostAsync"/> first where awaiting is possible.
        /// </summary>
        private string RegisterServedFolder(string filePath)
        {
            string key = HtmlPageHostPool.FolderKey(Path.GetDirectoryName(filePath));

            if (!_servedHosts.TryGetValue(key, out var m))
            {
                int slot = HtmlHosts.Value.Acquire(key);
                if (slot < 0) throw new HtmlPageOriginsFullException();
                m = new FolderMapping { Slot = slot, RefCount = 0 };
                _servedFolderBySlot[slot] = key;
                if (CanMapNatively(Path.GetDirectoryName(filePath)))
                {
                    string folder = Path.GetDirectoryName(Path.GetFullPath(filePath));
                    _nativeFolderBySlot[slot] = folder;
                    foreach (var core in AllCores()) MapNativeSlot(core, slot, folder);
                    PdfOpenLog.Log("html", "folder " + key + " served by a plain folder mapping");
                }
                PdfOpenLog.Log("html", "folder " + key + " -> " + LocalHtmlPages.PagesOrigin(slot));
                // Keep one cleared origin ready for the next new folder.
                if (HtmlHosts.Value.FreeCount() == 0) _ = PrepareFreeHtmlHostAsync();
            }
            m.RefCount++;
            _servedHosts[key] = m;

            // Escaped: a name with '#', '?' or '%' would otherwise cut the address (the handler decodes it back).
            return LocalHtmlPages.PagesOrigin(m.Slot) + "/" + Uri.EscapeDataString(Path.GetFileName(filePath));
        }

        /// <summary>The page's address of a hosted origin is served by a plain folder mapping (no service worker, no anchor).</summary>
        public bool IsNativeOrigin(string origin)
        {
            if (!Uri.TryCreate(origin, UriKind.Absolute, out Uri uri)) return false;
            int slot = LocalHtmlPages.SlotOf(uri.Host, LocalHtmlPages.PagesHostPrefix, AppViewer.HtmlPageHostCount);
            return slot >= 0 && _nativeFolderBySlot.ContainsKey(slot);
        }

        public void HandleHtmlPageMode(JsonElement root, string id)
        {
            _bridge.Reply(id, new { native = IsNativeOrigin(root.GetProperty("origin").GetString()) });
        }

        // Plain mapping: only a folder whose HTML files (its top level, the first 300) the browser can all decode by itself
        // (see LocalHtmlPages.CanServeNatively). Every file is checked now because a later tab on the folder shares the
        // origin and cannot switch route.
        private static bool CanMapNatively(string folder)
        {
            try
            {
                int checkedFiles = 0;
                foreach (string path in Directory.EnumerateFiles(folder))
                {
                    if (!LocalHtmlPages.IsHtml(path)) continue;
                    if (++checkedFiles > 300) break;
                    using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                    {
                        const int HeadSize = 64 * 1024;
                        byte[] head = new byte[(int)Math.Min(file.Length, HeadSize)];
                        int read = 0, n;
                        while (read < head.Length && (n = file.Read(head, read, head.Length - read)) > 0) read += n;
                        if (read < head.Length) Array.Resize(ref head, read);
                        if (!LocalHtmlPages.CanServeNatively(head, file.Length > HeadSize)) return false;
                    }
                }
                return true;
            }
            catch (Exception ex)
            {
                PdfOpenLog.LogException("html", "native check " + folder, ex);
                return false;
            }
        }

        private static void MapNativeSlot(CoreWebView2 core, int slot, string folder)
        {
            try { core.SetVirtualHostNameToFolderMapping(LocalHtmlPages.PagesHost(slot), folder, CoreWebView2HostResourceAccessKind.DenyCors); }
            catch (Exception ex) { PdfOpenLog.LogException("html", "map slot " + slot, ex); }
        }

        /// <summary>A folder's origin is given back: its mapping goes back to the app's khs-pages folder (the clearing check page), then the lease ends.</summary>
        private void ReleaseHtmlSlot(int slot)
        {
            if (_nativeFolderBySlot.Remove(slot))
                foreach (var core in AllCores()) MapNativeSlot(core, slot, AppViewer.PagesAppFolder);
            EndHtmlLease(slot);
        }

        private static void EndHtmlLease(int slot)
        {
            try { HtmlHosts.Value.EndLease(slot); }
            catch (Exception ex) { PdfOpenLog.LogException("html", "end lease of slot " + slot, ex); }
        }

        /// <summary>
        /// The page reloads: every HTML folder registration it held is gone with it (it registers again what it
        /// restores). Their leases end; the folders keep their origins.
        /// </summary>
        public void ForgetServedFolders()
        {
            if (_servedHosts.Count == 0) return;
            PdfOpenLog.Log("html", "page reload: " + _servedHosts.Count + " HTML folder registrations dropped");
            foreach (var m in _servedHosts.Values) ReleaseHtmlSlot(m.Slot);
            _servedHosts.Clear();
            _servedFolderBySlot.Clear();
        }

        /// <summary>No page origin is free and none could be freed (every one is open).</summary>
        private sealed class HtmlPageOriginsFullException : InvalidOperationException
        {
            public HtmlPageOriginsFullException() : base(HostText.NoFreeHtmlPageOrigin) { }
        }

        /// <summary>
        /// <see cref="RegisterServedFolder"/>, freeing an origin first when none is free: the least recently used folder
        /// that is not open gives its origin up (its data cleared and checked). The acquire itself is synchronous on the
        /// UI thread, so two folders opened at once never take one slot; the one that finds none free waits for a clear
        /// and tries again (each clear frees one slot, so a few rounds cover openers racing for the same freed slot).
        /// </summary>
        private async Task<string> RegisterServedFolderAsync(string filePath)
        {
            for (int round = 0; ; round++)
            {
                try { return RegisterServedFolder(filePath); }
                catch (HtmlPageOriginsFullException) when (round < 4)
                {
                    if (!await PrepareFreeHtmlHostAsync()) throw;
                }
            }
        }

        /// <summary>Registers any opened file: HTML through <see cref="RegisterServedFolderAsync"/>, the rest at once.</summary>
        private Task<string> RegisterFolderAsync(string filePath) =>
            LocalHtmlPages.IsHtml(filePath) ? RegisterServedFolderAsync(filePath) : Task.FromResult(RegisterFolder(filePath));

        /// <summary>
        /// Frees one origin: a dirty one, else the least recently used folder's that no tab has open. Its browser data
        /// (localStorage, IndexedDB, cookies, caches, service worker) is cleared and then checked; only a checked
        /// origin is given out again. False when nothing could be freed.
        /// </summary>
        private async Task<bool> PrepareFreeHtmlHostAsync()
        {
            await _htmlHostClearing.WaitAsync();
            try
            {
                if (HtmlHosts.Value.FreeCount() > 0) return true;
                int slot = HtmlHosts.Value.PickToClear(s => _servedFolderBySlot.ContainsKey(s));
                if (slot < 0) { PdfOpenLog.Log("html", "no page origin can be freed: every one is open"); return false; }
                string origin = LocalHtmlPages.PagesOrigin(slot);
                string why = await ClearOriginAsync(origin);
                if (why != null) { PdfOpenLog.Log("html", "clear " + origin + " FAILED: " + why); return false; }
                HtmlHosts.Value.MarkFree(slot);
                PdfOpenLog.Log("html", "cleared " + origin + " (checked): free again");
                return true;
            }
            catch (Exception ex)
            {
                PdfOpenLog.LogException("html", "free a page origin", ex);
                return false;
            }
            finally { _htmlHostClearing.Release(); }
        }

        /// <summary>
        /// Clears every kind of data <paramref name="origin"/> holds in the browser profile (DevTools protocol
        /// Storage.clearDataForOrigin, "all": cookies, local storage, IndexedDB, cache storage, service workers ...),
        /// then checks it: no quota usage, no localStorage items, no cookies, no service worker. Null when clean,
        /// else what is left.
        /// </summary>
        private const int CheckAfterLoadMs = 10000, CheckTotalMs = 20000;

        private async Task<string> ClearOriginAsync(string origin)
        {
            CoreWebView2 core = _webView.CoreWebView2;
            if (core == null) return "no view";
            string o = JsonSerializer.Serialize(origin);
            await core.CallDevToolsProtocolMethodAsync("Storage.clearDataForOrigin", "{\"origin\":" + o + ",\"storageTypes\":\"all\"}");
            // A page frame is a third-party frame of the app (every window's top document is the app's), so the browser
            // keeps its data under a PARTITIONED storage key - origin + "/^0" + the app's site. clearDataForOrigin leaves
            // that partition untouched (measured: localStorage 3, IndexedDB 1, service worker 1 still there).
            await core.CallDevToolsProtocolMethodAsync("Storage.clearDataForStorageKey", "{\"storageKey\":" +
                JsonSerializer.Serialize(origin + "/^0http://kitveihakodesh-app") + ",\"storageTypes\":\"all\"}");

            using (var usage = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Storage.getUsageAndQuota", "{\"origin\":" + o + "}")))
                if (usage.RootElement.GetProperty("usage").GetDouble() > 0) return "usage " + usage.RootElement.GetProperty("usage").GetDouble();
            using (var cookies = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Network.getCookies", "{\"urls\":[" + JsonSerializer.Serialize(origin + "/") + "]}")))
                if (cookies.RootElement.GetProperty("cookies").GetArrayLength() > 0) return "cookies left";

            // Read from inside the origin (DevTools reads localStorage only through a frame in its own target, and a
            // page origin's frame is another target: "Frame not found for the given storage id", measured): the
            // origin's khs-check.html, hidden in the main view, counts what is left and posts it; removed after.
            // Bounded: no answer means "not proven clean" - the slot stays dirty and is tried again on the next need.
            // The frame's load event is the real signal that the check page runs; from then on its work is a few
            // storage calls, so it gets CheckAfterLoadMs to answer. A page that never even loads ends at CheckTotalMs.
            // The C# side waits a little longer than both, in case the page host itself is gone.
            string check = "new Promise(function (done) { var f = document.createElement('iframe'); f.id = 'khs-clear-check';" +
                " f.setAttribute('sandbox', 'allow-scripts allow-same-origin'); f.style.display = 'none'; var timer = 0, total = 0;" +
                " function finish(v) { removeEventListener('message', on); clearTimeout(timer); clearTimeout(total); f.remove(); done(v) }" +
                " function on(e) { if (e.source !== f.contentWindow || !e.data || e.data.type !== 'khs-pages-check') return; finish(JSON.stringify(e.data)) }" +
                " total = setTimeout(function () { finish('timeout: the check page did not load') }, " + CheckTotalMs + ");" +
                " f.onload = function () { timer = setTimeout(function () { finish('timeout: the check page loaded but did not answer') }, " + CheckAfterLoadMs + ") };" +
                " addEventListener('message', on); f.src = " + JsonSerializer.Serialize(origin + "/khs-check.html") + "; document.body.appendChild(f) })";
            Task<string> evaluation = core.CallDevToolsProtocolMethodAsync("Runtime.evaluate",
                "{\"expression\":" + JsonSerializer.Serialize(check) + ",\"awaitPromise\":true,\"returnByValue\":true}");
            if (await Task.WhenAny(evaluation, Task.Delay(CheckTotalMs + 5000)) != evaluation)
            {
                _ = core.CallDevToolsProtocolMethodAsync("Runtime.evaluate", "{\"expression\":\"var f = document.getElementById('khs-clear-check'); if (f) f.remove()\"}");
                return "the check did not answer (page host busy or gone)";
            }
            string reply = await evaluation;
            using (var doc = JsonDocument.Parse(reply))
            {
                string json = doc.RootElement.GetProperty("result").GetProperty("value").GetString();
                PdfOpenLog.Log("html", "check " + origin + ": " + json);
                if (json == null || !json.StartsWith("{", StringComparison.Ordinal)) return json ?? "no answer";
                using (var left = JsonDocument.Parse(json))
                    foreach (string kind in new[] { "localStorage", "cookies", "indexedDB", "caches", "serviceWorkers" })
                        if (left.RootElement.GetProperty(kind).GetInt32() != 0) return kind + " left (" + left.RootElement.GetProperty(kind).GetInt32() + ")";
            }
            return null;
        }

        /// <summary>
        /// Answers every request to a served host, http://kitvei-localhtml-&lt;slot&gt;/&lt;path&gt;, from the folder that holds
        /// the slot - only for that slot's own origin (the pages' service worker of http://kitvei-pages-&lt;slot&gt;), only
        /// while a tab has the folder open, and only a file really inside it (symbolic links and junctions resolved).
        /// Streams the file; one Range (206 / 416) is honoured. Every response carries the pages' CSP.
        /// </summary>
        private void OnServedResourceRequested(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            string asked = null;
            var core = sender as CoreWebView2 ?? _webView.CoreWebView2;
            try
            {
                asked = e.Request.Uri;
                if (!Uri.TryCreate(asked, UriKind.Absolute, out Uri uri) || !uri.Host.StartsWith(LocalHtmlPages.ServedHostPrefix, StringComparison.OrdinalIgnoreCase)) return;
                int slot = LocalHtmlPages.SlotOf(uri.Host, LocalHtmlPages.ServedHostPrefix, AppViewer.HtmlPageHostCount);
                // An unknown or closed slot: a plain 404 (left unanswered, the made-up host would go to DNS).
                if (slot < 0 || !_servedFolderBySlot.TryGetValue(slot, out string folder))
                {
                    // A slot the other process (Word pane / desktop app, one shared profile) has open: its page's
                    // service worker may reach this process first. Left unanswered, WebView2 hands it on to that one.
                    if (slot >= 0 && e.RequestedSourceKind == CoreWebView2WebResourceRequestSourceKinds.ServiceWorker) return;
                    e.Response = Plain(core, 404, "Not Found", "", "not open");
                    return;
                }
                string pageOrigin = LocalHtmlPages.PagesOrigin(slot);
                string cors = "Access-Control-Allow-Origin: " + pageOrigin + "\r\nVary: Origin\r\n";
                // Only the slot's own origin (its service worker's fetch always carries Origin): another folder's
                // page, the app, a website or a navigation without an Origin is refused.
                string origin = HeaderOrEmpty(e.Request, "Origin");
                if (!origin.Equals(pageOrigin, StringComparison.OrdinalIgnoreCase))
                {
                    PdfOpenLog.Log("html", "403 origin '" + origin + "' " + asked);
                    e.Response = Plain(core, 403, "Forbidden", "", "forbidden");
                    return;
                }
                string method = e.Request.Method.ToUpperInvariant();
                if (method == "OPTIONS")
                {
                    e.Response = Plain(core, 204, "No Content", cors +
                        "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\nAccess-Control-Max-Age: 86400\r\n", null);
                    return;
                }
                if (method != "GET" && method != "HEAD")
                {
                    e.Response = Plain(core, 405, "Method Not Allowed", cors + "Allow: GET, HEAD, OPTIONS\r\n", "");
                    return;
                }

                // Containment (LocalHtmlPages.OpenContained): "../", encoded forms, drives, streams and links that
                // lead outside the folder are all a 404.
                FileStream file = LocalHtmlPages.OpenContained(folder, uri.LocalPath, out string full);
                if (file == null)
                {
                    PdfOpenLog.Log("html", "404 " + asked);
                    e.Response = Plain(core, 404, "Not Found", cors, "not found");
                    return;
                }

                // The handle is ours until a response stream takes it: disposed on every other way out.
                bool handedOver = false;
                try
                {
                    long length = file.Length;
                    string contentType = ContentTypeOf(file, full, length);

                    long start = 0, end = length - 1;
                    bool partial = false;
                    string range = HeaderOrEmpty(e.Request, "Range");
                    // One valid range: 206 (or 416 past the end). A range header that cannot be read: ignored, the whole
                    // file (RFC 9110 14.2: a server MAY ignore Range).
                    if (range.Length > 0 && OpenedFileServer.TryParseRange(range, length, out long from, out long to, out bool satisfiable))
                    {
                        if (!satisfiable)
                        {
                            e.Response = Plain(core, 416, "Range Not Satisfiable", cors + "Accept-Ranges: bytes\r\nContent-Range: bytes */" + length + "\r\n", "");
                            return;
                        }
                        start = from; end = to; partial = true;
                    }
                    long count = length == 0 ? 0 : end - start + 1;
                    string headers = cors + PageHeaders + ExposedHeaders +
                        "Content-Type: " + contentType + "\r\nAccept-Ranges: bytes\r\nContent-Length: " + count + "\r\n" +
                        (partial ? "Content-Range: bytes " + start + "-" + end + "/" + length + "\r\n" : "");
                    Stream body = null;
                    if (method != "HEAD" && count > 0) { body = new FileRangeStream(file, start, count); handedOver = true; }
                    e.Response = core.Environment.CreateWebResourceResponse(body, partial ? 206 : 200, partial ? "Partial Content" : "OK", headers);
                }
                finally
                {
                    if (!handedOver) file.Dispose();
                }
            }
            catch (Exception ex)
            {
                PdfOpenLog.LogException("html", "serve " + asked, ex);
                try { e.Response = Plain(core, 500, "Internal Server Error", "", "error"); } catch (Exception swallowed) { HostErrorLog.Report("LocalFileHandler.OnServedResourceRequested", swallowed); }
            }
        }

        // Content types of text files by (path, last write, length): the charset is detected once per file version,
        // not on every request (a Range request of a big text file re-read its head every time). Bounded.
        private readonly Dictionary<string, string> _servedContentTypes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private const int ServedContentTypesMax = 512;

        /// <summary>
        /// The Content-Type of an opened served file. Text: its charset from the head of the file (an HTML document
        /// whole, up to 4 MB; other text 64 KB), detected once per file version. Leaves the file at position 0.
        /// </summary>
        private string ContentTypeOf(FileStream file, string full, long length)
        {
            if (!LocalFileContentTypes.IsText(full)) return LocalFileContentTypes.For(full, null, truncated: false);
            string key = full + "|" + File.GetLastWriteTimeUtc(full).Ticks + "|" + length;
            lock (_servedContentTypes)
                if (_servedContentTypes.TryGetValue(key, out string known)) return known;
            int headSize = (int)Math.Min(length, LocalHtmlPages.IsHtml(full) ? 4 * 1024 * 1024 : 64 * 1024);
            byte[] head = new byte[headSize];
            int read = 0, n;
            while (read < headSize && (n = file.Read(head, read, headSize - read)) > 0) read += n;
            if (read < headSize) Array.Resize(ref head, read);
            file.Seek(0, SeekOrigin.Begin);
            string type = LocalFileContentTypes.For(full, head, truncated: read < length);
            lock (_servedContentTypes)
            {
                if (_servedContentTypes.Count >= ServedContentTypesMax) _servedContentTypes.Clear();
                _servedContentTypes[key] = type;
            }
            return type;
        }

        /// <summary>
        /// What the service worker may read of the host's cross-origin answer and hand on to the page. Without it a
        /// CORS reply hides the CSP (measured: the worker saw none and the page got the worker's own "default-src 'none'").
        /// </summary>
        private const string ExposedHeaders =
            "Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges, Content-Security-Policy, X-Content-Type-Options\r\n";

        /// <summary>Headers every page-origin response carries (the service worker keeps them).</summary>
        private const string PageHeaders =
            "Content-Security-Policy: " + LocalHtmlPages.ContentSecurityPolicy + "\r\n" +
            "X-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\n";

        private static CoreWebView2WebResourceResponse Plain(CoreWebView2 core, int status, string reason, string headers, string text) =>
            core.Environment.CreateWebResourceResponse(text == null ? null : new MemoryStream(Encoding.UTF8.GetBytes(text)), status, reason,
                headers + PageHeaders + ExposedHeaders + (text == null ? "" : "Content-Type: text/plain; charset=utf-8\r\n"));

        /// <summary>A request header, or "" (GetHeader throws for an absent one: see OpenedFileServer.HeaderOrEmpty).</summary>
        private static string HeaderOrEmpty(CoreWebView2WebResourceRequest request, string name)
        {
            try { return request.Headers.GetHeader(name) ?? ""; }
            catch (System.Runtime.InteropServices.COMException) { return ""; }
        }

        private static async Task<string> ConvertToPdfAsync(string sourceFilePath)
        {
            Directory.CreateDirectory(WordCacheDir);
            string dest = GetCachePath(sourceFilePath);
            if (File.Exists(dest)) return dest;
            string result = await WordToPdfConverter.ConvertWordToPdfAsync(sourceFilePath, dest);
            if (result == sourceFilePath) return null;
            EvictCache(WordCacheDir, 10);
            return dest;
        }

        private static string GetCachePath(string sourceFilePath)
        {
            string key = Path.GetFileNameWithoutExtension(sourceFilePath)
                + "-" + File.GetLastWriteTimeUtc(sourceFilePath).Ticks;
            return Path.Combine(WordCacheDir, MakeSafeFileName(key) + ".pdf");
        }

        private static void EvictCache(string dir, int max)
        {
            if (!Directory.Exists(dir)) return;
            var files = new DirectoryInfo(dir).GetFiles("*.pdf");
            if (files.Length <= max) return;
            Array.Sort(files, (a, b) => a.LastAccessTimeUtc.CompareTo(b.LastAccessTimeUtc));
            for (int i = 0; i < files.Length - max; i++) try { files[i].Delete(); } catch (Exception swallowed) { HostErrorLog.Report("LocalFileHandler.EvictCache", swallowed); }
        }

        private static string MakeSafeFileName(string name)
        {
            foreach (char c in Path.GetInvalidFileNameChars()) name = name.Replace(c, '_');
            return name.Length > 80 ? name.Substring(0, 80) : name;
        }

        private static bool IsFileReady(string path)
        {
            try
            {
                using (var fs = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.None))
                    return fs.Length > 0;
            }
            catch { return false; }
        }
    }

    /// <summary>
    /// Serves the files tabs have open (PDFs) to the page at http://kitvei-localfile-open/&lt;token&gt;/&lt;name&gt;,
    /// by request interception - not by a folder mapping. Why: the page's fetch() / XHR only reach a
    /// virtual host that already existed when the page's document loaded; a host mapped later (every
    /// folder opened at runtime) fails with ERR_NAME_NOT_RESOLVED, and a re-mapped host keeps serving
    /// its first folder. An intercepted host whose filter is set before the page loads has no such limit.
    ///
    /// Access: only a file registered by an open tab, addressed by an unguessable token (no path in
    /// the address), and CORS-allowed for the app's own origin only - a website frame cannot read it.
    /// Range requests (206, suffix and open-ended, 416) stream from the file; nothing is read whole.
    /// </summary>
    internal sealed class OpenedFileServer
    {
        private const string Host = "kitvei-localfile-open";
        private const string AppOrigin = "http://kitveihakodesh-app";

        private sealed class Entry { public string Path; public string Token; public int Count; }
        private readonly Dictionary<string, Entry> _byPath = new Dictionary<string, Entry>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, Entry> _byToken = new Dictionary<string, Entry>(StringComparer.Ordinal);
        private readonly Dictionary<CoreWebView2, CoreWebView2> _cores = new Dictionary<CoreWebView2, CoreWebView2>();

        /// <summary>Answers requests of this view. Call before its page loads.</summary>
        public void Attach(CoreWebView2 core)
        {
            if (core == null || _cores.ContainsKey(core)) return;
            _cores[core] = core;
            core.AddWebResourceRequestedFilter("http://" + Host + "/*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += OnRequested;
        }

        public void Detach(CoreWebView2 core)
        {
            if (core == null || !_cores.Remove(core)) return;
            try { core.WebResourceRequested -= OnRequested; } catch (Exception swallowed) { HostErrorLog.Report("LocalFileHandler.Detach", swallowed); }
        }

        /// <summary>The address of an opened file (the same one for the same file; counted per open).</summary>
        public string Register(string filePath)
        {
            string full = Path.GetFullPath(filePath);
            if (!_byPath.TryGetValue(full, out var entry))
            {
                entry = new Entry { Path = full, Token = Guid.NewGuid().ToString("N") };
                _byPath[full] = entry;
                _byToken[entry.Token] = entry;
            }
            entry.Count++;
            return "http://" + Host + "/" + entry.Token + "/" + Uri.EscapeDataString(Path.GetFileName(full));
        }

        public void Release(string filePath)
        {
            string full;
            try { full = Path.GetFullPath(filePath); } catch { return; }
            if (!_byPath.TryGetValue(full, out var entry)) return;
            if (--entry.Count > 0) return;
            _byPath.Remove(full);
            _byToken.Remove(entry.Token);
        }

        public void Clear() { _byPath.Clear(); _byToken.Clear(); }

        private bool KnowsToken(Uri uri)
        {
            string[] parts = uri.AbsolutePath.Split(new[] { '/' }, StringSplitOptions.RemoveEmptyEntries);
            return parts.Length > 0 && _byToken.ContainsKey(parts[0]);
        }

        private void OnRequested(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            Uri uri;
            if (!Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out uri) || !uri.Host.Equals(Host, StringComparison.OrdinalIgnoreCase)) return;
            // The Word pane and the desktop app share one browser profile: a service worker's request may reach
            // either process (measured: the one that joined last gets it first). A token another process opened is
            // left unanswered, so WebView2 hands the request on to the process that knows it.
            if (e.RequestedSourceKind == CoreWebView2WebResourceRequestSourceKinds.ServiceWorker && !KnowsToken(uri)) return;
            var env = ((CoreWebView2)sender).Environment;
            var timer = System.Diagnostics.Stopwatch.StartNew();
            try
            {
                e.Response = Answer(env, e.Request, uri);
            }
            catch (Exception ex)
            {
                PdfOpenLog.LogException("range", e.Request.Method + " " + uri.AbsolutePath, ex);
                e.Response = Reply(env, 500, "Internal Server Error", "");
            }
            try
            {
                PdfOpenLog.Log("range", e.Request.Method + " " + e.Request.Headers.GetHeader("Range") + " -> " + e.Response.StatusCode +
                    " " + e.Response.Headers.GetHeader("Content-Range") + " in " + timer.ElapsedMilliseconds + " ms");
            }
            catch (Exception swallowed) { HostErrorLog.Report("LocalFileHandler.OnRequested", swallowed); }
        }

        /// <summary>
        /// A request header, or "" when the request has none. CoreWebView2HttpRequestHeaders.GetHeader THROWS (COMException
        /// 0x80070490 "Element not found") for a header that is absent: a plain GET (an iframe navigation, a non-CORS fetch)
        /// carries neither Origin nor Range and used to be answered with a 500.
        /// </summary>
        private static string HeaderOrEmpty(CoreWebView2WebResourceRequest request, string name)
        {
            try { return request.Headers.GetHeader(name) ?? ""; }
            catch (System.Runtime.InteropServices.COMException) { return ""; }
        }

        private static CoreWebView2WebResourceResponse Reply(CoreWebView2Environment env, int status, string reason, string headers, Stream body = null)
            => env.CreateWebResourceResponse(body, status, reason, headers);

        private CoreWebView2WebResourceResponse Answer(CoreWebView2Environment env, CoreWebView2WebResourceRequest request, Uri uri)
        {
            string origin = HeaderOrEmpty(request, "Origin");
            // The Origin header is not always visible in the interception (a plain GET shows none), so
            // the app's origin is always the one allowed: the browser blocks every other origin's read.
            if (!string.IsNullOrEmpty(origin) && !origin.Equals(AppOrigin, StringComparison.OrdinalIgnoreCase)) return Reply(env, 403, "Forbidden", "");
            string cors = "Access-Control-Allow-Origin: " + AppOrigin + "\r\n" +
                          "Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n" +
                          "Vary: Origin\r\n";
            string method = request.Method.ToUpperInvariant();
            if (method == "OPTIONS")
                return Reply(env, 204, "No Content", cors +
                    "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\nAccess-Control-Max-Age: 86400\r\n");
            if (method != "GET" && method != "HEAD") return Reply(env, 405, "Method Not Allowed", cors + "Allow: GET, HEAD, OPTIONS\r\n");

            string[] parts = uri.AbsolutePath.Split(new[] { '/' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length < 1 || !_byToken.TryGetValue(parts[0], out var entry)) return Reply(env, 404, "Not Found", cors);
            FileInfo info = new FileInfo(entry.Path);
            if (!info.Exists) return Reply(env, 404, "Not Found", cors);

            long length = info.Length, start = 0, end = length - 1;
            bool partial = false;
            string range = HeaderOrEmpty(request, "Range");
            if (!string.IsNullOrEmpty(range) && TryParseRange(range, length, out start, out end, out bool satisfiable))
            {
                if (!satisfiable) return Reply(env, 416, "Range Not Satisfiable", cors + "Accept-Ranges: bytes\r\nContent-Range: bytes */" + length + "\r\n");
                partial = true;
            }
            long count = end - start + 1;
            if (length == 0) count = 0;
            string headers = cors + "Content-Type: application/pdf\r\nCache-Control: no-store\r\nAccept-Ranges: bytes\r\nContent-Length: " + count + "\r\n" +
                (partial ? "Content-Range: bytes " + start + "-" + end + "/" + length + "\r\n" : "");
            Stream body = method == "HEAD" || count == 0 ? null : new FileRangeStream(entry.Path, start, count);
            return Reply(env, partial ? 206 : 200, partial ? "Partial Content" : "OK", headers, body);
        }

        // One range: bytes=a-b, a-, -n. Anything else (several ranges, junk) is ignored: the whole file.
        // On false, start / end are the whole file again (a half-read "bytes=5-2" left start 5, end 2: count -2, a 500).
        internal static bool TryParseRange(string header, long length, out long start, out long end, out bool satisfiable)
        {
            if (TryParseRangeCore(header, length, out start, out end, out satisfiable)) return true;
            start = 0; end = length - 1; satisfiable = true;
            return false;
        }

        private static bool TryParseRangeCore(string header, long length, out long start, out long end, out bool satisfiable)
        {
            start = 0; end = length - 1; satisfiable = true;
            header = header.Trim();
            if (!header.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase)) return false;
            string spec = header.Substring(6).Trim();
            if (spec.Contains(",")) return false;
            int dash = spec.IndexOf('-');
            if (dash < 0) return false;
            string first = spec.Substring(0, dash).Trim(), last = spec.Substring(dash + 1).Trim();
            if (first.Length == 0)
            {
                if (!long.TryParse(last, out long suffix) || suffix < 0) return false;
                if (suffix == 0 || length == 0) { satisfiable = false; return true; }
                start = Math.Max(0, length - suffix);
                end = length - 1;
                return true;
            }
            if (!long.TryParse(first, out start) || start < 0) return false;
            if (last.Length == 0) end = length - 1;
            else if (!long.TryParse(last, out end) || end < start) return false;
            if (start >= length) { satisfiable = false; return true; }
            if (end >= length) end = length - 1;
            return true;
        }
    }

    /// <summary>Read-only stream over a byte range of a file; disposing it closes the file.</summary>
    internal sealed class FileRangeStream : Stream
    {
        private readonly FileStream _file;
        private readonly long _length;
        private long _remaining;
        private bool _closed;

        public FileRangeStream(string path, long start, long count)
            // Shared with writers and deleters: a PDF open in another program stays readable.
            : this(new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 64 * 1024, FileOptions.SequentialScan), start, count) { }

        /// <summary>Over an already opened file (it then belongs to this stream).</summary>
        public FileRangeStream(FileStream file, long start, long count)
        {
            _file = file;
            try { _file.Seek(start, SeekOrigin.Begin); } catch { _file.Dispose(); throw; }
            _remaining = count;
            _length = count;
        }

        public override int Read(byte[] buffer, int offset, int count)
        {
            if (_closed || _remaining <= 0) { CloseFile(); return 0; }
            int read = _file.Read(buffer, offset, (int)Math.Min(count, _remaining));
            _remaining -= read;
            // Done (or the file ended early): close the handle now instead of waiting for the runtime to
            // dispose the stream - a cancelled or finished request must not hold the file.
            if (read == 0 || _remaining <= 0) CloseFile();
            return read;
        }

        private void CloseFile()
        {
            if (_closed) return;
            _closed = true;
            _file.Dispose();
        }

        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => _length;
        public override long Position { get => _length - _remaining; set => throw new NotSupportedException(); }
        public override void Flush() { }
        // WebView2's IStream wrapper asks for the position with Seek(0, Current) (and the size with Seek(0, End));
        // answer those instead of throwing (a first-chance exception for the debugger on every response).
        public override long Seek(long offset, SeekOrigin origin)
        {
            long position = _length - _remaining;
            // Only "stay where you are" and "tell me the size" are answerable on a forward-only stream.
            if (origin == SeekOrigin.Begin && offset == position) return position;
            if (origin == SeekOrigin.Current && offset == 0) return position;
            if (origin == SeekOrigin.End && offset == 0) return _length;
            throw new NotSupportedException();
        }
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        protected override void Dispose(bool disposing) { if (disposing) CloseFile(); base.Dispose(disposing); }
    }
}
