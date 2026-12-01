using KleiKodesh.Helpers;
using KleiKodesh.Helpers.AddinUpdate;
using Microsoft.Office.Interop.Word;
using Microsoft.Office.Tools.Ribbon;
using NakdanTaskPane;
using NakdanTaskPane.UI;
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Office = Microsoft.Office.Core;

namespace KleiKodesh.Ribbon
{
    [ComVisible(true)]
    public class KeliKodeshRibbon : Office.IRibbonExtensibility
    {
        private Office.IRibbonUI ribbon;

        public KeliKodeshRibbon()
        {

        }

        #region IRibbonExtensibility Members

        public string GetCustomUI(string ribbonID)
        {
            string xml = GetResourceText("KleiKodesh.Ribbon.KeliKodeshRibbon.xml");
            if (xml == null)
                return null;

            // The context menus are generated rather than authored: the same four
            // items repeat across every context menu Word might raise, which is far
            // too much near-identical XML to maintain by hand. See
            // ContextMenuXmlBuilder.
            //
            // Replace would return the document unchanged if the placeholder were
            // ever renamed or reformatted away, and the add-in would come up with a
            // working ribbon and silently no context menus at all. Assert instead:
            // this is a build-time mistake, so it should be loud in dev, not a
            // mystery in the field.
            if (xml.IndexOf(ContextMenusPlaceholder, StringComparison.Ordinal) < 0)
                throw new InvalidOperationException(
                    "KeliKodeshRibbon.xml is missing the " + ContextMenusPlaceholder +
                    " placeholder, so no context menus would be registered.");

            return xml.Replace(ContextMenusPlaceholder, ContextMenuXmlBuilder.Build());
        }

        private const string ContextMenusPlaceholder = "<!--CONTEXT_MENUS-->";

        #endregion

        #region Ribbon Callbacks
        //Create callback methods here. For more information about adding callback methods, visit https://go.microsoft.com/fwlink/?LinkID=271226

        public void Ribbon_Load(Office.IRibbonUI ribbonUI)
        {
            this.ribbon = ribbonUI;
            AddinCommands.Ribbon = ribbonUI;
            AddinUpdateRibbon.Attach(ribbonUI);
        }

        public void button_Click(Office.IRibbonControl control)
        {
            string id = control.Id == "KleiKodesh_Main"
                ? SettingsManager.Get("Ribbon", "DefaultButton", "Settings")
                : control.Id;
            // The settings save Torah Design under its old id ("KleiKodesh_Option" radio -> "KleiKodesh").
            if (id == "KleiKodesh") id = "DocDesign";
            // Kitvei Hakodesh left out by the installer: the main button opens the settings instead.
            if (id == "KitveiHakodesh" && !AddinCommands.IsKitveiHakodeshInstalled()) id = "Settings";

            AddinCommands.Run(id);
        }

        // Right-click search items: the Catalog item searches the catalog, the other full text.
        public void contextMenu_Click(Office.IRibbonControl control) =>
            AddinCommands.SearchSelection(
                control.Id.IndexOf("Catalog", StringComparison.Ordinal) >= 0 ? "catalog" : "fts");

        public void openLink_Click(Office.IRibbonControl control) =>
            AddinCommands.OpenSelectionLink();

        public void compareText_Click(Office.IRibbonControl control) =>
            AddinCommands.CompareSelectionWithPane();

        // Only show the "open link" item when the selection actually contains a
        // supported link. Office re-evaluates context-menu getVisible on each
        // right-click, so this reflects the current selection every time.
        public bool getContextVisible(Office.IRibbonControl control)
        {
            if (!AddinCommands.IsKitveiHakodeshEnabled())
                return false;
            try { return AddinCommands.FindSelectionHostLink() != null; }
            catch { return false; }
        }

        // Context-menu items belong to the Kitvei Hakodesh feature: hide them when
        // the user unchecks it in the settings pane.
        public bool getKitveiHakodeshContextVisible(Office.IRibbonControl control) =>
            AddinCommands.IsKitveiHakodeshEnabled();

