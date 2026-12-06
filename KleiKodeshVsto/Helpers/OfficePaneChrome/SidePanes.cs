using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Office.Tools;

namespace OfficePaneChrome
{
    /// <summary>
    /// Shared side panes for a VSTO add-in: views shuffle in and out of one task pane instead of each opening its own.
    ///
    ///   - A side pane hosts views (one per pane id); only the active one is visible, the others stay alive.
    ///     <see cref="ShowView"/> brings a view into the current side pane of the active document window,
    ///     creating the side pane if there is none. Call it from the ribbon's onAction for a pane id.
    ///   - Office's title is blank; its title strip shows our selector (current view's icon, name, chevron)
    ///     and a pop-out button. The selector's menu lists the ribbon's tag="pane" buttons
    ///     (<see cref="RibbonPanes"/>) plus "open new side pane" (<see cref="OpenNewPane"/>).
    ///   - The strip's hide button only hides the side pane (views kept; the ribbon brings it back).
    ///   - Office's X closes the side pane for real: views flushed (<see cref="ViewClosing"/>), then disposed.
    ///   - Pop-out moves the side pane's content into a <see cref="ChromeWindow"/> with the same selector
    ///     and a pop-in button; showing a view while popped out uses that window.
    ///
    /// Setup (once):
    ///   SidePanes.Configure(Globals.ThisAddIn.CustomTaskPanes, () => Application.ActiveWindow.Hwnd);
    ///   SidePanes.UseRibbon(() => new MyRibbon());
    /// Ribbon onAction for a pane id:
    ///   SidePanes.ShowView(id, label, () => new MyView());
    ///
    /// If Office's title strip isn't what we know, the strip hook removes itself: panes, ShowView and the
    /// ribbon keep working, only the in-pane selector is missing.
    /// </summary>
    public static class SidePanes
    {
        // ================= configuration =================

        public static Action<string> Log = s => Debug.WriteLine("[SidePanes] " + s);
        public static Func<bool, string> MenuTitle = rtl => rtl ? "חלוניות" : "Panes";
        /// <summary>Description shown under "open new side pane" in its tooltip (e.g. the ribbon button's supertip).</summary>
        public static Func<bool, string> NewPaneSuperTip = _ => null;
        /// <summary>The menu's dock rows (RTL = Hebrew by default).</summary>
        public static Func<bool, string> DockRightText = rtl => rtl ? "הצמד לימין" : "Dock right";
        public static Func<bool, string> DockLeftText = rtl => rtl ? "הצמד לשמאל" : "Dock left";
        public static Func<bool, string> NewPaneText = rtl => rtl ? "פתח חלונית צד חדשה" : "Open new side pane";

        /// <summary>Tooltips of the title strip's parts, by reading direction (RTL = Hebrew by default).</summary>
        public static Func<bool, string> PopOutTip = rtl => rtl ? "\u05E4\u05EA\u05D7 \u05D1\u05D7\u05DC\u05D5\u05DF \u05E0\u05E4\u05E8\u05D3" : "Open in its own window";
        public static Func<bool, string> HideTip = rtl => rtl ? "\u05D4\u05E1\u05EA\u05E8 \u05D7\u05DC\u05D5\u05E0\u05D9\u05EA" : "Hide pane";
        public static Func<bool, string> SelectorTip = rtl => rtl ? "\u05D4\u05D7\u05DC\u05E3 \u05D7\u05DC\u05D5\u05E0\u05D9\u05EA" : "Switch pane";
        public static Func<bool, string> CloseTip = rtl => rtl ? "סגור" : "Close";
        /// <summary>Office's UI reads right to left (its task-pane X sits at the left); default: this thread's UI culture.</summary>
        public static Func<bool> OfficeRightToLeft = () => System.Globalization.CultureInfo.CurrentUICulture.TextInfo.IsRightToLeft;
        public static Func<bool, string> PopInTip = rtl => rtl ? "\u05D4\u05D7\u05D6\u05E8 \u05DC\u05D7\u05DC\u05D5\u05E0\u05D9\u05EA \u05D4\u05E6\u05D3" : "Back to the side pane";
        /// <summary>The pop-out window's icon (Alt+Tab, system menu).</summary>
        public static Icon PopOutIcon;

