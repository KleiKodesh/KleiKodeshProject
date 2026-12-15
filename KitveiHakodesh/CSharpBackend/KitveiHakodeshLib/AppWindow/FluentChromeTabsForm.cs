using System;
using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;
using Microsoft.Win32;

namespace KitveiHakodeshLib.AppWindow
{
    /// <summary>
    /// The app window: a borderless-looking frame whose hosted page draws the tabs and the whole
    /// title bar (FluentChromeTabsForm.PageStrip.cs). The standard frame is kept, so DWM shadows,
    /// rounded corners, Snap Layouts and the window animations stay native; the caption area is
    /// reclaimed as client space (FluentChromeTabsForm.NonClient.cs) and the window paints only its
    /// caption buttons (FluentChromeTabsForm.Painting.cs).
    /// <para>
    /// It also keeps a hidden list of the page's tabs (<see cref="Tabs" />, synced by ChromeTabsMirror)
    /// that screen docking reads when a tab is dragged out or a window is docked.
    /// </para>
    /// </summary>
    public partial class FluentChromeTabsForm : Form
    {
        private static readonly List<FluentChromeTabsForm> OpenTabForms = new List<FluentChromeTabsForm>();

        private readonly List<FluentTab> _tabs = new List<FluentTab>();
        private ThemedToolTip _toolTip;

        private int _selectedIndex = -1;
        private FluentChromeTabsTheme _theme = FluentChromeTabsTheme.Auto;
        private Palette _palette;
        private bool _isDark;
        private bool _windowActive = true;

        public FluentChromeTabsForm()
        {
            SetStyle(
                ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.ResizeRedraw,
                true);

            AutoScaleMode = AutoScaleMode.None;
            Font = new Font("Segoe UI", 9f);
            ClientSize = new Size(1000, 640);

            ApplyTheme();
        }

        #region Tabs

        /// <summary>The window's tabs (the page's, mirrored), in strip order.</summary>
        public IReadOnlyList<FluentTab> Tabs
        {
            get { return _tabs; }
        }

        /// <summary>Index of the selected tab, or -1 when the window has no tabs.</summary>
        public int SelectedIndex
        {
            get { return _selectedIndex; }
            set
            {
                if (value >= 0 && value < _tabs.Count)
                {
                    SelectTabCore(value);
                }
            }
        }

        /// <summary>The selected tab, or null when the window has no tabs.</summary>
        public FluentTab SelectedTab
        {
            get { return _selectedIndex >= 0 && _selectedIndex < _tabs.Count ? _tabs[_selectedIndex] : null; }
            set { SelectedIndex = value == null ? -1 : _tabs.IndexOf(value); }
        }

        /// <summary>Whether the window closes itself when its last tab is closed. Defaults to true.</summary>
        public bool ExitOnLastTabClose { get; set; } = true;

        /// <summary>Raised before a tab closes (Ctrl+W); set Cancel to keep the tab.</summary>
        public event EventHandler<FluentTabClosingEventArgs> TabClosing;

        /// <summary>Raised when the selected tab changes.</summary>
        public event EventHandler<FluentTabEventArgs> SelectedTabChanged;

        /// <summary>Raised when the user asks for a new tab (Ctrl+T).</summary>
        public event EventHandler<NewTabRequestedEventArgs> NewTabRequested;

        /// <summary>Adds a tab to the end and selects it.</summary>
        public FluentTab AddTab(string title)
        {
            return InsertTab(_tabs.Count, new FluentTab(title));
        }

        /// <summary>Inserts a tab at <paramref name="index" /> and selects it.</summary>
        public FluentTab InsertTab(int index, FluentTab tab)
        {
            if (tab == null)
            {
                throw new ArgumentNullException("tab");
            }

            if (tab.Owner != null)
            {
                throw new InvalidOperationException("Tab already belongs to a window. Close it there first.");
            }

            index = Math.Max(0, Math.Min(index, _tabs.Count));
            tab.Owner = this;

            if (index <= _selectedIndex)
            {
                _selectedIndex++;
            }

            _tabs.Insert(index, tab);
            SelectTabCore(_tabs.IndexOf(tab));
            return tab;
        }

