using System;
using System.Drawing;
using System.Windows.Forms;

namespace OfficePaneChrome
{
    /// <summary>
    /// The title bar of one custom task pane, ours: a control of our own placed as a child inside Office's title
    /// strip window (found by position: the first parent covering the area above our pane), covering the whole strip. It shows the selector (icon + title + chevron),
    /// a pop-out button, a hide button and our own X, which closes the side pane for real.
    ///
    ///   - Office's strip is set to clip its children, so Office's own painting (it repaints the strip on
    ///     activation, clicks and focus changes, without telling anyone) can never cover ours.
    ///   - Microsoft 365 shows the title in a window of its own inside the strip (NetUINativeHWNDHost), there before
    ///     ours and drawn by DirectComposition, above everything the ordinary windows paint. Where such a window lies
    ///     over the title, ours becomes a layered window (a layer of its own) and is kept in front (measured in every
    ///     Word: MsWordPatch FINDINGS.md, case 7); where there is none, nothing is changed.
    ///   - Nothing is read from Office's pixels: positions come from the strip's size, its DPI and Office's UI
    ///     direction (<see cref="RightToLeftUi"/>), with Office's own button metrics (32 dip boxes, the X's flush to the
    ///     pane's edge). Only the background colour is sampled once per strip.
    ///   - Our empty areas let the mouse through to Office's strip, so dragging the title still moves / undocks.
    ///
    /// Office destroys the strip window on hide and builds a new one on show (and on width changes): the control
    /// goes with it. Our own content's Layout / SizeChanged / Paint events call <see cref="Attach"/>, which puts a
    /// new one into the new strip: no timers, no waiting for Office's paint. Only an exception leaves the pane
    /// stock until its next show (<see cref="Reattach"/>).
    /// </summary>
    public sealed class OfficeTitleStrip : IDisposable
    {
        public event Action SelectorClicked, PopOutClicked, HideClicked, CloseClicked;
        /// <summary>What the selector shows.</summary>
        public Func<(string Title, Image Icon)> Current = () => (null, null);
        /// <summary>Tooltip of a part: 1 pop-out, 2 selector, 3 hide, 4 close; null = none.</summary>
        public Func<int, string> TipFor = _ => null;
        /// <summary>Office's UI reads right to left (its X then sits at the strip's left edge).</summary>
        public Func<bool> RightToLeftUi = () => false;

        public bool RightToLeft { get; private set; }
        public Color Background { get; private set; } = Color.FromArgb(230, 230, 230);
        public Color Ink { get; private set; } = Color.FromArgb(38, 38, 38);
        public float Scale { get; private set; } = 1f;
        public IntPtr OwnerWindow => _bar == IntPtr.Zero ? IntPtr.Zero : Native.GetAncestor(_bar, Native.GA_ROOT);

        // Office's task-pane title metrics (measured in Word 2016 to 365, at 100, 150 and 175%, in English and Hebrew): the
        // X's centre is 16 dip from the pane's edge, and 16 dip + 7 px below the strip's top (2024 retail: 0-2 px lower).
        const int BoxDip = 32, StepDip = 40, MarginDip = 6, FramePx = 7;

        readonly Control _content;
        readonly Native.SubclassProc _proc;
        IntPtr _bar, _workPane;
        TitleBar _control;
        Rectangle _placed;
        bool _failed, _disposed;

        public OfficeTitleStrip(Control paneContent)
        {
            _content = paneContent; _proc = BarProc;
            OfficeThemeWatcher.Changed += OnThemeChanged;                // our control covers the strip: it can't be re-read
            HookContent();
            Attach();
        }