        /// <summary>The host's own rows, listed right after the panes in the selector's menu (e.g. more open views); null for none.</summary>
        public static Func<bool, IList<PaneMenu.Row>> MoreRows = _ => null;
        /// <summary>Called once for each new side pane (dock position, theme, ...).</summary>
        public static Action<CustomTaskPane> PaneCreated = _ => { };
        /// <summary>Called once for each new view, after it is created and before it is shown (theme, owners, ...).</summary>
        public static Action<string, Control> ViewCreated = (_, __) => { };
        /// <summary>Called for each view before its side pane closes and it is disposed (flush state).</summary>
        public static Func<Control, Task> ViewClosing = _ => Task.CompletedTask;
        /// <summary>Called for each pop-out window once created (extra theming etc.).</summary>
        public static Action<Form> PopOutCreated = _ => { };
        /// <summary>
        /// One width for the side pane, whatever view it shows: the remembered one, else <see cref="DefaultWidth"/>.
        /// Applied only when a side pane is created - setting CustomTaskPane.Width later makes Office destroy and
        /// rebuild the pane (a visible hide/re-show, measured), while the user's own drag resizes it smoothly.
        /// </summary>
        public static int DefaultWidth = 510;
        public static Func<int?> LoadPaneWidth = () => _width;
        public static Action<int> SavePaneWidth = w => _width = w;
        /// <summary>The pop-out window's remembered screen bounds; default in memory.</summary>
        public static Func<Rectangle?> LoadPopOutBounds = () => _popOutBounds;
        public static Action<Rectangle> SavePopOutBounds = r => _popOutBounds = r;

        static int? _width;
        static Rectangle? _popOutBounds;
        static CustomTaskPaneCollection _panes;
        static Func<int> _activeWindow;
        internal static RibbonPanes Ribbon;

        public static void Configure(CustomTaskPaneCollection panes, Func<int> activeWindowHwnd)
        {
            _panes = panes;
            _activeWindow = activeWindowHwnd;
        }

        /// <summary>Where the menu's entries come from: a ribbon object (IRibbonExtensibility + its callbacks).</summary>
        public static void UseRibbon(Func<object> createRibbon) => Ribbon = new RibbonPanes(createRibbon);

        // ================= side panes and views =================

        internal sealed class SidePane
        {
            public CustomTaskPane Pane;
            public HostControl Host;
            public int Window;
            public string ActiveId;
            public readonly Dictionary<string, Control> Views = new Dictionary<string, Control>();
            public readonly Dictionary<string, string> Titles = new Dictionary<string, string>();
            public OfficeTitleStrip Strip;
            public PopOutWindow PopOut;
            public bool Closing;
            public bool IsPoppedOut => PopOut != null && !PopOut.IsDisposed;
            public string ActiveTitle => ActiveId != null && Titles.TryGetValue(ActiveId, out var t) ? t : ActiveId ?? "";
            public Image ActiveIcon => Ribbon?.IconFor(ActiveId);
        }

        /// <summary>The pane's control: a container whose single child (the view panel) moves on pop-out.</summary>
        internal sealed class HostControl : UserControl
        {
            public readonly Panel Views = new Panel { Dock = DockStyle.Fill };
            public HostControl() { Controls.Add(Views); }
        }

        static readonly List<SidePane> All = new List<SidePane>();
        static SidePane _current;
        static SidePane _target;                              // set while a menu entry opens its view: that side pane, whatever window is active

        /// <summary>The side pane the user is working in (focus entered it, its window was activated).</summary>
        internal static void MakeCurrent(SidePane side) { if (!side.Closing && All.Contains(side)) _current = side; }

        /// <summary>The live view with this id in the current side pane of the active window, or null.</summary>
        public static Control FindView(string id) => CurrentFor(Window(), create: false)?.Views.TryGetValue(id, out var v) == true ? v : null;