        /// <summary>Closes <paramref name="tab" />, raising <see cref="TabClosing" /> first. Returns false if canceled.</summary>
        public bool CloseTab(FluentTab tab)
        {
            if (tab == null || !_tabs.Contains(tab))
            {
                return false;
            }

            FluentTabClosingEventArgs closing = new FluentTabClosingEventArgs(tab);
            TabClosing?.Invoke(this, closing);

            if (closing.Cancel)
            {
                return false;
            }

            DetachTabCore(tab);

            if (_tabs.Count == 0 && ExitOnLastTabClose)
            {
                Close();
            }

            return true;
        }

        /// <summary>Raises <see cref="NewTabRequested" /> and adds the tab unless a handler canceled it.</summary>
        public void RequestNewTab()
        {
            NewTabRequestedEventArgs args = new NewTabRequestedEventArgs();
            NewTabRequested?.Invoke(this, args);

            if (!args.Cancel)
            {
                AddTab(args.Title);
            }
        }

        private void DetachTabCore(FluentTab tab)
        {
            int index = _tabs.IndexOf(tab);
            _tabs.RemoveAt(index);
            tab.Owner = null;

            if (_tabs.Count == 0)
            {
                _selectedIndex = -1;
                return;
            }

            int newSelection = _selectedIndex;

            if (index < newSelection)
            {
                newSelection--;
            }
            else if (index == newSelection)
            {
                newSelection = Math.Min(index, _tabs.Count - 1);
            }

            _selectedIndex = -1;
            SelectTabCore(newSelection);
        }

        private void SelectTabCore(int index)
        {
            if (index == _selectedIndex)
            {
                return;
            }

            _selectedIndex = index;

            if (index >= 0 && index < _tabs.Count)
            {
                SelectedTabChanged?.Invoke(this, new FluentTabEventArgs(_tabs[index]));
            }
        }

        #endregion

        #region Caption buttons and full screen

        /// <summary>
        /// Whether the title bar is shown. Hidden in full screen: the caption buttons and the top
        /// resize band go away and the content fills the whole window. Defaults to true.
        /// </summary>
        public bool StripVisible
        {
            get { return _stripVisible; }
            set
            {
                if (_stripVisible == value)
                {
                    return;
                }

                _stripVisible = value;
                UpdateContentRegions();
                Invalidate();
            }
        }

        private bool _stripVisible = true;

        /// <summary>
        /// Tooltip text for the caption buttons. The buttons are custom-drawn and hit-tested
        /// as the standard caption controls, so Windows would otherwise show its own
        /// OS-language tooltips; setting these shows localized ones instead. English by default.
        /// </summary>
        public string MinimizeToolTip { get; set; } = "Minimize";
        public string MaximizeToolTip { get; set; } = "Maximize";
        public string RestoreToolTip { get; set; } = "Restore";
        public string CloseToolTip { get; set; } = "Close";
        public string FullscreenToolTip { get; set; } = "Full screen";
        public string MoreWindowCommandsToolTip { get; set; } = "More";
        public string CloseAllWindowsMenuText { get; set; } = "Close all windows";
        public string MinimizeAllWindowsMenuText { get; set; } = "Minimize all";

        /// <summary>
        /// Optional accent color for the active row's indicator in the window menu.
        /// Falls back to the palette text color when null.
        /// </summary>
        public Color? AccentColor { get; set; }

        private bool _compactCaption;

        /// <summary>
        /// Docked beside other windows (set by <see cref="ScreenDocking"/>): only close stays
        /// in the title bar; minimize, maximize and full screen move into a "more" menu.
        /// </summary>
        public bool CompactCaption
        {
            get { return _compactCaption; }
            set
            {
                if (_compactCaption == value) return;
                _compactCaption = value;
                _hotCaptionButton = 0;
                _pressedCaptionButton = 0;
                UpdateContentRegions();
                InvalidateCaptionRow();
            }
        }

        /// <summary>
        /// Raised by "Close all windows" in the compact caption's menu (offered only when handled):
        /// the host closes the app so the next start restores every window.
        /// </summary>
        public event EventHandler CloseAllWindowsRequested;