        public System.Drawing.Image getImage(Office.IRibbonControl control)
            => control.Id == "Update" ? AddinUpdateRibbon.Image()
             : control.Id == "UserResponsibility" ? WarningImage()
             : control.Id.StartsWith("SidePane") && !control.Id.StartsWith("SidePaneSlot") ? SidePaneActionImage(control)
             : LoadResourceImage(control.Id.StartsWith("SidePaneSlot") ? "NewPane" : control.Id);

        // The side-pane slots: slot N is side pane N of this window (TaskPaneManager.SidePanesOfWindow), hidden beyond.
        static OfficePaneChrome.SidePanes.PaneInfo Slot(Office.IRibbonControl control) =>
            int.TryParse(control.Tag, out int n) ? TaskPaneManager.SidePanesOfWindow().FirstOrDefault(p => p.Number == n) : null;

        public bool getSidePaneVisible(Office.IRibbonControl control) => Slot(control) != null;

        public string getSidePaneLabel(Office.IRibbonControl control)
        {
            var p = Slot(control);
            if (p == null) return "";
            return AddinText.Label("SidePane") + " " + p.Number + (string.IsNullOrEmpty(p.Title) ? "" : " - " + p.Title)
                + (p.Shown ? "" : " (" + AddinUiLanguage.T("מוסתרת", "hidden") + ")");
        }

        // The own-risk submenu: the app picker, the program file picker, then the recent programs / apps (newest first).
        public string getUserResponsibilityContent(Office.IRibbonControl control)
        {
            var xml = new System.Text.StringBuilder("<menu xmlns=\"http://schemas.microsoft.com/office/2009/07/customui\" itemSize=\"normal\">");
            xml.Append("<button id=\"ProgramInPane\" getLabel=\"getLabel\" getScreentip=\"getLabel\" getSupertip=\"getSupertip\" imageMso=\"ComAddInsDialog\" onAction=\"button_Click\"/>");
            xml.Append("<button id=\"ExeInPane\" getLabel=\"getLabel\" getScreentip=\"getLabel\" getSupertip=\"getSupertip\" imageMso=\"FileOpen\" onAction=\"button_Click\"/>");
            var recent = KleiKodesh.ProgramInPane.ProgramInPane.RecentPrograms();
            if (recent.Count > 0) xml.Append("<menuSeparator id=\"RecentProgramsSep\" getTitle=\"getLabel\"/>");
            // Tagged by what the item opens, not by its place: the list may change between building the menu and the click.
            for (int i = 0; i < recent.Count; i++)
                xml.Append("<button id=\"RecentProgram" + i + "\" tag=\"" + System.Security.SecurityElement.Escape(RecentKey(recent[i])) + "\" label=\"" + System.Security.SecurityElement.Escape(recent[i].Title) +
                           "\" getImage=\"getRecentProgramImage\" onAction=\"recentProgram_Click\"/>");
            return xml.Append("</menu>").ToString();
        }

        static string RecentKey(KleiKodesh.ProgramInPane.ProgramInPane.Recent r) => (r.IsApp ? "app|" : "exe|") + r.Target;

        static KleiKodesh.ProgramInPane.ProgramInPane.Recent RecentAt(Office.IRibbonControl control) =>
            KleiKodesh.ProgramInPane.ProgramInPane.RecentPrograms().Find(r => RecentKey(r) == control.Tag);

        // Ribbon images are asked for again on every menu opening: one image per item, kept (not a new bitmap each time).
        static readonly Dictionary<string, System.Drawing.Image> RecentImages = new Dictionary<string, System.Drawing.Image>();
        static readonly Dictionary<object, System.Drawing.Image> ViewImages = new Dictionary<object, System.Drawing.Image>();

        static System.Drawing.Image Cached<TKey>(Dictionary<TKey, System.Drawing.Image> cache, TKey key, Func<System.Drawing.Image> make)
        {
            if (cache.TryGetValue(key, out var image)) return image;
            if (cache.Count > 64) cache.Clear();                 // items long gone: dropped (Office may still show the old ones, so not disposed)
            return cache[key] = make();
        }