        /// <summary>All live views with this id, current side pane first.</summary>
        public static IEnumerable<Control> FindAllViews(string id) =>
            All.OrderByDescending(s => s == _current).Select(s => s.Views.TryGetValue(id, out var v) ? v : null).Where(v => v != null && !v.IsDisposed).ToList();

        /// <summary>
        /// Shows view <paramref name="id"/> in the current side pane of the active window: swaps it in if that side
        /// pane already has it (state kept), builds it with <paramref name="create"/> otherwise. Returns the view.
        /// </summary>
        public static Control ShowView(string id, string title, Func<Control> create)
        {
            var watch = Stopwatch.StartNew();
            string Lap() { string s = watch.ElapsedMilliseconds + " ms"; watch.Restart(); return s; }
            var side = _target != null && !_target.Closing && !_target.Host.IsDisposed ? _target : CurrentFor(Window(), create: true);
            if (side == null) return null;
            Log("ShowView " + id + ": side pane ready in " + Lap());
            Control created = null;
            if (!side.Views.TryGetValue(id, out var existing) || existing.IsDisposed)
            {
                created = create();                               // its failure is the caller's to report
                Log("ShowView " + id + ": view built in " + Lap());
            }
            try
            {
                var view = created ?? existing;
                if (created != null)
                {
                    try { ViewCreated(id, view); } catch (Exception ex) { Log("ViewCreated: " + ex.Message); }
                    view.Dock = DockStyle.Fill;
                    view.Visible = false;
                    side.Views[id] = view;
                    side.Host.Views.Controls.Add(view);
                    Log("ShowView " + id + ": view added in " + Lap());
                }
                side.Titles[id] = title;
                Activate(side, id);
                Log("ShowView " + id + ": activated in " + Lap());
                Reveal(side);
                Log("ShowView " + id + ": revealed in " + Lap());
                return view;
            }
            catch (Exception ex) { Log("ShowView " + id + ": " + ex.Message); return null; }
        }

        /// <summary>
        /// Takes <paramref name="view"/> out of its side pane and disposes it. The side pane then shows the view shown
        /// before it, or hides when none is left (the ribbon brings it back).
        /// </summary>
        public static async void RemoveView(Control view)
        {
          try
          {
            var side = All.FirstOrDefault(s => s.Views.ContainsValue(view));
            if (side == null) { if (!view.IsDisposed) view.Dispose(); return; }
            string id = side.Views.First(kv => kv.Value == view).Key;
            side.Views.Remove(id);
            side.Titles.Remove(id);
            view.Visible = false;                                         // gone at once, not after the flush
            // The next view comes in first, exactly as a switch does - only then is the closed one flushed and disposed
            // (disposing a WebView2 view while the next one is swapped in left the next one blank).
            if (side.ActiveId == id)
            {
                side.ActiveId = null;
                string next = side.Views.Keys.LastOrDefault();
                if (next != null) Activate(side, next);
                else { side.Strip?.Repaint(); try { side.Pane.Visible = false; } catch (Exception ex) { Log("RemoveView hide: " + ex); } }
            }
            try { await ViewClosing(view); } catch (Exception ex) { Log("ViewClosing " + id + ": " + ex); }   // as the side pane's own X
            try { side.Host.Views.Controls.Remove(view); view.Dispose(); } catch (Exception ex) { Log("RemoveView " + id + ": " + ex); }
            RaiseChanged();
          }
          catch (Exception ex) { Log("RemoveView: " + ex); }                 // async void: nothing may escape into Word
        }

        /// <summary>
        /// Opens another side pane in the active window, showing the current view there too. A side pane of this
        /// window that is only hidden is shown again instead - no second one while the first is merely out of sight.
        /// </summary>
        public static void OpenNewPane()
        {
            int window = Window();
            All.RemoveAll(s => s.Host.IsDisposed);
            var hidden = All.LastOrDefault(s => s.Window == window && !s.Closing && !s.IsPoppedOut && !IsShown(s));
            if (hidden != null) { Reveal(hidden); return; }
            OpenNewPane(CurrentFor(window, create: false));
        }