        /// <summary>The caption slots in use: close + more when compact, else full screen, minimize, maximize, close.</summary>
        private int CaptionSlotCount
        {
            get { return _compactCaption ? 2 : 4; }
        }

        private TabListDropDown _captionMenu;

        private bool IsCaptionMenuOpen
        {
            get { return _captionMenu != null && !_captionMenu.IsDisposed && _captionMenu.Visible; }
        }

        private void ShowCaptionMenu()
        {
            List<TabListSection> sections = new List<TabListSection>();
            TabListSection window = new TabListSection(null);
            window.Items.Add(new TabListItem(MinimizeToolTip, false, () => WindowState = FormWindowState.Minimized));
            window.Items.Add(new TabListItem(MinimizeAllWindowsMenuText, false, ScreenDocking.MinimizeAll));
            bool zoomed = NativeMethods.IsZoomed(Handle);
            window.Items.Add(new TabListItem(zoomed ? RestoreToolTip : MaximizeToolTip, false,
                () => WindowState = NativeMethods.IsZoomed(Handle) ? FormWindowState.Normal : FormWindowState.Maximized));
            window.Items.Add(new TabListItem(FullscreenToolTip, false, RequestFullscreenToggle));
            sections.Add(window);

            if (CloseAllWindowsRequested != null)
            {
                TabListSection all = new TabListSection(null);
                all.Items.Add(new TabListItem(CloseAllWindowsMenuText, false, () => CloseAllWindowsRequested?.Invoke(this, EventArgs.Empty)));
                sections.Add(all);
            }

            if (IsCaptionMenuOpen) _captionMenu.Close();
            HideStripToolTip();

            TabListDropDown menu = new TabListDropDown(this, sections);
            _captionMenu = menu;
            menu.FormClosed += (s, e) =>
            {
                _captionMenu = null;
                BeginInvoke(new Action(menu.Dispose));
            };

            // Hangs right under the button, its outer edge in line with the button's (the window's
            // edge side), and never leaves the screen the button is on. The button's screen
            // rectangle comes from both corners: a mirrored window maps client x the other way.
            Rectangle button = CaptionButtonRect(NativeMethods.HTHELP);
            Point a = PointToScreen(new Point(button.Left, button.Top));
            Point b = PointToScreen(new Point(button.Right, button.Bottom));
            Rectangle onScreen = Rectangle.FromLTRB(Math.Min(a.X, b.X), Math.Min(a.Y, b.Y), Math.Max(a.X, b.X), Math.Max(a.Y, b.Y));
            Rectangle workArea = Screen.FromRectangle(onScreen).WorkingArea;
            // Which window edge the button sits on, as seen on screen (mirroring flags aside).
            bool buttonOnLeft = onScreen.Left + onScreen.Width / 2 < Bounds.Left + Bounds.Width / 2;
            int x = buttonOnLeft ? onScreen.Left : onScreen.Right - menu.Width;
            x = Math.Max(workArea.Left, Math.Min(x, workArea.Right - menu.Width));
            int y = onScreen.Bottom;
            if (y + menu.Height > workArea.Bottom) y = Math.Max(workArea.Top, onScreen.Top - menu.Height);
            y = Math.Max(workArea.Top, Math.Min(y, workArea.Bottom - menu.Height));
            menu.Location = new Point(x, y);
            menu.Show(this);
        }

        /// <summary>
        /// Raised by the full-screen caption button (next to minimize). Unhandled, the form
        /// toggles its own full screen (<see cref="ToggleFullscreen" />).
        /// </summary>
        public event EventHandler<System.ComponentModel.HandledEventArgs> FullscreenToggleRequested;

        private FormWindowState _preFullscreenWindowState = FormWindowState.Normal;

        /// <summary>Full screen: borderless, maximized, no title bar.</summary>
        public bool IsFullscreen
        {
            get { return FormBorderStyle == FormBorderStyle.None && WindowState == FormWindowState.Maximized; }
        }