        public System.Drawing.Image getRecentProgramImage(Office.IRibbonControl control)
        {
            var r = RecentAt(control);
            return r == null ? null : Cached(RecentImages, RecentKey(r), () => KleiKodesh.ProgramInPane.ProgramInPane.RecentIcon(r));
        }

        public void recentProgram_Click(Office.IRibbonControl control)
        {
            var r = RecentAt(control);
            if (r != null) KleiKodesh.ProgramInPane.ProgramInPane.OpenRecent(r);
        }

        // A side pane's submenu: its views (as in its switcher), each a submenu to switch to it or close it; then the
        // pane's own items (show, minimize, pop out, dock, close).
        public string getSidePaneContent(Office.IRibbonControl control)
        {
            int n; if (!int.TryParse(control.Tag, out n)) n = 0;
            var xml = new System.Text.StringBuilder("<menu xmlns=\"http://schemas.microsoft.com/office/2009/07/customui\" itemSize=\"normal\">");
            var views = TaskPaneManager.SidePaneViews(n);
            for (int k = 0; k < views.Count; k++)
            {
                string tag = n + "|" + k, title = System.Security.SecurityElement.Escape((views[k].Active ? "\u2713 " : "") + views[k].Title);
                xml.Append("<menu id=\"SidePaneView" + n + "_" + k + "\" tag=\"" + tag + "\" label=\"" + title + "\" getImage=\"getSidePaneViewImage\" itemSize=\"normal\">");
                xml.Append("<button id=\"SidePaneViewShow" + n + "_" + k + "\" tag=\"" + tag + "\" label=\"" + AddinUiLanguage.T("הצג", "Show") + "\" getImage=\"getSidePaneViewImage\" onAction=\"sidePaneView_Click\"/>");
                xml.Append("<button id=\"SidePaneViewClose" + n + "_" + k + "\" tag=\"" + tag + "\" label=\"" + AddinUiLanguage.T("סגור", "Close") + "\" getImage=\"getSidePaneViewImage\" onAction=\"sidePaneView_Click\"/>");
                xml.Append("</menu>");
            }
            if (views.Count > 0) xml.Append("<menuSeparator id=\"SidePaneViewsSep" + n + "\"/>");
            foreach (var action in new[] { "Show", "Hide", "PopOut", "DockRight", "DockLeft", "-", "Close" })
                xml.Append(action == "-" ? "<menuSeparator id=\"SidePaneSep" + n + "\"/>"
                    : "<button id=\"SidePane" + action + n + "\" tag=\"" + n + "\" getLabel=\"getSidePaneActionLabel\" getImage=\"getImage\" onAction=\"sidePaneAction_Click\"/>");
            return xml.Append("</menu>").ToString();
        }

        static OfficePaneChrome.SidePanes.ViewInfo ViewAt(Office.IRibbonControl control, out int pane)
        {
            pane = 0;
            var parts = (control.Tag ?? "").Split('|');
            if (parts.Length != 2 || !int.TryParse(parts[0], out pane) || !int.TryParse(parts[1], out int k)) return null;
            var views = TaskPaneManager.SidePaneViews(pane);
            return k >= 0 && k < views.Count ? views[k] : null;
        }

        public System.Drawing.Image getSidePaneViewImage(Office.IRibbonControl control)
        {
            if (control.Id.StartsWith("SidePaneViewClose")) return Cached(ViewImages, "close", () => GlyphImage(OfficePaneChrome.Fluent.Close, System.Drawing.Color.FromArgb(0x5C, 0x5C, 0x5C)));
            if (control.Id.StartsWith("SidePaneViewShow")) return Cached(ViewImages, "show", () => GlyphImage('\uE890', System.Drawing.Color.FromArgb(0x5C, 0x5C, 0x5C)));
            var v = ViewAt(control, out _);
            return v?.Icon != null ? Cached(ViewImages, v.Icon, () => new System.Drawing.Bitmap(v.Icon)) : null;
        }