        /// <summary>A side pane of the active window, for the ribbon's side panes menu.</summary>
        public sealed class PaneInfo { public int Number; public string Title; public bool Shown, PoppedOut; }

        /// <summary>The active window's side panes in opening order, numbered from 1 (hidden ones too).</summary>
        public static List<PaneInfo> PanesOfWindow()
        {
            All.RemoveAll(s => s.Host.IsDisposed);
            int window = Window(), n = 0;
            return All.Where(s => s.Window == window && !s.Closing)
                      .Select(s => new PaneInfo { Number = ++n, Title = s.ActiveTitle, Shown = s.IsPoppedOut || IsShown(s), PoppedOut = s.IsPoppedOut }).ToList();
        }

        /// <summary>Raised when a side pane opens, closes, shows/hides or swaps its view (the ribbon's list refreshes).</summary>
        public static Action Changed = () => { };
        static void RaiseChanged() { try { Changed(); } catch (Exception ex) { Log("Changed: " + ex.Message); } }

        /// <summary>A view open in a side pane (as its switcher lists it): id, title, icon, whether it is the one shown.</summary>
        public sealed class ViewInfo { public string Id, Title; public Image Icon; public bool Active; }

        static SidePane PaneNumber(int number)
        {
            All.RemoveAll(s => s.Host.IsDisposed);
            int window = Window();
            return number < 1 ? null : All.Where(s => s.Window == window && !s.Closing).Skip(number - 1).FirstOrDefault();
        }

        /// <summary>The views open in side pane <paramref name="number"/>, in opening order.</summary>
        public static List<ViewInfo> ViewsOf(int number)
        {
            var side = PaneNumber(number);
            if (side == null) return new List<ViewInfo>();
            return side.Views.Where(kv => !kv.Value.IsDisposed).Select(kv => new ViewInfo
            {
                Id = kv.Key,
                Title = side.Titles.TryGetValue(kv.Key, out var t) ? t : kv.Key,
                Icon = Ribbon?.IconFor(kv.Key),
                Active = kv.Key == side.ActiveId,
            }).ToList();
        }

        /// <summary>Switches side pane <paramref name="number"/> to view <paramref name="id"/> (showing the pane), or closes that view.</summary>
        public static void ViewAction(int number, string id, bool close)
        {
            var side = PaneNumber(number);
            if (side == null || !side.Views.TryGetValue(id, out var view) || view.IsDisposed) return;
            if (close) { RemoveView(view); return; }
            _current = side;
            Activate(side, id);
            Reveal(side);
        }

        /// <summary>
        /// The ribbon's per-pane items on side pane <paramref name="number"/> (as <see cref="PanesOfWindow"/> numbers
        /// them): Show, Hide (minimize: a pop-out window minimizes, a pane hides), PopOut (or back in), DockRight,
        /// DockLeft, Close (for good).
        /// </summary>
        public static void PaneAction(int number, string action)
        {
            int window = Window();
            var side = All.Where(s => s.Window == window && !s.Closing && !s.Host.IsDisposed).Skip(number - 1).FirstOrDefault();
            if (side == null) return;
            switch (action)
            {
                case "Show": Reveal(side); break;
                case "Hide":
                    if (side.IsPoppedOut) side.PopOut.WindowState = FormWindowState.Minimized;
                    else try { side.Pane.Visible = false; } catch (Exception ex) { Log("hide: " + ex.Message); }
                    break;
                case "PopOut": _current = side; if (!side.IsPoppedOut) Reveal(side); TogglePopOut(side); break;
                case "DockRight": _current = side; Dock(side, Microsoft.Office.Core.MsoCTPDockPosition.msoCTPDockPositionRight); break;
                case "DockLeft": _current = side; Dock(side, Microsoft.Office.Core.MsoCTPDockPosition.msoCTPDockPositionLeft); break;
                case "Close": Close(side); break;
            }
            RaiseChanged();
        }

        /// <summary>Shows side pane <paramref name="number"/> (as <see cref="PanesOfWindow"/> numbers them).</summary>
        public static void RevealPane(int number)
        {
            int window = Window();
            var side = All.Where(s => s.Window == window && !s.Closing && !s.Host.IsDisposed).Skip(number - 1).FirstOrDefault();
            if (side != null) Reveal(side);
        }