        /// <summary>The Office theme changed: the strip takes the task pane's new colours, as the pane does.</summary>
        void OnThemeChanged()
        {
            if (_disposed || OfficeThemeWatcher.BackColor.IsEmpty) return;
            if (!OfficeThemeWatcher.KnowsPainted && _bar != IntPtr.Zero && IsWindow(_bar))
            {
                // A theme whose real colour isn't read yet: the watcher has only its table's guess (Dark Gray: #666666
                // where Office paints #525252). Step aside so Office paints its strip in the new theme, and rebuild
                // ours from that paint (BarProc samples it).
                var old = _control; _control = null;
                try { old?.Dispose(); } catch { }
                Native.InvalidateRect(_bar, IntPtr.Zero, true);
                return;
            }
            Background = OfficeThemeWatcher.BackColor;
            Ink = OfficeThemeWatcher.ForeColor;
            Repaint();
        }

        /// <summary>Redraw after what the selector shows changed.</summary>
        public void Repaint() { if (_control != null && !_control.IsDisposed) { _control.Relayout(); _control.Invalidate(); } }

        public Rectangle SelectorScreenRect() =>
            _control == null || _control.IsDisposed ? Rectangle.Empty : _control.RectangleToScreen(_control.Part(2));

        /// <summary>The selector shows its open (pressed) look while its menu is open; a press then closes the menu.</summary>
        public void SetMenuOpen(bool open) => _control?.SetMenuOpen(open);

        [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);

        string _lastWhy;

        /// <summary>
        /// Our own content's events drive everything: when it is laid out or painted, Office has built the pane's
        /// frame around it, so the strip exists. No timers, no waiting for Office's paint.
        /// </summary>
        void HookContent()
        {
            _content.HandleCreated += OnContentEvent;
            _content.Layout += OnContentLayout;
            _content.SizeChanged += OnContentEvent;
            _content.VisibleChanged += OnContentEvent;
            _content.Paint += OnContentPaint;
        }

        void UnhookContent()
        {
            _content.HandleCreated -= OnContentEvent;
            _content.Layout -= OnContentLayout;
            _content.SizeChanged -= OnContentEvent;
            _content.VisibleChanged -= OnContentEvent;
            _content.Paint -= OnContentPaint;
        }

        void OnContentEvent(object s, EventArgs e) => Attach();
        void OnContentLayout(object s, LayoutEventArgs e) => Attach();
        void OnContentPaint(object s, PaintEventArgs e) => Attach();

        /// <summary>
        /// Puts our title bar into the pane's current strip, if it isn't there already; if it is, only sees that it fits (cheap):
        /// Office sizes the strip before the pane inside it, so the strip's own size message still finds the pane's old width.
        /// </summary>
        public void Attach()
        {
            if (_failed || _disposed || _content.IsDisposed || !_content.IsHandleCreated || !_content.Visible) return;
            try
            {
                if (_bar != IntPtr.Zero && !IsWindow(_bar))
                {
                    // The strip died without our NCDESTROY reaching us: drop it, find the new one.
                    SidePanes.Log("title strip vanished 0x" + _bar.ToInt64().ToString("X"));
                    var dead = _control; _control = null;
                    try { dead?.Dispose(); } catch { }
                    _bar = _workPane = IntPtr.Zero;
                }
                if (_bar == IntPtr.Zero && !TryAttach()) return;
                // The real colour of this theme not read yet (first pane, or the theme just changed): read it from the
                // strip right after Office paints it (BarProc). The watcher's table colour is only a guess, and an
                // unpainted strip would give every pane a wrong colour.
                if ((_control == null || _control.IsDisposed) && OfficeThemeWatcher.KnowsPainted) Build();
                else if (_control == null) Native.InvalidateRect(_bar, IntPtr.Zero, false);
                else Place();
            }
            catch (Exception ex) { Fail(ex.Message); }
        }

        /// <summary>After the pane is shown again: a strip that failed before gets a new try.</summary>
        public void Reattach() { _failed = false; Attach(); }