        public void sidePaneView_Click(Office.IRibbonControl control)
        {
            var v = ViewAt(control, out int pane);
            if (v != null) TaskPaneManager.SidePaneView(pane, v.Id, close: control.Id.StartsWith("SidePaneViewClose"));
        }

        // A slot's item ids: "SidePane" + action + slot number (SidePaneShow3, SidePaneDockLeft3...).
        static string SlotAction(Office.IRibbonControl control) => control.Id.Substring("SidePane".Length).TrimEnd("0123456789".ToCharArray());

        public string getSidePaneActionLabel(Office.IRibbonControl control)
        {
            switch (SlotAction(control))
            {
                case "Hide": return AddinUiLanguage.T("מזער", "Minimize");
                case "PopOut": return Slot(control)?.PoppedOut == true ? AddinUiLanguage.T("החזר לחלונית", "Pop in") : AddinUiLanguage.T("הוצא לחלון נפרד", "Pop out");
                case "DockRight": return AddinUiLanguage.T("הצמד לימין", "Dock right");
                case "DockLeft": return AddinUiLanguage.T("הצמד לשמאל", "Dock left");
                case "Close": return AddinUiLanguage.T("סגור", "Close");
                default: return AddinUiLanguage.T("הצג", "Show");
            }
        }

        public void sidePaneAction_Click(Office.IRibbonControl control)
        {
            if (int.TryParse(control.Tag, out int n)) TaskPaneManager.SidePaneAction(n, SlotAction(control));
        }

        public bool getUpdateVisible(Office.IRibbonControl control) => AddinUpdateRibbon.IsVisible();

        public string getUpdateLabel(Office.IRibbonControl control) => AddinUpdateRibbon.Label();

        // Shared "כתבי הקודש" icon for all Kitvei Hakodesh context-menu items, so they
        // read as one feature. Reusable getImage callback — point any control at it.
        public System.Drawing.Image getKitveiHakodeshIcon(Office.IRibbonControl control)
            => LoadResourceImage("KitveiHakodesh");

        /// <summary>A side pane item's icon: the same Fluent glyph the side pane's own menu shows for it.</summary>
        System.Drawing.Image SidePaneActionImage(Office.IRibbonControl control)
        {
            char glyph;
            switch (SlotAction(control))
            {
                case "Hide": glyph = OfficePaneChrome.Fluent.HidePane; break;
                case "PopOut": glyph = Slot(control)?.PoppedOut == true ? OfficePaneChrome.Fluent.PopIn : OfficePaneChrome.Fluent.PopOut; break;
                case "DockRight": glyph = OfficePaneChrome.Fluent.DockRight; break;
                case "DockLeft": glyph = OfficePaneChrome.Fluent.DockLeft; break;
                case "Close": glyph = OfficePaneChrome.Fluent.Close; break;
                default: glyph = '\uE890'; break;                                 // Fluent "View"
            }
            return GlyphImage(glyph, System.Drawing.Color.FromArgb(0x5C, 0x5C, 0x5C));
        }

        /// <summary>A Fluent icon-font glyph drawn as a 32 px ribbon image.</summary>
        static System.Drawing.Image GlyphImage(char glyph, System.Drawing.Color color)
        {
            var bmp = new System.Drawing.Bitmap(32, 32);
            using (var g = System.Drawing.Graphics.FromImage(bmp))
            using (var font = new System.Drawing.Font(OfficePaneChrome.Fluent.IconFont, 20f, System.Drawing.GraphicsUnit.Pixel))
            using (var brush = new System.Drawing.SolidBrush(color))
            using (var fmt = new System.Drawing.StringFormat { Alignment = System.Drawing.StringAlignment.Center, LineAlignment = System.Drawing.StringAlignment.Center })
            {
                g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                g.DrawString(glyph.ToString(), font, brush, new System.Drawing.RectangleF(0, 0, 32, 32), fmt);
            }
            return bmp;
        }