        /// <summary>Enters or leaves full screen, restoring the earlier Normal/Maximized state on leave.</summary>
        public void ToggleFullscreen()
        {
            if (IsFullscreen)
            {
                FormBorderStyle = FormBorderStyle.Sizable;
                WindowState = _preFullscreenWindowState;
                StripVisible = true;
                return;
            }

            _preFullscreenWindowState = WindowState == FormWindowState.Minimized ? FormWindowState.Normal : WindowState;
            StripVisible = false;

            // Must be Normal before dropping the border, else Maximized again does nothing
            if (WindowState == FormWindowState.Maximized)
            {
                WindowState = FormWindowState.Normal;
            }

            FormBorderStyle = FormBorderStyle.None;
            WindowState = FormWindowState.Maximized;
        }

        private void RequestFullscreenToggle()
        {
            System.ComponentModel.HandledEventArgs args = new System.ComponentModel.HandledEventArgs(false);
            FullscreenToggleRequested?.Invoke(this, args);

            if (!args.Handled)
            {
                ToggleFullscreen();
            }
        }

        private string CaptionButtonToolTip(int htCode)
        {
            if (htCode == NativeMethods.HTCLOSE) return CloseToolTip;
            if (htCode == NativeMethods.HTMINBUTTON) return MinimizeToolTip;
            if (htCode == NativeMethods.HTHELP) return _compactCaption ? MoreWindowCommandsToolTip : FullscreenToolTip;
            if (htCode == NativeMethods.HTMAXBUTTON) return NativeMethods.IsZoomed(Handle) ? RestoreToolTip : MaximizeToolTip;
            return null;
        }

        /// <summary>Repaints the title-bar row (the caption buttons and the top band).</summary>
        private void InvalidateCaptionRow()
        {
            if (IsHandleCreated)
            {
                Invalidate(new Rectangle(0, 0, ClientSize.Width, PageStripHeightPx));
            }
        }

        #endregion

        #region Theme

        /// <summary>The active palette, for controls that must match the window theme.</summary>
        internal Palette CurrentPalette
        {
            get { return _palette; }
        }

        /// <summary>The color theme. <see cref="FluentChromeTabsTheme.Auto" /> follows the Windows setting live.</summary>
        public FluentChromeTabsTheme Theme
        {
            get { return _theme; }
            set
            {
                _theme = value;
                ApplyTheme();
            }
        }

        /// <summary>
        /// Optional custom chrome color. When set, the title bar takes this exact color and a full
        /// palette is derived from its brightness, overriding <see cref="Theme" />. Set to null to
        /// return to the Light/Dark/Auto themes.
        /// </summary>
        public Color? CustomThemeColor
        {
            get { return _customThemeColor; }
            set
            {
                _customThemeColor = value;
                ApplyTheme();
            }
        }

        private Color? _customThemeColor;

        private void ApplyTheme()
        {
            if (_customThemeColor.HasValue)
            {
                _isDark = Palette.IsDarkColor(_customThemeColor.Value);
                _palette = Palette.FromColor(_customThemeColor.Value);
            }
            else
            {
                _isDark = _theme == FluentChromeTabsTheme.Dark || (_theme == FluentChromeTabsTheme.Auto && IsSystemDark());
                _palette = _isDark ? Palette.Dark : Palette.Light;
            }

            BackColor = _palette.Strip;

            if (IsHandleCreated)
            {
                ApplyDwmDarkMode();
                RepaintNonClient();
            }

            Invalidate();
        }

