using KleiKodesh.Helpers;
using KleiKodesh.Helpers.AddinUpdate;
using NakdanTaskPane.UI;
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using Office = Microsoft.Office.Core;

namespace KleiKodesh.Ribbon
{
    /// <summary>
    /// Every command the add-in exposes, in one place. The ribbon callbacks
    /// (KeliKodeshRibbon) and the VBA automation object (VbaCommands) both call
    /// in here, so a command behaves the same whichever way it was invoked.
    /// </summary>
    public static class AddinCommands
    {
        // Set by Ribbon_Load; the settings pane needs it to invalidate controls.
        internal static Office.IRibbonUI Ribbon;

        /// <summary>
        /// Runs a ribbon button command by its control id (see KeliKodeshRibbon.xml).
        /// </summary>
        public static void Run(string id)
        {
            AddinLogFile.Append("commands", "run " + id);
            try
            {
                // Panes and the settings view read CurrentUICulture when built.
                AddinUiLanguage.Apply();
                switch (id)
                {
                    case "KitveiHakodesh":
                        ShowKitveiHakodesh();
                        break;
                    case "Kiwix":
                        TaskPaneManager.Show(id, () => new KiwixTaskPane.KiwixWebview(), AddinText.Label(id));
                        break;
                    case "WebSites":
                        WpfTaskPane.Show(id, () => new WebSitesTaskPane.UI.WebSitesView(), AddinText.Label(id));
                        break;
                    // case "HebrewBooks":
                    //     //WpfTaskPane.Show(new HebrewBooksLib.HebrewBooksView(), LocaleDictionary.Translate(id), 600);
                    //     break;
                    case "DocDesign":
                        WpfTaskPane.Show(id, () => new DocDesignTaskPane.DocDesignView(Globals.ThisAddIn.Application, Globals.Factory), AddinText.Label(id));
                        break;
                    case "Nakdan":
                        // Offline nikud runs in the Kitvei Hakodesh service (not in Word: Office loads its own
                        // onnxruntime.dll here). Without Kitvei Hakodesh installed the pane is online-only.
                        if (IsKitveiHakodeshInstalled() && KitveiHakodeshLib.Service.KitveiHakodeshNakdanClient.IsAvailable)
                            NakdanTaskPane.Core.OfflineNakdan.Provider = new ServiceOfflineNakdan();
                        WpfTaskPane.Show(id, () => new NakdanView(Globals.ThisAddIn.Application, Globals.Factory), AddinText.Label(id));
                        break;
                    case "RegexFind":
                        WpfTaskPane.Show(id, () => new RegexFindTaskPane.UI.RegexFindView(Globals.ThisAddIn.Application, Globals.Factory), AddinText.Label(id));
                        break;
                    case "ProgramInPane":
                        KleiKodesh.ProgramInPane.ProgramInPane.PickAndOpen();
                        break;
                    case "ExeInPane":
                        KleiKodesh.ProgramInPane.ProgramInPane.PickExeAndOpen();
                        break;
                    case "NewPane":
                        TaskPaneManager.OpenNewPane();
                        break;
                    case "OpenChildDoc":
                        WordWindowHelper.OpenSoftSnapLeft();
                        break;
                    case "Settings":
                        WpfTaskPane.Show(id, () => new RibbonSettingsView(Ribbon), AddinText.Label(id));
                        break;
                    case "About":
                        OpenAboutDocument();
                        break;
                    case "Update":
                        AddinUpdateInstall.PromptAndInstall();
                        break;
                    default:
                        MessageBox.Show(AddinUiLanguage.T($"אירעה שגיאה במהלך טעינת {id}", $"An error occurred while loading {id}"));
                        break;
                }
            }
            catch (Exception ex)
            {
                AddinLogFile.Append("commands", "run " + id + " failed: " + ex);
                MessageBox.Show(ex.Message);
            }
        }