        /// <summary>Another side pane next to <paramref name="from"/> (same document window), or in the active window.</summary>
        static void OpenNewPane(SidePane from)
        {
            var side = CreateSidePane(from?.Window ?? Window());
            if (side == null) return;
            _current = side;
            var entries = Ribbon?.Entries(withIcons: false);
            var entry = entries?.FirstOrDefault(p => p.Id == from?.ActiveId) ?? entries?.FirstOrDefault(p => !p.IsAction);
            if (entry != null) OpenInto(side, entry);     // the ribbon's own onAction -> ShowView into the new side pane
            else Reveal(side);
        }

        /// <summary>Runs a ribbon entry's onAction with its ShowView aimed at <paramref name="side"/>.</summary>
        static void OpenInto(SidePane side, RibbonPanes.Entry entry)
        {
            var before = _target;
            _target = side;
            try { entry.Open(); } finally { _target = before; }
        }

        /// <summary>Pops the current side pane of the active window out into its own window, or back in.</summary>
        public static void TogglePopOut() { var side = CurrentFor(Window(), create: false); if (side != null) TogglePopOut(side); }

        /// <summary>The view shown in the current side pane of the active window, or null.</summary>
        public static Control CurrentView
        {
            get { var side = CurrentFor(Window(), create: false); return side?.ActiveId != null && side.Views.TryGetValue(side.ActiveId, out var v) ? v : null; }
        }

        /// <summary>The current side pane's pop-out window, or null when it is in the pane.</summary>
        public static Form CurrentPopOut { get { var side = CurrentFor(Window(), create: false); return side != null && side.IsPoppedOut ? side.PopOut : null; } }

        /// <summary>Shows the current side pane (pane or pop-out window); false if the active window has none.</summary>
        public static bool RevealCurrent() { var side = CurrentFor(Window(), create: false); if (side == null) return false; Reveal(side); return true; }

        /// <summary>
        /// Pops out the side pane holding <paramref name="view"/> (if it isn't already) and makes its window full
        /// screen - that side pane, not merely the current one, when a window has several.
        /// </summary>
        public static void PopOutFullScreen(Control view)
        {
            var side = All.FirstOrDefault(s => s.Views.ContainsValue(view)) ?? CurrentFor(Window(), create: false);
            if (side == null) return;
            if (side.Closing) return;
            if (!side.IsPoppedOut) PopOut(side);
            if (side.IsPoppedOut) side.PopOut.EnterFullScreen();       // it may have failed to pop out
        }

        /// <summary>Closes every side pane of the given document window for good (e.g. its document is closing).</summary>
        public static void CloseAllFor(int window)
        {
            foreach (var side in All.Where(s => s.Window == window).ToList()) Close(side);
        }

        static void Activate(SidePane side, string id)
        {
            if (side.ActiveId == id && side.Views[id].Visible) return;
            // Full screen belongs to the view that asked for it: another view gets the normal window back.
            if (side.ActiveId != id && side.IsPoppedOut) side.PopOut.LeaveFullScreen();
            side.ActiveId = id;
            side.Strip?.Repaint();                                     // the title first: the view swap can be heavy
            side.PopOut?.RefreshTitle();
            foreach (var kv in side.Views) kv.Value.Visible = kv.Key == id;
            Log("side pane shows " + id);
            RaiseChanged();
        }

        static void Reveal(SidePane side)
        {
            _current = side;
            if (side.IsPoppedOut)
            {
                // Popped out: bring the window forward instead of showing an empty pane.
                if (side.PopOut.WindowState == FormWindowState.Minimized) side.PopOut.WindowState = FormWindowState.Normal;
                side.PopOut.Activate();
                return;
            }
            try { side.Pane.Visible = true; } catch { }
        }

        static int Window() { try { return _activeWindow?.Invoke() ?? 0; } catch { return 0; } }

