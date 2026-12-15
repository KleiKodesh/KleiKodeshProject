using System;
using System.Drawing;
using System.Windows.Forms;

namespace KitveiHakodeshLib.AppWindow
{
    /// <summary>
    /// Page-drawn strip (the VS Code / Electron titleBarOverlay model): the hosted page draws the
    /// tabs and the whole title bar, the window keeps only its caption buttons. The content fills
    /// the whole client area; the caption buttons' corner and a thin top resize band are cut out
    /// of every child control's window region, so there the window itself is under the mouse:
    /// its own hit test answers HTMAXBUTTON (the Snap Layouts flyout), HTCLOSE, HTTOP and so on.
    /// </summary>
    public partial class FluentChromeTabsForm
    {
        /// <summary>The strip's background color (the theme's), for a host painting the strip row before its page draws.</summary>
        public Color StripBackColor => _palette.Strip;

        /// <summary>The page strip's height in device pixels (the page draws it 36 CSS px tall).</summary>
        public int PageStripHeightPx => Math.Max(
            (int)Math.Round(36 * (IsHandleCreated ? DeviceDpi : 96) / 96.0 * _pageZoom), CaptionButtonHeightPx);

        /// <summary>True while the title bar is shown (not fullscreen).</summary>
        private bool PageStripActive
        {
            get { return _stripVisible; }
        }

        /// <summary>The caption buttons' corner (client pixels), empty in full screen.</summary>
        public Rectangle CaptionButtonsBounds
        {
            get
            {
                if (!PageStripActive) return Rectangle.Empty;
                int left = CaptionButtonsLeftPx;
                return new Rectangle(left, 0, Math.Max(0, ClientSize.Width - left), CaptionButtonHeightPx);
            }
        }

        /// <summary>Raised when <see cref="CaptionButtonsBounds" /> may have changed (size, DPI, page zoom, compact caption, maximize).</summary>
        public event EventHandler CaptionButtonsBoundsChanged;

        private Rectangle _lastCaptionBounds;
        // What each child's current window region was made for (UpdateContentRegions).
        private readonly System.Collections.Generic.Dictionary<Control, string> _regionKeys =
            new System.Collections.Generic.Dictionary<Control, string>();
        private bool _lastZoomed;

        // Thin band along the top edge kept for the window (HTTOP resize) while not maximized.
        // Smaller than the system resize border so the page's tabs (4px below the top) stay whole.
        private int TopResizeBandPx
        {
            get
            {
                if (!IsHandleCreated) return 0;
                // Maximized: still 1px. Without any top band the region cut left a black column
                // at the caption corner (WebView2 at 150%); the form paints this row strip-coloured.
                if (NativeMethods.IsZoomed(Handle)) return 1;
                return Math.Min(ResizeBorderHeight(), Math.Min(Dpi(4), StripPx(4)));
            }
        }

        /// <summary>
        /// Cuts the caption corner and the top resize band out of every child control's window
        /// region (children of those controls are clipped with them, the WebView2 included).
        /// Clears the regions in full screen.
        /// </summary>
        private void UpdateContentRegions()
        {
            if (!IsHandleCreated) return;

            Rectangle caption = CaptionButtonsBounds;
            int band = PageStripActive ? TopResizeBandPx : 0;

            foreach (Control child in Controls)
            {
                Region old = child.Region;
                if (!PageStripActive || child.Width <= 0 || child.Height <= 0)
                {
                    if (old != null) { child.Region = null; old.Dispose(); }
                    _regionKeys.Remove(child);
                    continue;
                }

                // A new window region repaints the whole child (an animating splash in it then
                // briefly shows a stale frame under the new one): set it only when it changes.
                string key = child.Width + "x" + child.Height + "@" + child.Left + "," + child.Top
                    + "|" + caption + "|" + band + "|" + IsMirrored;
                if (old != null && _regionKeys.TryGetValue(child, out string last) && last == key) continue;
                _regionKeys[child] = key;

                Region region = new Region(new Rectangle(0, 0, child.Width, child.Height));
                Rectangle cut = caption;
                cut.Offset(-child.Left, -child.Top);
                // A window region is never mirrored: in a mirrored (right-to-left) window the
                // caption corner, logically at the right, is physically at the left of the child.
                if (IsMirrored) cut.X = child.Width - cut.Right;
                region.Exclude(cut);
                if (band > child.Top) region.Exclude(new Rectangle(0, 0, child.Width, band - child.Top));
                child.Region = region;
                old?.Dispose();
            }

            bool zoomed = NativeMethods.IsZoomed(Handle);
            if (caption != _lastCaptionBounds || zoomed != _lastZoomed)
            {
                _lastCaptionBounds = caption;
                _lastZoomed = zoomed;
                CaptionButtonsBoundsChanged?.Invoke(this, EventArgs.Empty);
            }
        }