        /// <summary>The warning sign as the "own risk" submenu's icon: a solid red triangle with a white "!".</summary>
        static System.Drawing.Image WarningImage()
        {
            var bmp = new System.Drawing.Bitmap(32, 32);
            using (var g = System.Drawing.Graphics.FromImage(bmp))
            using (var red = new System.Drawing.SolidBrush(System.Drawing.Color.FromArgb(0xE8, 0x11, 0x23)))
            using (var white = new System.Drawing.Pen(System.Drawing.Color.White, 3.5f) { StartCap = System.Drawing.Drawing2D.LineCap.Round, EndCap = System.Drawing.Drawing2D.LineCap.Round })
            using (var dot = new System.Drawing.SolidBrush(System.Drawing.Color.White))
            {
                g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                g.FillPolygon(red, new[] { new System.Drawing.PointF(16, 2), new System.Drawing.PointF(31, 29), new System.Drawing.PointF(1, 29) });
                g.DrawLine(white, 16, 11, 16, 19);
                g.FillEllipse(dot, 14, 22.5f, 4, 4);
            }
            return bmp;
        }

        /// <summary>
        /// Loads Resources\&lt;name&gt;.png from the install directory, or null if missing.
        /// </summary>
        private static System.Drawing.Image LoadResourceImage(string name)
        {
            try
            {
                string folder = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Resources");
                // A ready-made copy at the ribbon's icon size for this screen scale (Nakdan.20.png at 125 %),
                // when the icon has one: Office's own shrink of a large image is blocky.
                string sized = Path.Combine(folder, name + "." + SmallIconPixels() + ".png");
                return ReadBitmap(File.Exists(sized) ? sized : Path.Combine(folder, name + ".png"));
            }
            catch
            {
                return null;
            }
        }

        /// <summary>
        /// The image in memory, the file closed: new Bitmap(path) keeps the file open for the bitmap's life,
        /// and Word holds ribbon images for its whole session (a rebuild or an update could not replace them).
        /// </summary>
        private static System.Drawing.Image ReadBitmap(string path)
        {
            using (var stream = new MemoryStream(File.ReadAllBytes(path)))
            using (var decoded = System.Drawing.Image.FromStream(stream))
                return new System.Drawing.Bitmap(decoded);
        }

        /// <summary>The ribbon's small icon size in pixels for the screen scale: 16 at 100 %, 20 / 24 / 32 at 125 / 150 / 200 %.</summary>
        private static int SmallIconPixels()
        {
            float dpi;
            using (var g = System.Drawing.Graphics.FromHwnd(IntPtr.Zero)) dpi = g.DpiX;
            int px = (int)Math.Round(16 * dpi / 96f);
            return px <= 16 ? 16 : px <= 20 ? 20 : px <= 24 ? 24 : 32;
        }

        // Ribbon text comes from AddinText, so a language switch is one table.
        public string getLabel(Office.IRibbonControl control) => AddinText.Label(control.Id);

        public string getSupertip(Office.IRibbonControl control) => AddinText.Tip(control.Id);

        public bool getVisible(Office.IRibbonControl control) =>
            (control.Id != "KitveiHakodesh" || AddinCommands.IsKitveiHakodeshInstalled())
            && SettingsManager.GetBool("Ribbon", control.Id + "_Visible", true);

        #endregion

        #region Helpers

        private static string GetResourceText(string resourceName)
        {
            Assembly asm = Assembly.GetExecutingAssembly();
            string[] resourceNames = asm.GetManifestResourceNames();
            for (int i = 0; i < resourceNames.Length; ++i)
            {
                if (string.Compare(resourceName, resourceNames[i], StringComparison.OrdinalIgnoreCase) == 0)
                {
                    using (StreamReader resourceReader = new StreamReader(asm.GetManifestResourceStream(resourceNames[i])))
                    {
                        if (resourceReader != null)
                        {
                            return resourceReader.ReadToEnd();
                        }
                    }
                }
            }
            return null;
        }

        #endregion
    }
}