        static SidePane CurrentFor(int window, bool create)
        {
            All.RemoveAll(s => s.Host.IsDisposed);
            if (_current != null && _current.Window == window && !_current.Host.IsDisposed) return _current;
            // One the user can see, before a hidden one.
            var side = All.LastOrDefault(s => s.Window == window && (s.IsPoppedOut || IsShown(s))) ?? All.LastOrDefault(s => s.Window == window);
            if (side != null) return _current = side;
            return create ? _current = CreateSidePane(window) : null;
        }

        static bool IsShown(SidePane side) { try { return side.Pane.Visible; } catch { return false; } }

        /// <summary>The pop-out's place to remember; not its full-screen size.</summary>
        static void RememberBounds(PopOutWindow win)
        {
            try { if (!win.IsFullScreen) SavePopOutBounds(win.WindowState == FormWindowState.Normal ? win.Bounds : win.RestoreBounds); } catch { }
        }

        static SidePane CreateSidePane(int window)
        {
            if (_panes == null) { Log("SidePanes.Configure() was not called"); return null; }
            var watch = Stopwatch.StartNew();
            var host = new HostControl();
            CustomTaskPane pane;
            try { pane = _panes.Add(host, " "); }                   // blank: the title is ours (the selector)
            catch (Exception ex) { Log("could not create a side pane: " + ex.Message); host.Dispose(); return null; }
            Log("side pane: Office task pane added in " + watch.ElapsedMilliseconds + " ms"); watch.Restart();
            var side = new SidePane { Pane = pane, Host = host, Window = window };
            All.Add(side);
            try { PaneCreated(pane); } catch (Exception ex) { Log("PaneCreated: " + ex.Message); }
            Log("side pane: PaneCreated in " + watch.ElapsedMilliseconds + " ms");
            try { pane.Width = LoadPaneWidth() ?? DefaultWidth; } catch { }   // once, before it is first shown
            int savedWidth = 0;
            host.SizeChanged += (s, e) =>                                     // the user's drag: remember it
            {
                try
                {
                    var dock = pane.DockPosition;
                    if (!pane.Visible || (dock != Microsoft.Office.Core.MsoCTPDockPosition.msoCTPDockPositionLeft && dock != Microsoft.Office.Core.MsoCTPDockPosition.msoCTPDockPositionRight)) return;
                    int w = pane.Width;
                    if (w >= 150 && w != savedWidth) SavePaneWidth(savedWidth = w);   // not every layout pass, not a collapsing pane
                }
                catch { }
            };
            host.Views.Enter += (s, e) => MakeCurrent(side);                  // focus moved into this side pane
            AttachStrip(side);
            pane.VisibleChanged += (s, e) => RaiseChanged();
            Log("new side pane (" + All.Count(s => s.Window == window) + " in this window)");
            RaiseChanged();
            return side;
        }

        /// <summary>Closes a side pane for good: views flushed and disposed, pop-out closed, pane removed.</summary>
        static async void Close(SidePane side)
        {
            if (side.Closing) return;
            side.Closing = true;
            All.Remove(side);
            RaiseChanged();
            if (_current == side) _current = All.LastOrDefault(s => s.Window == side.Window);
            if (side.IsPoppedOut) { RememberBounds(side.PopOut); try { side.PopOut.Hide(); } catch { } }   // gone at once, not after the flush
            foreach (var v in side.Views.Values.ToList())
                try { if (!v.IsDisposed) await ViewClosing(v); } catch (Exception ex) { Log("ViewClosing: " + ex.Message); }
            if (side.IsPoppedOut)
            {
                side.PopOut.AllowClose = true;
                try { side.PopOut.Dispose(); } catch { }
            }
            side.Strip?.Dispose();
            try { _panes.Remove(side.Pane); } catch { }
            try { side.Host.Dispose(); } catch { }
            Log("side pane closed; " + All.Count + " left");
        }

        // ================= the selector's menu =================