        // Push the current Word selection into the
        // Kitvei Hakodesh app as a search. Reuses the running task pane (or
        // launches it) and then calls SearchFromHost on the live AppViewer — the text is
        // stripped of non-word characters app-side before searching.
        public static void SearchSelection(string target)
        {
            try
            {
                // Search items live only on the text-selection menu, so a real
                // selection is expected here.
                string text = Globals.ThisAddIn.Application.Selection?.Text;
                if (string.IsNullOrWhiteSpace(text))
                    return;

                var appViewer = ShowKitveiHakodesh();
                appViewer?.SearchFromHost(text, target);
            }
            catch (Exception ex)
            {
                MessageBox.Show(ex.Message);
            }
        }

        // "פתח קישור בכתבי הקודש": open the otzaria:// / kitveihakodeshapp:// /
        // zayit:// link found in the current Word selection's hyperlinks inside the
        // Kitvei Hakodesh app.
        public static void OpenSelectionLink()
        {
            try
            {
                var link = FindSelectionHostLink();
                var pdf = link == null ? FindSelectionPdfLink() : null;
                if (link == null && pdf == null)
                {
                    MessageBox.Show(AddinUiLanguage.T("לא נמצא קישור נתמך בבחירה", "No supported link was found in the selection"));
                    return;
                }

                var appViewer = ShowKitveiHakodesh();
                if (link != null) appViewer?.OpenBookFromHost(link);
                else appViewer?.OpenPdfFromHost(pdf);
            }
            catch (Exception ex)
            {
                MessageBox.Show(ex.Message);
            }
        }

        // "השווה עם כתבי הקודש": rewrite the Word selection into the text
        // currently selected in the Kitvei Hakodesh pane, as tracked revisions
        // (issue #244). The pane's selection is read live at click time - a browser
        // keeps its selection when focus leaves it - so there is no stale state to
        // manage. Requires an already-open pane: creating one here would produce an
        // empty viewer with nothing selected.
        public static async void CompareSelectionWithPane()
        {
            try
            {
                // Only viewers on screen: one shuffled behind another view keeps its old selection, unseen.
                var viewers = TaskPaneManager.FindAll<KitveiHakodeshLib.AppViewer>("KitveiHakodesh").Where(v => v.Visible).ToList();
                if (viewers.Count == 0)
                {
                    MessageBox.Show(AddinUiLanguage.T("יש לפתוח את כתבי הקודש ולסמן בו את הקטע להשוואה",
                        "Open Kitvei Hakodesh and select the passage to compare"), CompareTitle);
                    return;
                }

                // Read every open viewer, not just the most recent one: a browser keeps
                // its selection indefinitely, so with duplicated panes the only reliable
                // sign of which pane the user meant is where a selection actually is.
                // Exactly one non-empty selection decides; several is ambiguous, and
                // guessing would silently rewrite the paragraph into the wrong text.
                var selections = new List<string>();
                foreach (var v in viewers)
                    selections.Add(await v.GetSelectedTextAsync());
                var nonEmpty = selections.Where(t => !string.IsNullOrWhiteSpace(t)).ToList();

                if (nonEmpty.Count == 0)
                {
                    MessageBox.Show(AddinUiLanguage.T("לא נמצא טקסט מסומן בכתבי הקודש",
                        "No text is selected in Kitvei Hakodesh"), CompareTitle);
                    return;
                }
                if (nonEmpty.Count > 1)
                {
                    MessageBox.Show(AddinUiLanguage.T("נמצא טקסט מסומן בכמה חלוניות של כתבי הקודש - השאר סימון בחלונית אחת בלבד",
                        "Text is selected in several Kitvei Hakodesh panes - keep a selection in one pane only"), CompareTitle);
                    return;
                }
                string reference = nonEmpty[0];

                // The await resumes on the UI thread through the WinForms context;
                // Invoke covers the rare case it does not, since everything below is
                // Word COM and must run there.
                var marshal = viewers[0];
                if (marshal.InvokeRequired)
                    marshal.Invoke((Action)(() => RunCompare(reference)));
                else
                    RunCompare(reference);
            }
            catch (Exception ex)
            {
                MessageBox.Show(ex.Message);
            }
        }