        /// <summary>Our control, coloured from the Office theme (sampling the strip only when the theme isn't known yet).</summary>
        void Build()
        {
            var watch = System.Diagnostics.Stopwatch.StartNew();
            if (OfficeThemeWatcher.KnowsPainted && !OfficeThemeWatcher.BackColor.IsEmpty) { Background = OfficeThemeWatcher.BackColor; Ink = OfficeThemeWatcher.ForeColor; }
            else SampleColours(StripRect());
            _control = new TitleBar(this, _bar);
            _healPending = true;
            _placed = Rectangle.Empty; _covered = false;
            Place();
            if (_control == null) return;                                   // it failed, and said so
            SidePanes.Log("title strip built in " + watch.ElapsedMilliseconds + " ms, colour #" + (Background.ToArgb() & 0xFFFFFF).ToString("X6"));
        }

        /// <summary>Logs why the strip isn't attached yet, once per reason (the next layout looks again).</summary>
        void NotYet(string why) { if (why != _lastWhy) { _lastWhy = why; SidePanes.Log("title strip waiting: " + why); } }

        /// <summary>
        /// Finds the strip by position, not by Office's class names: walking up from our content, the strip is the
        /// first parent window that also covers the area just above the window below it (the title area); that window
        /// below is the pane's content area. The class names are only logged, as a check.
        /// </summary>
        bool TryAttach()
        {
            IntPtr bar = IntPtr.Zero, work = IntPtr.Zero;
            float scale = Math.Max(1, Native.GetDpiForWindow(_content.Handle)) / 96f;
            int probe = (int)Math.Round(8 * scale);                       // inside any title area (>= 16 dip tall)
            for (IntPtr child = _content.Handle, h = Native.GetParent(child); h != IntPtr.Zero; child = h, h = Native.GetParent(h))
            {
                Native.GetWindowRect(child, out var c);
                Native.GetWindowRect(h, out var p);
                int x = (c.Left + c.Right) / 2, y = c.Top - probe;
                // The strip's top lies within a title's height above the pane: a padded wrapper or a dock container
                // reaching far higher is not it.
                if (x >= p.Left && x < p.Right && y >= p.Top && y < p.Bottom && p.Top >= c.Top - (int)Math.Round(90 * scale)) { bar = h; work = child; break; }
            }
            if (bar == IntPtr.Zero) { NotYet("no parent above the pane"); return false; }
            if (Native.GetParent(bar) == IntPtr.Zero) { NotYet("only the top window covers the title area (" + Native.ClassName(bar) + ")"); return false; }

            _bar = bar; _workPane = work;
            Scale = Math.Max(1, Native.GetDpiForWindow(_bar)) / 96f;
            var s = StripRect();
            // Mid-layout or a very narrow pane: not final, the next layout looks again.
            if (s.Height < 16 * Scale || s.Width < 120 * Scale || s.Height > 90 * Scale)
            { _bar = _workPane = IntPtr.Zero; NotYet(s.Width < 120 * Scale ? "pane too narrow" : "strip height out of range"); return false; }

            RightToLeft = RightToLeftUi();
            if (!Native.SetWindowSubclass(_bar, _proc, (UIntPtr)1, IntPtr.Zero)) { _bar = _workPane = IntPtr.Zero; NotYet("subclass refused"); return false; }
            _lastWhy = null;
            // Office's painting of the strip must not cover our control: let the strip clip its children.
            long style = Native.GetWindowLongPtr(_bar, -16 /*GWL_STYLE*/).ToInt64();
            if ((style & 0x02000000 /*WS_CLIPCHILDREN*/) == 0) Native.SetWindowLongPtr(_bar, -16, (IntPtr)(style | 0x02000000));
            SidePanes.Log("title strip attached 0x" + _bar.ToInt64().ToString("X") + " (" + Native.ClassName(_bar) + " over " + Native.ClassName(_workPane) + ")");
            return true;
        }