        /// <param name="closed">Called when the menu closes (the opener drops its open look).</param>
        internal static void ShowMenu(SidePane side, Rectangle anchor, IntPtr owner, Color titleBack, bool rtl, float scale, Action closed = null)
        {
            if (side.Closing) { closed?.Invoke(); return; }
            var rows = new List<PaneMenu.Row>();
            foreach (var entry in Ribbon?.Entries() ?? new List<RibbonPanes.Entry>())
            {
                var e = entry;
                rows.Add(new PaneMenu.Row
                {
                    Text = e.Title, Image = e.Icon, DisposeImage = e.OwnsIcon, Current = e.Id == side.ActiveId, Tip = e.Tip, SuperTip = e.SuperTip,
                    Click = () => { if (e.Id == side.ActiveId || side.Closing) return; _current = side; OpenInto(side, e); },
                    // Open in this side pane: an X on hover closes just this view.
                    Close = side.Views.TryGetValue(e.Id, out var open) && !open.IsDisposed ? () => RemoveView(open) : (Action)null,
                });
            }
            try { var more = MoreRows(rtl); if (more != null) rows.AddRange(more); } catch (Exception ex) { Log("MoreRows: " + ex); }
            rows.Add(PaneMenu.Row.Separator);
            rows.Add(new PaneMenu.Row { Text = NewPaneText(rtl), Glyph = Fluent.NewPane, SuperTip = NewPaneSuperTip(rtl), Click = () => { if (!side.Closing) OpenNewPane(side); } });
            var dock = DockOf(side);
            rows.Add(new PaneMenu.Row { Text = DockRightText(rtl), Glyph = Fluent.DockRight, Current = !side.IsPoppedOut && dock == Microsoft.Office.Core.MsoCTPDockPosition.msoCTPDockPositionRight,
                Click = () => Dock(side, Microsoft.Office.Core.MsoCTPDockPosition.msoCTPDockPositionRight) });
            rows.Add(new PaneMenu.Row { Text = DockLeftText(rtl), Glyph = Fluent.DockLeft, Current = !side.IsPoppedOut && dock == Microsoft.Office.Core.MsoCTPDockPosition.msoCTPDockPositionLeft,
                Click = () => Dock(side, Microsoft.Office.Core.MsoCTPDockPosition.msoCTPDockPositionLeft) });
            PaneMenu.Show(MenuTitle(rtl), rows, anchor, owner, titleBack, rtl, scale, closed);
        }

        static Microsoft.Office.Core.MsoCTPDockPosition? DockOf(SidePane side)
        {
            try { return side.Pane.DockPosition; } catch { return null; }
        }

        /// <summary>Docks the side pane to a Word edge; popped out, it comes back in docked there.</summary>
        static void Dock(SidePane side, Microsoft.Office.Core.MsoCTPDockPosition where)
        {
            if (side.Closing) return;
            try
            {
                if (side.IsPoppedOut) PopIn(side);
                if (side.Pane.DockPosition != where) side.Pane.DockPosition = where;   // Office rebuilds the frame; the strip re-hooks
                Reveal(side);
            }
            catch (Exception ex) { Log("dock: " + ex.Message); }
        }

        // ================= pop-out =================

        static void TogglePopOut(SidePane side) { if (side.Closing) return; if (side.IsPoppedOut) PopIn(side); else PopOut(side); }

        static void PopOut(SidePane side)
        {
            if (side.Closing || side.IsPoppedOut) return;
            PopOutWindow win = null;
            var panel = side.Host.Views;
            try
            {
                win = new PopOutWindow(side);
                side.PopOut = win;
                // Owned by Word's frame (as the old pop-out). The pane's own top-level window first, read while the
                // pane is still shown: the document window handle can name an inner window, whose ownership doesn't
                // keep the pop-out above the frame.
                var frame = side.Host.IsHandleCreated ? Native.GetAncestor(side.Host.Handle, Native.GA_ROOT) : IntPtr.Zero;
                side.Host.Controls.Remove(panel);
                win.Content.Controls.Add(panel);
                Place(win, side);
                try { PopOutCreated(win); } catch (Exception ex) { Log("PopOutCreated: " + ex.Message); }
                try { side.Pane.Visible = false; } catch { }            // code hide: not the X
                win.SetOwner(frame != IntPtr.Zero && frame != side.Host.Handle ? frame : (IntPtr)side.Window);   // right before showing
                win.Show();
                win.Activate();                                       // hiding the pane handed activation back to Word
                Log("popped out " + side.ActiveId);
            }
            catch (Exception ex)
            {
                // Never leave the views stranded in a window that isn't there: back into the pane.
                Log("pop-out failed: " + ex.Message);
                side.PopOut = null;
                try { if (panel.Parent != side.Host) { panel.Parent?.Controls.Remove(panel); side.Host.Controls.Add(panel); } } catch { }
                try { if (win != null) { win.AllowClose = true; win.Dispose(); } } catch { }
                try { side.Pane.Visible = true; } catch { }
            }
        }