        private static bool IsSystemDark()
        {
            try
            {
                object value = Registry.GetValue(
                    @"HKEY_CURRENT_USER\SOFTWARE\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1);
                return value is int && (int) value == 0;
            }
            catch
            {
                return false;
            }
        }

        private void ApplyDwmDarkMode()
        {
            int dark = _isDark ? 1 : 0;

            if (NativeMethods.DwmSetWindowAttribute(Handle, NativeMethods.DWMWA_USE_IMMERSIVE_DARK_MODE, ref dark, sizeof(int)) != 0)
            {
                // Windows 10 before 20H1 used attribute 19 for the same flag
                NativeMethods.DwmSetWindowAttribute(Handle, NativeMethods.DWMWA_USE_IMMERSIVE_DARK_MODE_OLD, ref dark, sizeof(int));
            }
        }

        /// <summary>
        /// Forces the non-client frame to repaint after a DWM attribute change on an already-visible
        /// window: toggling WM_NCACTIVATE is the only thing that reliably does this on Windows 10.
        /// </summary>
        private void RepaintNonClient()
        {
            IntPtr active = new IntPtr(_windowActive ? 1 : 0);
            IntPtr inactive = new IntPtr(_windowActive ? 0 : 1);

            NativeMethods.SendMessage(Handle, NativeMethods.WM_NCACTIVATE, inactive, IntPtr.Zero);
            NativeMethods.SendMessage(Handle, NativeMethods.WM_NCACTIVATE, active, IntPtr.Zero);
        }

        private void OnUserPreferenceChanged(object sender, UserPreferenceChangedEventArgs e)
        {
            if (e.Category == UserPreferenceCategory.General && _theme == FluentChromeTabsTheme.Auto)
            {
                ApplyTheme();
            }
        }

        #endregion

        #region Metrics

        // Control.DeviceDpi can stay stuck at 96 in .NET Framework WinForms apps that are
        // DPI-aware at the process level but run in the legacy WinForms DPI mode (no
        // DpiAwareness app.config entry). Ask the window itself so the metrics match
        // the monitor's real scale; cached until the handle or DPI changes.
        private int _effectiveDpi;

        internal int EffectiveDpi
        {
            get
            {
                if (_effectiveDpi > 0)
                {
                    return _effectiveDpi;
                }

                if (IsHandleCreated)
                {
                    try
                    {
                        _effectiveDpi = (int) NativeMethods.GetDpiForWindow(Handle);
                    }
                    catch (EntryPointNotFoundException)
                    {
                        // Pre-1607 Windows 10 — fall back to whatever WinForms reports
                        _effectiveDpi = DeviceDpi;
                    }

                    if (_effectiveDpi <= 0)
                    {
                        _effectiveDpi = DeviceDpi;
                    }

                    return _effectiveDpi;
                }

                return DeviceDpi;
            }
        }

        private int Dpi(int logical)
        {
            return (int) Math.Round(logical * EffectiveDpi / 96.0);
        }

        private double _pageZoom = 1;

        /// <summary>The page's zoom: the caption buttons scale with the tab strip the page draws beside them.</summary>
        public double PageZoom
        {
            get { return _pageZoom; }
            set
            {
                if (value <= 0 || value == _pageZoom) return;
                _pageZoom = value;
                if (!IsHandleCreated) return;
                UpdateContentRegions();
                InvalidateCaptionRow();
            }
        }

        /// <summary>Device pixels of a size in the title bar: the screen's scale and the page's zoom.</summary>
        private int StripPx(int logical)
        {
            return (int) Math.Round(logical * EffectiveDpi / 96.0 * _pageZoom);
        }

        private int CaptionButtonWidthPx
        {
            get { return StripPx(46); }
        }

        private int CaptionButtonHeightPx
        {
            get { return StripPx(32); }
        }

        private Rectangle CaptionButtonRect(int htCode)
        {
            int slotFromRight;
            if (_compactCaption)
            {
                // Close, then the "more" button (HTHELP); minimize and maximize live in its menu.
                if (htCode == NativeMethods.HTMINBUTTON || htCode == NativeMethods.HTMAXBUTTON) return Rectangle.Empty;
                slotFromRight = htCode == NativeMethods.HTCLOSE ? 1 : 2;
            }
            else
            {
                slotFromRight = htCode == NativeMethods.HTCLOSE ? 1 : htCode == NativeMethods.HTMAXBUTTON ? 2 : htCode == NativeMethods.HTMINBUTTON ? 3 : 4;
            }
            return new Rectangle(ClientSize.Width - slotFromRight * CaptionButtonWidthPx, 0, CaptionButtonWidthPx, CaptionButtonHeightPx);
        }

        /// <summary>Left edge of the caption-button cluster.</summary>
        private int CaptionButtonsLeftPx
        {
            get { return ClientSize.Width - CaptionSlotCount * CaptionButtonWidthPx; }
        }

        /// <summary>
        /// The narrowest client width screen docking may give this window: the caption buttons
        /// plus room for the page's tab-strip controls and two tabs (the floor the old native strip
        /// enforced, kept so docked layouts do not change). Without the page zoom, so zooming never
        /// changes where a window may dock.
        /// </summary>
        private int MinClientWidthPx
        {
            get { return Dpi(238) + CaptionSlotCount * Dpi(46); }
        }

        #endregion

        #region Lifecycle

        /// <summary>Number of <see cref="FluentChromeTabsForm" /> windows currently open in the process.</summary>
        public static int OpenWindowCount
        {
            get { return OpenTabForms.Count; }
        }

        /// <summary>How many title-bar heights below the title bar still count as dropping onto it.</summary>
        public const int StripDropSlackFactor = 2;

        /// <summary>
        /// The window whose title bar is visible at <paramref name="screenPoint" />, looking
        /// past <paramref name="ignore" /> (the window being dragged, which is itself under the
        /// cursor): the topmost window there, so a title bar covered by another window is not
        /// found. Null when there is none. The target reaches <see cref="StripDropSlackFactor" />
        /// title-bar heights below it: the bar alone is a thin line to hit with a whole window
        /// in hand, and on a maximized window it touches the screen's top edge, where Windows
        /// starts its own Snap.
        /// </summary>
        public static FluentChromeTabsForm FormWithStripAt(Point screenPoint, IntPtr ignore)
            => FormWithStripAt(screenPoint, ignore, tabsOnly: false);

        /// <summary>
        /// Like <see cref="FormWithStripAt(Point, IntPtr)" />, but only over the title bar's tab row
        /// (left of the caption buttons), with little slack below it. For a whole window moved by
        /// its title bar, which passes other windows on its way and must not be caught.
        /// </summary>
        public static FluentChromeTabsForm FormWithTabsAt(Point screenPoint, IntPtr ignore)
            => FormWithStripAt(screenPoint, ignore, tabsOnly: true);

        private static FluentChromeTabsForm FormWithStripAt(Point screenPoint, IntPtr ignore, bool tabsOnly)
        {
            for (IntPtr h = NativeMethods.GetTopWindow(IntPtr.Zero); h != IntPtr.Zero; h = NativeMethods.GetWindow(h, NativeMethods.GW_HWNDNEXT))
            {
                if (h == ignore || !NativeMethods.IsWindowVisible(h)) continue;
                // A window the mouse passes through (a host's drop preview, an overlay) hides nothing.
                if (NativeMethods.IsSeeThrough(h)) continue;
                NativeMethods.RECT r;
                if (!NativeMethods.GetWindowRect(h, out r)) continue;
                if (screenPoint.X < r.left || screenPoint.X >= r.right || screenPoint.Y < r.top || screenPoint.Y >= r.bottom) continue;

                // The topmost window at the point: ours with its title bar there, or nothing.
                foreach (FluentChromeTabsForm form in OpenTabForms)
                {
                    if (form.IsDisposed || !form.IsHandleCreated || form.Handle != h || form.WindowState == FormWindowState.Minimized) continue;
                    Point local = form.PointToClient(screenPoint);
                    if (tabsOnly) return form.TabsRowContains(local) ? form : null;
                    int reach = form.PageStripHeightPx * (1 + StripDropSlackFactor);
                    return local.Y >= 0 && local.Y < reach && local.X >= 0 && local.X < form.ClientSize.Width ? form : null;
                }
                return null;
            }

            return null;
        }

        // The title bar's tab row (client coordinates): left of the caption buttons, down to half a
        // bar below it (a window in hand is hard to aim).
        private bool TabsRowContains(Point local)
        {
            if (!_stripVisible || local.Y < 0 || local.Y >= PageStripHeightPx * 3 / 2) return false;
            return local.X >= 0 && local.X < CaptionButtonsLeftPx;
        }

        /// <summary>Raised after any <see cref="FluentChromeTabsForm" /> in the process closes. Used by <see cref="FluentChromeTabsApplicationContext" />.</summary>
        public static event EventHandler WindowClosed;

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            UpdateContentRegions();
        }