        /// <summary>
        /// The strip's background, right after Office painted it, before our control covers it, and an ink to match: its blank
        /// middle; where a title window of Office's own lies over that (Microsoft 365), the strip's edges beside it, because
        /// under that window stands an older colour that Office does not paint again (read #262626 where Black is #181818).
        /// </summary>
        void SampleColours(Rectangle s)
        {
            bool real;
            var dc = Native.GetDC(_bar);
            try
            {
                // Several points along the strip's blank middle row (inside the strip, not at its top edge); the most
                // common wins, so a fading hover or a passing title glyph can't set the colour.
                var counts = new System.Collections.Generic.Dictionary<int, int>();
                int y = s.Y + s.Height / 2, best = -1, bestCount = 0;
                for (int i = 3; i <= 7; i++)
                {
                    int c = (int)Native.GetPixel(dc, s.X + s.Width * i / 10, y);
                    if (c == -1) continue;                                   // CLR_INVALID: off screen
                    counts.TryGetValue(c, out var n); counts[c] = ++n;
                    if (n > bestCount) { bestCount = n; best = c; }
                }
                real = best != -1;
                if (OfficesTitle(s, out _) != IntPtr.Zero)
                {
                    int edge = EdgeColour(s, dc);
                    real = edge != -1;                                      // no edges to read: the old colour serves this pane only, until Heal
                    if (real) best = edge;
                }
                if (best != -1) Background = ColorTranslator.FromWin32(best);
            }
            finally { Native.ReleaseDC(_bar, dc); }
            Ink = Fluent.IsDark(Background) ? Color.FromArgb(0xF0, 0xF0, 0xF0) : Color.FromArgb(0x26, 0x26, 0x26);
            // The colour Office really painted for this theme: every pane takes it (OfficeThemeWatcher).
            if (real && OfficeThemeWatcher.Painted(Background) && _content.IsHandleCreated)
                _content.BeginInvoke((Action)OfficeThemeWatcher.Refresh);
        }

        /// <summary>
        /// After every paint of Office's strip: its frame edges beside our control (left and right, never covered)
        /// show the colour Office paints right now. A colour read mid-fade, or a theme switch, heals here.
        /// </summary>
        bool _healPending;

        void Heal()
        {
            if (!_healPending || _control == null) return;                  // once per build: GetPixel is costly on every paint
            int edge;
            var dc = Native.GetDC(_bar);
            try { edge = EdgeColour(StripRect(), dc); }
            finally { Native.ReleaseDC(_bar, dc); }
            if (edge == -1) return;                                         // the next paint looks again
            _healPending = false;
            var c = ColorTranslator.FromWin32(edge);
            if (c.ToArgb() == Background.ToArgb()) return;
            SidePanes.Log("title strip colour healed #" + (Background.ToArgb() & 0xFFFFFF).ToString("X6") + " -> #" + (c.ToArgb() & 0xFFFFFF).ToString("X6"));
            Background = c;
            Ink = Fluent.IsDark(c) ? Color.FromArgb(0xF0, 0xF0, 0xF0) : Color.FromArgb(0x26, 0x26, 0x26);
            Repaint();                                                      // this pane only: never fed to the shared theme
        }

        /// <summary>The colour of the strip's frame edges beside the title area; -1: no edges, off screen, or the two sides disagree.</summary>
        int EdgeColour(Rectangle s, IntPtr dc)
        {
            Native.GetWindowRect(_bar, out var b);
            int rightGap = (b.Right - b.Left) - s.Right, y = s.Y + s.Height / 2;
            if (s.X < 2 || rightGap < 2) return -1;
            int l = (int)Native.GetPixel(dc, s.X / 2, y);
            return l == (int)Native.GetPixel(dc, s.Right + rightGap / 2, y) ? l : -1;
        }