        // Macro shortcut: keyboard focus between the document and the open pane.
        public static void TogglePaneFocus()
        {
            try
            {
                TaskPaneManager.ToggleFocus();
            }
            catch (Exception ex)
            {
                MessageBox.Show(ex.Message);
            }
        }

        private static void RunCompare(string reference)
        {
            string message = TrackedCompare.ApplyReference(
                Globals.ThisAddIn.Application.Selection, reference);
            if (message != null)
                MessageBox.Show(message, CompareTitle);
        }

        private static string CompareTitle => AddinUiLanguage.T("השוואת טקסט", "Compare Text");
        private static string ErrorTitle   => AddinUiLanguage.T("שגיאה", "Error");

        internal static bool IsKitveiHakodeshEnabled() =>
            IsKitveiHakodeshInstalled() && SettingsManager.GetBool("Ribbon", "KitveiHakodesh_Visible", true);

        /// <summary>The Nakdan pane's offline nikud, done by the Kitvei Hakodesh service.</summary>
        private sealed class ServiceOfflineNakdan : NakdanTaskPane.Core.IOfflineNakdan
        {
            public System.Threading.Tasks.Task<string> VowelizeAsync(string text, System.Threading.CancellationToken cancellationToken) =>
                KitveiHakodeshLib.Service.KitveiHakodeshNakdanClient.VowelizeAsync(text, cancellationToken);

            public System.Threading.Tasks.Task<System.Collections.Generic.List<string>> WordOptionsAsync(string context, int offset, int length, System.Threading.CancellationToken cancellationToken) =>
                KitveiHakodeshLib.Service.KitveiHakodeshNakdanClient.WordOptionsAsync(context, offset, length, cancellationToken);

            public System.Threading.Tasks.Task WarmUpAsync(System.Threading.CancellationToken cancellationToken) =>
                KitveiHakodeshLib.Service.KitveiHakodeshNakdanClient.WarmUpAsync(cancellationToken);
        }

        /// <summary>
        /// False when the installer was told to leave Kitvei Hakodesh out (the add-in alone).
        /// Then it is gone from the ribbon, the right-click menu, the macros and the settings
        /// pane, and only running the installer again brings it back. The installer's own
        /// record (HKCU\Software\KleiKodesh, Products: product ids, comma separated) decides;
        /// without one (a dev copy, an install by the old installer) it counts as installed.
        /// </summary>
        internal static bool IsKitveiHakodeshInstalled()
        {
            if (_kitveiInstalled == null)
            {
                bool installed = true;
                try
                {
                    using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\KleiKodesh"))
                        if (key?.GetValue("Products") is string products)
                            installed = products.Split(',').Any(p => p.Trim() == "kitvei");
                }
                catch { }
                _kitveiInstalled = installed;
            }
            return _kitveiInstalled.Value;
        }
        // Read once per Word session: the installer closes Word before it changes what is installed.
        private static bool? _kitveiInstalled;

        /// <summary>
        /// Returns the first link among the hyperlinks overlapping the current selection
        /// that HostLink can parse (otzaria:// / kitveihakodeshapp:// / zayit://, plus the legacy
        /// seforimapp:// spelling of this app's own scheme), or null if
        /// there is none. Reads
        /// Selection.Hyperlinks (hyperlinks the selection touches, including one the
        /// caret merely sits inside).
        /// </summary>
        internal static KitveiHakodeshLib.HostLink FindSelectionHostLink() =>
            FindSelectionLink(KitveiHakodeshLib.HostLink.TryParse);