        /// <summary>
        /// The narrowest this window can be made (device pixels, window coordinates), or the
        /// system's minimum. For screen docking placing windows side by side.
        /// </summary>
        public int MinimumWindowWidthPx
        {
            get
            {
                int system = SystemInformation.MinimumWindowSize.Width;
                if (!StripVisible || !IsHandleCreated || ClientSize.Width <= 0) return system;
                return Math.Max(system, MinClientWidthPx + Math.Max(0, Width - ClientSize.Width));
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);

            // Re-resolve the monitor DPI for the new handle before any metrics are computed
            _effectiveDpi = 0;

            ApplyDwmDarkMode();

            // Windows 10: a 1px top extension keeps DWM's subtle frame line above the title bar.
            // Not on Windows 11: there DWM draws the window's border itself, and any frame
            // extension stops the Snap Layouts flyout over the maximize button (measured: the
            // shell never even asks for WM_GETTITLEBARINFOEX).
            if (Environment.OSVersion.Version.Build < 22000)
            {
                NativeMethods.MARGINS margins = new NativeMethods.MARGINS { top = 1 };
                NativeMethods.DwmExtendFrameIntoClientArea(Handle, ref margins);
            }

            // Re-run WM_NCCALCSIZE now that the caption is being reclaimed
            NativeMethods.SetWindowPos(
                Handle, IntPtr.Zero, 0, 0, 0, 0,
                NativeMethods.SWP_NOSIZE | NativeMethods.SWP_NOMOVE | NativeMethods.SWP_NOZORDER | NativeMethods.SWP_NOACTIVATE | NativeMethods.SWP_FRAMECHANGED);

            if (!OpenTabForms.Contains(this))
            {
                OpenTabForms.Add(this);
            }

            SystemEvents.UserPreferenceChanged -= OnUserPreferenceChanged;
            SystemEvents.UserPreferenceChanged += OnUserPreferenceChanged;
        }