        void Place()
        {
            if (_control == null || _control.IsDisposed || !_control.IsHandleCreated || _bar == IntPtr.Zero) return;
            var s = StripRect();
            float scale = Math.Max(1, Native.GetDpiForWindow(_bar)) / 96f;   // the screen's scale may change while the pane is open
            var title = OfficesTitle(s, out bool above);
            if (title != IntPtr.Zero && !_control.Layered)
            {
                if (!_control.GiveLayer(out int error)) { Fail("no layer of its own over Office's title window (error " + error + ")"); return; }
                SidePanes.Log("title strip over Office's own title window (" + Native.ClassName(title) + "): in front, on a layer of its own");
            }
            if (!above) _covered = false;
            if (s == _placed && scale == Scale && (!above || _covered)) return;   // Office sends many moves; only a real change matters
            _placed = s; Scale = scale;
            Native.SetWindowPos(_control.Handle, IntPtr.Zero /*HWND_TOP*/, s.X, s.Y, s.Width, s.Height, 0x0010u | (above ? 0u : 0x0004u) /*NOACTIVATE, NOZORDER*/);
            _control.Relayout();
            _control.Invalidate();
            if (!above) return;
            OfficesTitle(s, out bool still);
            if (still && !_covered) SidePanes.Log("title strip is covered: " + Native.ClassName(title) + " stays in front of it");
            _covered = still;
        }

        bool _covered;                                                  // moving to the front did not help: not tried again until something changes

        bool IsOurs(IntPtr h) => _control != null && _control.IsHandleCreated && h == _control.Handle;

        /// <summary>
        /// Office's own window over the title area (Microsoft 365), found by where it lies, not by its class; zero in the Words
        /// that paint the title on the strip itself. <paramref name="above"/>: it is in front of ours.
        /// </summary>
        IntPtr OfficesTitle(Rectangle s, out bool above)
        {
            above = true;                                               // the walk goes from the front to the back
            for (var h = Native.GetWindow(_bar, 5 /*GW_CHILD*/); h != IntPtr.Zero; h = Native.GetWindow(h, 2 /*GW_HWNDNEXT*/))
            {
                if (IsOurs(h)) { above = false; continue; }
                // Its own visible bit: the frame around it may still be hidden while Office builds the pane.
                if (h == _workPane || (Native.GetWindowLongPtr(h, -16 /*GWL_STYLE*/).ToInt64() & 0x10000000 /*WS_VISIBLE*/) == 0) continue;
                Native.GetWindowRect(h, out var r);
                if (r.Right <= r.Left || r.Bottom <= r.Top) continue;
                var middle = new Native.POINT { X = (r.Left + r.Right) / 2, Y = (r.Top + r.Bottom) / 2 };
                Native.ScreenToClient(_bar, ref middle);
                if (s.Contains(middle.X, middle.Y)) return h;          // not always as wide as the pane: docked at the top it is not
            }
            above = false;
            return IntPtr.Zero;
        }

        IntPtr BarProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam, UIntPtr id, IntPtr data)
        {
            if (msg == Native.WM_NCDESTROY)
            {
                // Office rebuilds the strip on hide/show and on its own (e.g. width changes): our control's window went
                // with it; release the control (and its tooltip) too.
                Native.RemoveWindowSubclass(hWnd, _proc, id);
                SidePanes.Log("title strip destroyed 0x" + hWnd.ToInt64().ToString("X"));
                var dead = _control; _control = null;
                try { dead?.Dispose(); } catch { }
                _bar = _workPane = IntPtr.Zero;
                if (!_disposed && !_content.IsDisposed && _content.IsHandleCreated) _content.BeginInvoke((Action)Attach);
                return Native.DefSubclassProc(hWnd, msg, wParam, lParam);
            }
            var result = Native.DefSubclassProc(hWnd, msg, wParam, lParam);
            try   // never into Office's own window proc
            {
                if (msg == Native.WM_PAINT && _control == null && !_failed && !_disposed && _bar != IntPtr.Zero) Build();   // Office just painted: safe to sample
                else if (msg == Native.WM_PAINT && _control != null && !_disposed && _bar != IntPtr.Zero)
                {
                    Place();                                            // Office moves its title window from strip to strip, and tells the strip nothing
                    Heal();
                }
                else if (msg == Native.WM_SIZE || msg == 0x0047 /*WM_WINDOWPOSCHANGED*/) Place();
                else if (msg == 0x0210 /*WM_PARENTNOTIFY*/ && ((long)wParam & 0xFFFF) == 1 /*WM_CREATE*/ && _control != null && !IsOurs(lParam) && Native.GetParent(lParam) == _bar && _content.IsHandleCreated)
                    _content.BeginInvoke((Action)Attach);               // Office made a window in the strip: is it its title?
            }
            catch (Exception ex) { Fail(ex.Message); }
            return result;
        }