        /// <summary>The same for a link to a PDF page (kitveihakodeshapp://pdf?file=...&amp;page=...).</summary>
        internal static KitveiHakodeshLib.PdfLink FindSelectionPdfLink() =>
            FindSelectionLink(KitveiHakodeshLib.PdfLink.TryParse);

        private static T FindSelectionLink<T>(Func<string, T> parse) where T : class
        {
            var selection = Globals.ThisAddIn.Application.Selection;
            if (selection == null)
                return null;

            // Selection.Hyperlinks covers the common cases (text selected over a link,
            // or the caret sitting inside a link). Selection.Range.Hyperlinks is a
            // fallback for boundary cases where the former comes back empty even though
            // the caret's range still contains the link.
            return FirstLink(selection.Hyperlinks, parse)
                ?? FirstLink(selection.Range?.Hyperlinks, parse);
        }

        private static T FirstLink<T>(Microsoft.Office.Interop.Word.Hyperlinks hyperlinks, Func<string, T> parse) where T : class
        {
            if (hyperlinks == null || hyperlinks.Count == 0)
                return null;

            foreach (Microsoft.Office.Interop.Word.Hyperlink h in hyperlinks)
            {
                var link = parse(h.Address);
                if (link != null)
                    return link;
            }
            return null;
        }

        /// <summary>
        /// Shows the Kitvei Hakodesh view in the current side pane, reusing it if that side pane
        /// already has it, and returns the live <see cref="KitveiHakodeshLib.AppViewer"/> so callers
        /// can drive it directly. Built through a factory so a reveal never pays for a throwaway WebView2.
        /// In Word, the page's fullscreen pops the side pane out into its window and makes that full screen.
        /// </summary>
        public static KitveiHakodeshLib.AppViewer ShowKitveiHakodesh()
        {
            // Every way in (button, macros, search and link commands) passes here: without
            // Kitvei Hakodesh installed there is no pane to open. Callers handle null.
            if (!IsKitveiHakodeshInstalled()) return null;
            AddinUiLanguage.Apply();
            return TaskPaneManager.Show("KitveiHakodesh", () =>
            {
                // "Match Word" in the app's settings: dark or light as the panes are (OfficeThemeWatcher), also when it changes.
                KitveiHakodesh.Core.Settings.AppSettingsRegistry.HostIsDark = () => OfficeThemeWatcher.IsDark;
                // WindowId "word": the pane shares the desktop app's browser profile, so it keeps its tabs under
                // its own storage keys - never the app's first window's (window '' = the plain keys).
                var viewer = new KitveiHakodeshLib.AppViewer(inWord: true) { WindowId = "word" };
                OfficeThemeWatcher.Changed += viewer.NotifyHostThemeChanged;
                viewer.Disposed += (s, e) => OfficeThemeWatcher.Changed -= viewer.NotifyHostThemeChanged;
                viewer.RequestFullscreenWindow = () => OfficePaneChrome.SidePanes.PopOutFullScreen(viewer);
                return viewer;
            }, AddinText.Label("KitveiHakodesh"));
        }

        /// <summary>
        /// Open the About page (HTML, in the add-in language) in the default browser
        /// </summary>
        private static void OpenAboutDocument()
        {
            try
            {
                string lang = AddinUiLanguage.IsEnglish ? "en" : "he";
                string pagePath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Resources", $"About.{lang}.html");

                if (!File.Exists(pagePath))
                {
                    MessageBox.Show(
                        AddinUiLanguage.T($"קובץ אודות לא נמצא:\n{pagePath}", $"About file not found:\n{pagePath}"),
                        ErrorTitle,
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error);
                    return;
                }

                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(pagePath) { UseShellExecute = true });
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    AddinUiLanguage.T($"שגיאה בפתיחת דף אודות:\n{ex.Message}", $"Error opening the About page:\n{ex.Message}"),
                    ErrorTitle,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            }
        }
    }
}