        internal static void PopIn(SidePane side)
        {
            var win = side.PopOut;
            if (win == null || win.IsDisposed || side.Closing) return;
            side.PopOut = null;
            RememberBounds(win);
            var panel = side.Host.Views;
            win.Content.Controls.Remove(panel);
            if (!side.Host.IsDisposed) side.Host.Controls.Add(panel);
            win.AllowClose = true;
            win.Close();
            win.Dispose();
            if (!side.Host.IsDisposed && side.Host.IsHandleCreated)
                side.Host.BeginInvoke((Action)(() => { try { if (!side.Closing) side.Pane.Visible = true; } catch { } }));
            else try { side.Pane.Visible = true; } catch { }
            Log("popped in " + side.ActiveId);
        }

        /// <summary>Remembered bounds if still on a screen, else centred on Word.</summary>
        static void Place(Form win, SidePane side)
        {
            var saved = LoadPopOutBounds();
            if (saved.HasValue && Screen.AllScreens.Any(sc => sc.WorkingArea.IntersectsWith(new Rectangle(saved.Value.X, saved.Value.Y, saved.Value.Width, 32))))
            { win.Bounds = saved.Value; return; }
            var area = Screen.FromHandle((IntPtr)side.Window).WorkingArea;
            int w = Math.Max(480, side.Pane.Width), h = Math.Min(850, area.Height - 40);
            win.Bounds = new Rectangle(area.X + (area.Width - w) / 2, area.Y + (area.Height - h) / 2, w, h);
        }

        // ================= title strip wiring =================

        static void AttachStrip(SidePane side)
        {
            try
            {
                var strip = new OfficeTitleStrip(side.Host);
                side.Strip = strip;
                strip.Current = () => (side.ActiveTitle, side.ActiveIcon);
                strip.RightToLeftUi = OfficeRightToLeft;
                strip.TipFor = part => part == 1 ? PopOutTip(strip.RightToLeft) : part == 3 ? HideTip(strip.RightToLeft) : part == 4 ? CloseTip(strip.RightToLeft) : SelectorTip(strip.RightToLeft);
                strip.SelectorClicked += () =>
                {
                    strip.SetMenuOpen(true);
                    ShowMenu(side, strip.SelectorScreenRect(), strip.OwnerWindow, strip.Background, strip.RightToLeft, strip.Scale, () => strip.SetMenuOpen(false));
                };
                strip.PopOutClicked += () => TogglePopOut(side);
                strip.HideClicked += () => { try { side.Pane.Visible = false; } catch { } };   // a hide: views kept
                strip.CloseClicked += () => { Log("X: closing side pane"); Close(side); };     // our X closes for real

                EventHandler onVisible = null;
                onVisible = (s, e) =>
                {
                    try
                    {
                        if (side.Closing) return;
                        if (side.Pane.Visible)
                        {
                            _current = side;
                            if (side.IsPoppedOut) { side.Host.BeginInvoke((Action)(() => PopIn(side))); return; }   // reopened while popped out
                            side.Host.BeginInvoke((Action)strip.Reattach);                                          // Office built a new frame
                            return;
                        }
                    }
                    catch (Exception ex) { Log("VisibleChanged: " + ex.Message); }
                };
                side.Pane.VisibleChanged += onVisible;
                side.Host.Disposed += (s, e) => strip.Dispose();
            }
            catch (Exception ex) { Log("title strip attach failed: " + ex.Message); }
        }
    }
}