        /// <summary>
        /// The title area in the strip window's coordinates: above Office's content area (the window holding our pane) and exactly as
        /// wide as it - the pane frame's own borders at the sides stay Office's (measured: 8 px each side at 150%).
        /// </summary>
        Rectangle StripRect()
        {
            Native.GetWindowRect(_workPane, out var work);
            var topLeft = new Native.POINT { X = work.Left, Y = work.Top };
            var topRight = new Native.POINT { X = work.Right, Y = work.Top };
            Native.ScreenToClient(_bar, ref topLeft); Native.ScreenToClient(_bar, ref topRight);
            int left = Math.Min(topLeft.X, topRight.X), right = Math.Max(topLeft.X, topRight.X);
            // The frame's top border is taken to be as thick as its side border: Office's frame line (and any corner
            // rounding) stays outside ours.
            int top = Math.Min(left, topLeft.Y / 4);
            return new Rectangle(left, top, Math.Max(0, right - left), Math.Max(0, topLeft.Y - top));
        }

        /// <summary>
        /// Runs a click's action after this message returns: it may hide or close the pane, and Office then destroys
        /// the strip - with our control in it - which must not happen inside the control's own click handling.
        /// </summary>
        void Run(Action action)
        {
            if (_disposed || _content.IsDisposed || !_content.IsHandleCreated) return;   // the pane is going away
            _content.BeginInvoke((Action)(() =>
            {
                if (_disposed) return;
                try { action?.Invoke(); } catch (Exception ex) { SidePanes.Log("title click: " + ex.Message); }
            }));
        }

        void Fail(string why)
        {
            if (_failed) return;
            _failed = true;
            SidePanes.Log("title bar not shown, stock pane: " + why);
            Remove();
        }

        void Remove()
        {
            var control = _control; _control = null;
            if (control != null && !control.IsDisposed) try { control.Dispose(); } catch { }
            if (_bar != IntPtr.Zero) { Native.RemoveWindowSubclass(_bar, _proc, (UIntPtr)1); Native.InvalidateRect(_bar, IntPtr.Zero, true); }
            _bar = _workPane = IntPtr.Zero;
        }

        public void Dispose() { if (!_disposed) { _disposed = true; OfficeThemeWatcher.Changed -= OnThemeChanged; UnhookContent(); Remove(); } }


        // ================= our title bar =================

        /// <summary>The control covering Office's strip: draws our parts, handles their mouse, lets the rest through.</summary>
        sealed class TitleBar : Control
        {
            readonly OfficeTitleStrip _o;
            readonly IntPtr _parent;
            readonly ChromeToolTip _tip = new ChromeToolTip();
            Rectangle _close, _popOut, _hide, _selector;
            int _hover, _pressed;                                // parts: 0 none, 1 pop-out, 2 selector, 3 hide, 4 close
            bool _armed, _menuOpen;
            int _menuClosedAt = Environment.TickCount - 100000;

            public TitleBar(OfficeTitleStrip owner, IntPtr parent)
            {
                _o = owner; _parent = parent;
                SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
                CreateControl();
            }

            protected override CreateParams CreateParams
            {
                get
                {
                    var cp = base.CreateParams;
                    cp.Parent = _parent;                             // a child of Office's strip window
                    cp.Style |= 0x40000000 /*WS_CHILD*/ | 0x10000000 /*WS_VISIBLE*/ | 0x04000000 /*WS_CLIPSIBLINGS*/;
                    return cp;
                }
            }

            [System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true)] static extern bool SetLayeredWindowAttributes(IntPtr h, int key, byte alpha, int flags);

            public bool Layered { get; private set; }