        protected override void OnHandleDestroyed(EventArgs e)
        {
            SystemEvents.UserPreferenceChanged -= OnUserPreferenceChanged;

            // A tooltip waiting for its delay must not show for a window that is gone.
            _toolTipDelay?.Stop();

            base.OnHandleDestroyed(e);
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            OpenTabForms.Remove(this);
            base.OnFormClosed(e);

            WindowClosed?.Invoke(this, EventArgs.Empty);
        }

        protected override void OnDpiChanged(DpiChangedEventArgs e)
        {
            base.OnDpiChanged(e);

            _effectiveDpi = 0;
            UpdateContentRegions();
            Invalidate();
        }

        protected override void OnActivated(EventArgs e)
        {
            base.OnActivated(e);
            _windowActive = true;
            InvalidateCaptionRow();
        }

        protected override void OnDeactivate(EventArgs e)
        {
            base.OnDeactivate(e);
            _windowActive = false;
            InvalidateCaptionRow();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _toolTip?.Dispose();
                _toolTipDelay?.Dispose();
            }

            base.Dispose(disposing);
        }

        #endregion

        #region Keyboard

        protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
        {
            if (keyData == (Keys.Control | Keys.T))
            {
                RequestNewTab();
                return true;
            }

            if (keyData == (Keys.Control | Keys.W) || keyData == (Keys.Control | Keys.F4))
            {
                if (SelectedTab != null)
                {
                    CloseTab(SelectedTab);
                }

                return true;
            }

            // Ctrl+Tab goes on to the page, whose own tab list takes it.
            if ((keyData & (Keys.Control | Keys.Alt | Keys.Shift)) == Keys.Control)
            {
                Keys key = keyData & Keys.KeyCode;

                if (key >= Keys.D1 && key <= Keys.D9)
                {
                    int number = key - Keys.D1;
                    SelectedIndex = key == Keys.D9 ? _tabs.Count - 1 : Math.Min(number, _tabs.Count - 1);
                    return true;
                }
            }

            return base.ProcessCmdKey(ref msg, keyData);
        }

        #endregion
    }
}