        /// <summary>Paints the caption corner and the top band (the page draws the rest).</summary>
        private void PaintPageStrip(Graphics g)
        {
            using (SolidBrush content = new SolidBrush(_palette.TabActive))
            {
                g.FillRectangle(content, 0, 0, ClientSize.Width, ClientSize.Height);
            }

            using (SolidBrush strip = new SolidBrush(_palette.Strip))
            {
                g.FillRectangle(strip, CaptionButtonsBounds);
                int band = TopResizeBandPx;
                if (band > 0) g.FillRectangle(strip, 0, 0, ClientSize.Width, band);
            }

            DrawCaptionButton(g, NativeMethods.HTHELP);
            DrawCaptionButton(g, NativeMethods.HTMINBUTTON);
            DrawCaptionButton(g, NativeMethods.HTMAXBUTTON);
            DrawCaptionButton(g, NativeMethods.HTCLOSE);
        }

        // ── A tab dragged out of the page's strip ───────────────────────────────────
        //
        // The page tracks the drag on its own strip; once the tab leaves it, the page reports
        // each step here and this raises TabDragOutside,
        // so ScreenDocking floats the tab and places it on release (Cursor.Position is the point).

        /// <summary>
        /// A tab being dragged outside the page's strip: it left the strip, moved, came back, was
        /// dropped somewhere, or the drag was given up. ScreenDocking decides where it goes.
        /// </summary>
        public event EventHandler<FluentTabDragOutsideEventArgs> TabDragOutside;

        /// <summary>Raises <see cref="TabDragOutside" /> for a page-strip drag of <paramref name="tab" />.</summary>
        public void RaisePageTabDrag(FluentTab tab, FluentTabDragPhase phase)
        {
            if (tab == null || IsDisposed) return;
            TabDragOutside?.Invoke(this, new FluentTabDragOutsideEventArgs(tab, Cursor.Position, phase));
        }

        private double[] _pageTabMidpoints;
        private bool _pageStripRtl;

        /// <summary>
        /// The page strip's tab midpoints, in strip order, as device pixels from the client area's
        /// left edge (never mirrored); <paramref name="rtl" /> when the strip runs right to left.
        /// A tab dropped here takes the place these give (DropIndexAtScreenPoint).
        /// </summary>
        public void SetPageTabMidpoints(double[] midpointsPx, bool rtl)
        {
            _pageTabMidpoints = midpointsPx;
            _pageStripRtl = rtl;
        }

        /// <summary>Where a tab dropped at <paramref name="screenPoint" /> lands on the page strip, or -1 when the page has not reported its tabs.</summary>
        public int DropIndexAtScreenPoint(Point screenPoint)
        {
            if (!PageStripActive || _pageTabMidpoints == null) return -1;
            int x = screenPoint.X - RectangleToScreen(ClientRectangle).Left;
            int passed = 0;
            foreach (double mid in _pageTabMidpoints)
                if (_pageStripRtl ? x < mid : x > mid) passed++;
            return passed;
        }

        protected override void OnControlAdded(ControlEventArgs e)
        {
            base.OnControlAdded(e);
            e.Control.SizeChanged += OnChildSizeChanged;
            UpdateContentRegions();
        }

        protected override void OnControlRemoved(ControlEventArgs e)
        {
            e.Control.SizeChanged -= OnChildSizeChanged;
            _regionKeys.Remove(e.Control);
            Region old = e.Control.Region;
            if (old != null) { e.Control.Region = null; old.Dispose(); }
            base.OnControlRemoved(e);
        }

        private void OnChildSizeChanged(object sender, EventArgs e)
        {
            UpdateContentRegions();
        }
    }
}