            /// <summary>Makes this a layered window, fully opaque: Windows then lays it over what lies behind it, composed windows too.</summary>
            public bool GiveLayer(out int error)
            {
                Native.SetWindowLongPtr(Handle, -20 /*GWL_EXSTYLE*/, (IntPtr)(Native.GetWindowLongPtr(Handle, -20).ToInt64() | 0x00080000 /*WS_EX_LAYERED*/));
                Layered = SetLayeredWindowAttributes(Handle, 0, 255, 2 /*LWA_ALPHA*/);   // refused if the style was not taken
                error = Layered ? 0 : System.Runtime.InteropServices.Marshal.GetLastWin32Error();
                return Layered;
            }

            protected override void OnHandleDestroyed(EventArgs e) { Layered = false; base.OnHandleDestroyed(e); }

            protected override void Dispose(bool disposing) { if (disposing) _tip.Dispose(); base.Dispose(disposing); }

            public Rectangle Part(int part) => part == 1 ? _popOut : part == 2 ? _selector : part == 3 ? _hide : part == 4 ? _close : Rectangle.Empty;

            int HitTest(Point p) => _close.Contains(p) ? 4 : _popOut.Contains(p) ? 1 : _hide.Contains(p) ? 3 : _selector.Contains(p) ? 2 : 0;

            /// <summary>From the strip's size and Office's metrics: X at the reading-start edge, then pop-out and hide, selector at the far side.</summary>
            public void Relayout()
            {
                float s = _o.Scale; int w = ClientSize.Width, h = ClientSize.Height;
                int box = (int)Math.Round(BoxDip * s), tall = Math.Min(h, box), step = (int)Math.Round(StepDip * s), margin = (int)Math.Round(MarginDip * s);
                int top = h - tall;                                       // a low strip (365) makes the boxes lower, not narrower: the X keeps its place
                bool rtl = _o.RightToLeft;
                Rectangle At(int i) => rtl ? new Rectangle(i * step, top, box, tall) : new Rectangle(w - box - i * step, top, box, tall);
                _close = At(0); _popOut = At(1); _hide = At(2);
                var cur = _o.Current();
                // As wide as what it shows; on a narrow pane it gives way to one button's width, kept free beside hide to drag the pane by.
                int want = Fluent.SelectorWidth(cur.Title, cur.Icon, s);
                _selector = rtl
                    ? Rectangle.FromLTRB(Math.Max(_hide.Right + box, w - margin - want), top, w - margin, h)
                    : Rectangle.FromLTRB(margin, top, Math.Min(_hide.Left - box, margin + want), h);
                if (_selector.Width < box) _selector = Rectangle.Empty;
            }

            // ---- painting ----

            /// <summary>0 normal, 1 hover, 2 pressed (held down on it, or the selector while its menu is open).</summary>
            int StateOf(int part) =>
                (part == 2 && _menuOpen) || (_pressed == part && _armed) ? 2 : _pressed == 0 && _hover == part ? 1 : 0;

            protected override void OnPaint(PaintEventArgs e)
            {
                var g = e.Graphics; var back = _o.Background; var ink = _o.Ink; float s = _o.Scale;
                using (var b = new SolidBrush(back)) g.FillRectangle(b, ClientRectangle);
                int line = FramePx + (int)Math.Round(BoxDip / 2 * s) - Top;       // the centre line of Office's X
                void Button(int part, Rectangle r, char glyph, float px)
                {
                    if (r.IsEmpty) return;
                    int state = StateOf(part);
                    if (state != 0) using (var b = new SolidBrush(state == 2 ? Fluent.Blend(back, ink, 0.18) : Fluent.Hover(back, ink))) g.FillRectangle(b, r);
                    Fluent.Glyph(g, glyph, new Rectangle(r.Left, line - r.Width / 2, r.Width, r.Width), ink, px);
                }
                Button(4, _close, Fluent.Close, (float)Math.Round(10 * s));
                Button(1, _popOut, Fluent.PopOut, (float)Math.Round(13 * s));
                Button(3, _hide, Fluent.HidePane, (float)Math.Round(13 * s));
                if (!_selector.IsEmpty)
                {
                    int state = StateOf(2);
                    if (state != 0) using (var b = new SolidBrush(state == 2 ? Fluent.Blend(back, ink, 0.18) : Fluent.Hover(back, ink))) g.FillRectangle(b, _selector);
                    var cur = _o.Current();
                    // Its real position, no transform: the title text (GDI TextRenderer) ignores Graphics transforms.
                    Fluent.PaintSelector(g, _selector, cur.Title, cur.Icon, ink, _o.RightToLeft, s, line);
                }
            }

            // ---- mouse ----

            protected override void WndProc(ref Message m)
            {
                // Empty areas are Office's: dragging the title still moves / undocks the pane.
                if (m.Msg == 0x0084 /*WM_NCHITTEST*/ && HitTest(PointToClient(Native.PointFromLParam(m.LParam))) == 0) { m.Result = (IntPtr)(-1) /*HTTRANSPARENT*/; return; }
                base.WndProc(ref m);
            }

            protected override void OnMouseMove(MouseEventArgs e)
            {
                base.OnMouseMove(e);
                int over = HitTest(e.Location);
                if (_pressed != 0) { bool armed = over == _pressed; if (armed != _armed) { _armed = armed; Invalidate(); } return; }
                SetHover(Native.FromTouchOrPen() ? 0 : over);                  // touch has no hover
            }

            protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); if (_pressed == 0) SetHover(0); }

            protected override void OnMouseDown(MouseEventArgs e)
            {
                base.OnMouseDown(e);
                _tip.Reset();
                if (e.Button != MouseButtons.Left) return;
                int hit = HitTest(e.Location);
                if (hit == 0) return;
                if (hit == 2)
                {
                    // A dropdown opens on press (as Office's). Pressed while its menu is open, or in the same click
                    // that just closed it: that click closes it, it doesn't reopen it.
                    if (!_menuOpen && unchecked(Environment.TickCount - _menuClosedAt) > 300) _o.Run(_o.SelectorClicked);
                    return;
                }
                // Buttons act on release inside them, with a pressed look while held; dragging off cancels.
                _pressed = hit; _armed = true; Invalidate();
            }

            protected override void OnMouseUp(MouseEventArgs e)
            {
                base.OnMouseUp(e);
                if (e.Button != MouseButtons.Left || _pressed == 0) return;
                int was = _pressed; bool fire = HitTest(e.Location) == was;
                _pressed = 0; _armed = false; SetHover(0); Invalidate();
                if (fire) _o.Run(was == 1 ? _o.PopOutClicked : was == 3 ? _o.HideClicked : _o.CloseClicked);
            }

            protected override void OnMouseCaptureChanged(EventArgs e)
            {
                base.OnMouseCaptureChanged(e);
                // A press lost to another window (not our own release, which already cleared it): cancel.
                if (_pressed != 0 && !Capture && MouseButtons != MouseButtons.Left) { _pressed = 0; _armed = false; Invalidate(); }
            }

            public void SetMenuOpen(bool open)
            {
                _menuOpen = open;
                if (!open) _menuClosedAt = Environment.TickCount;
                _hover = 0; _tip.Reset();
                Invalidate();
            }

            void SetHover(int which)
            {
                if (which == _hover) return;
                _hover = which;
                Invalidate();
                string text = which == 0 || (which == 2 && _menuOpen) ? null : _o.TipFor(which);
                if (text == null) { _tip.Request(null, null, Rectangle.Empty, 0, _o.Background, _o.Ink, _o.RightToLeft, _o.Scale); return; }
                var screen = RectangleToScreen(Part(which));
                _tip.Request(which, text, screen, screen.Bottom + (int)Math.Round(4 * _o.Scale), _o.Background, _o.Ink, _o.RightToLeft, _o.Scale);
            }
        }
    }
}
