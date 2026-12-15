using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Native = OfficePaneChrome.Native;

namespace KitveiHakodeshLib.AppWindow
{
    // The docking guide: while a tab or a window is dragged over one of our windows, that
    // window is grayed out and a cross of buttons floats in its center, showing where the drop can
    // go - left, right, above, below, or (the middle) into its tabs. Over one of its buttons the drop goes there; the edge zones stay as they are.
    public static partial class ScreenDocking
    {
        private static DockGuide _dockGuide;
        private static GuideShade _guideShade;

        /// <summary>
        /// Shows the guide over a window (null: hides it), with only the buttons whose drop is possible.
        /// Returns the button under the cursor, or null.
        /// </summary>
        private static GuideSpot? UpdateDockGuide(Form source, Form under, Point cursor)
        {
            if (under == null) { HideDockGuide(); return null; }
            var spots = new List<GuideSpot>();
            // A window's only tab has nothing to be beside on its own window.
            if (under != source || TabCountOf(source) > 1)
                foreach (DropSide side in new[] { DropSide.Left, DropSide.Right, DropSide.Top, DropSide.Bottom })
                    if (DockBesidePreview(under, side, MovingWindow(source)).HasValue) spots.Add((GuideSpot)side);
            // Only a window with a tab strip takes tabs in (a tool window has none).
            if (under != source && under is FluentChromeTabsForm) spots.Add(GuideSpot.Into);

            Rectangle visible = VisibleBounds(under);
            int size = DockGuide.SizeFor(under.DeviceDpi);
            if (spots.Count == 0 || visible.Width < size * 3 / 2 || visible.Height < size * 3 / 2) { HideDockGuide(); return null; }

            if (_dockGuide == null || _dockGuide.IsDisposed) _dockGuide = new DockGuide();
            _dockGuide.Set(under.DeviceDpi, spots);
            var bounds = new Rectangle(visible.Left + (visible.Width - size) / 2, visible.Top + (visible.Height - size) / 2, size, size);
            if (_dockGuide.Bounds != bounds) _dockGuide.Bounds = bounds;
            ShowGuideShade(under, visible);
            if (!_dockGuide.Visible) _dockGuide.Show();
            return _dockGuide.SpotAt(cursor);
        }

        // The button of the place highlighted now lights up, whether the cursor is on it or in that
        // place's edge zone (or the middle): the guide and the preview always say the same.
        private static void HighlightDockGuide(DropKind kind, DropSide side)
        {
            if (_dockGuide == null || _dockGuide.IsDisposed || !_dockGuide.Visible) return;
            _dockGuide.SetHot(kind == DropKind.IntoWindow ? GuideSpot.Into : kind == DropKind.BesideWindow ? (GuideSpot?)side : null);
            _dockGuide.Draw();
        }

        /// <summary>The guide's answer as a drop target; false when the cursor is on none of its buttons.</summary>
        private static bool TryDockGuideTarget(Form source, Form under, Point cursor)
        {
            GuideSpot? spot = UpdateDockGuide(source, under, cursor);
            if (!spot.HasValue) return false;
            if (spot.Value == GuideSpot.Into) SetDropTarget(DropKind.IntoWindow, under, DropSide.Left, Rectangle.Empty, keepGuide: true);
            else SetDropTarget(DropKind.BesideWindow, under, (DropSide)spot.Value, Rectangle.Empty, keepGuide: true, moving: MovingWindow(source));
            return true;
        }

        private static void HideDockGuide()
        {
            if (_dockGuide != null && !_dockGuide.IsDisposed && _dockGuide.Visible) _dockGuide.Hide();
            if (_guideShade != null && !_guideShade.IsDisposed && _guideShade.Visible) _guideShade.Hide();
        }

        // The shade lies directly above the window it grays, so what is dragged over it stays clear.
        private static void ShowGuideShade(Form under, Rectangle visible)
        {
            const uint GW_HWNDPREV = 3, SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOACTIVATE = 0x10;
            if (_guideShade == null || _guideShade.IsDisposed) _guideShade = new GuideShade();
            if (_guideShade.Bounds != visible) _guideShade.Bounds = visible;
            if (!_guideShade.Visible) _guideShade.Show();
            IntPtr above = GetWindow(under.Handle, GW_HWNDPREV);
            if (above == _guideShade.Handle) return;
            // Under a topmost window (or none): the top of the ordinary ones.
            if (above != IntPtr.Zero && (NativeMethods.GetWindowLongInt(above, NativeMethods.GWL_EXSTYLE_INDEX) & WS_EX_TOPMOST) != 0) above = IntPtr.Zero;
            SetWindowPos(_guideShade.Handle, above, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
        }

        private const int WS_EX_TOPMOST = 0x8;

        /// <summary>The see-through gray over the window the guide is for. Never takes focus or clicks.</summary>
        private sealed class GuideShade : Form
        {
            public GuideShade()
            {
                FormBorderStyle = FormBorderStyle.None;
                ShowInTaskbar = false;
                StartPosition = FormStartPosition.Manual;
                BackColor = Color.FromArgb(40, 40, 40);
                Opacity = 0.45;
            }

            protected override bool ShowWithoutActivation => true;

            protected override CreateParams CreateParams
            {
                get
                {
                    CreateParams cp = base.CreateParams;
                    cp.ExStyle |= WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
                    return cp;
                }
            }
        }

        // The floating tab and the drop preview are topmost too: the guide stays above both.
        private static void RaiseDockGuide()
        {
            const uint SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOACTIVATE = 0x10;
            if (_dockGuide != null && !_dockGuide.IsDisposed && _dockGuide.Visible)
                SetWindowPos(_dockGuide.Handle, new IntPtr(-1), 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
        }

        // The sides have DropSide's values.
        private enum GuideSpot { Left = DropSide.Left, Right = DropSide.Right, Top = DropSide.Top, Bottom = DropSide.Bottom, Into }

        /// <summary>The guide: a cross of floating buttons (nothing between them), in the floating tab's colors. Never takes focus or clicks.</summary>
        private sealed class DockGuide : Form
        {
            private const int Tile = 40, Gap = 6, Padding96 = 2;

            private float _scale = 1f;
            private List<GuideSpot> _spots = new List<GuideSpot>();
            private GuideSpot? _hot;
            private bool _dark;
            private bool _drawn;

            public DockGuide()
            {
                FormBorderStyle = FormBorderStyle.None;
                ShowInTaskbar = false;
                StartPosition = FormStartPosition.Manual;
                TopMost = true;
            }

            public static int SizeFor(int dpi) => (int)((Tile * 3 + Gap * 2 + Padding96 * 2) * (dpi / 96f));

            public void Set(int dpi, List<GuideSpot> spots)
            {
                bool same = _scale == dpi / 96f && _dark == DarkMode && spots.Count == _spots.Count;
                for (int i = 0; same && i < spots.Count; i++) same = spots[i] == _spots[i];
                if (same) return;
                _scale = dpi / 96f;
                _dark = DarkMode;
                _spots = spots;
                _drawn = false;
            }

            public void SetHot(GuideSpot? hot)
            {
                if (_hot == hot) return;
                _hot = hot;
                _drawn = false;
            }

            public GuideSpot? SpotAt(Point screenPoint)
            {
                var local = new Point(screenPoint.X - Left, screenPoint.Y - Top);
                foreach (GuideSpot spot in _spots) if (TileOf(spot).Contains(local)) return spot;
                return null;
            }

            private int Px(int logical) => (int)(logical * _scale);

            private Rectangle TileOf(GuideSpot spot)
            {
                int column = spot == GuideSpot.Left ? 0 : spot == GuideSpot.Right ? 2 : 1;
                int row = spot == GuideSpot.Top ? 0 : spot == GuideSpot.Bottom ? 2 : 1;
                return new Rectangle(Px(Padding96 + column * (Tile + Gap)), Px(Padding96 + row * (Tile + Gap)), Px(Tile), Px(Tile));
            }

            protected override bool ShowWithoutActivation => true;

            protected override CreateParams CreateParams
            {
                get
                {
                    CreateParams cp = base.CreateParams;
                    cp.ExStyle |= WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_LAYERED;
                    return cp;
                }
            }

            // A layered window: the picture carries its own transparency, so the buttons have
            // smooth edges and the window under them shows between them.
            public void Draw()
            {
                if (_drawn) return;
                _drawn = true;
                using (var picture = new Bitmap(Width, Height, System.Drawing.Imaging.PixelFormat.Format32bppPArgb))
                {
                    using (Graphics g = Graphics.FromImage(picture))
                    {
                        g.SmoothingMode = SmoothingMode.AntiAlias;
                        foreach (GuideSpot spot in _spots) DrawSpot(g, spot, spot == _hot);
                    }
                    IntPtr dc = Native.CreateCompatibleDC(IntPtr.Zero), bitmap = picture.GetHbitmap(Color.FromArgb(0));
                    IntPtr before = Native.SelectObject(dc, bitmap);
                    try
                    {
                        Size size = picture.Size;
                        Point from = Point.Empty;
                        int blend = (1 << 24) | (255 << 16); // BLENDFUNCTION: AC_SRC_OVER, opaque, AC_SRC_ALPHA
                        UpdateLayeredWindow(Handle, IntPtr.Zero, IntPtr.Zero, ref size, dc, ref from, 0, ref blend, ULW_ALPHA);
                    }
                    finally
                    {
                        Native.SelectObject(dc, before);
                        Native.DeleteObject(bitmap);
                        Native.DeleteDC(dc);
                    }
                }
            }

            private const int WS_EX_LAYERED = 0x80000, ULW_ALPHA = 2;

            [DllImport("user32.dll")]
            private static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr screenDc, IntPtr position, ref Size size,
                IntPtr sourceDc, ref Point sourcePoint, int colorKey, ref int blend, int flags);

            // A button: a small window, its part that the drop takes filled in.
            private void DrawSpot(Graphics g, GuideSpot spot, bool hot)
            {
                Color accent = AccentColor;
                Color card = hot ? accent : _dark ? Color.FromArgb(45, 45, 45) : Color.White;
                Color hairline = hot ? accent : _dark ? Color.FromArgb(64, 255, 255, 255) : Color.FromArgb(28, 0, 0, 0);
                Color line = hot ? Color.White : _dark ? Color.FromArgb(240, 240, 240) : Color.FromArgb(26, 26, 26);
                Color fill = hot ? Color.White : accent;

                Rectangle tile = TileOf(spot);
                using (GraphicsPath path = RoundedRectangle(tile, Px(6)))
                using (var brush = new SolidBrush(card))
                using (var pen = new Pen(hairline))
                {
                    g.FillPath(brush, path);
                    g.DrawPath(pen, path);
                }

                int width = Px(22), height = Px(18);
                var window = new Rectangle(tile.Left + (tile.Width - width) / 2, tile.Top + (tile.Height - height) / 2, width, height);
                using (GraphicsPath outline = RoundedRectangle(window, Px(3)))
                using (var brush = new SolidBrush(fill))
                using (var pen = new Pen(line, Math.Max(1f, 1.3f * _scale)))
                {
                    GraphicsState state = g.Save();
                    g.SetClip(outline);
                    // Into the tabs: one tab on the window's strip (its start is on the right).
                    if (spot == GuideSpot.Into) g.FillRectangle(brush, window.Right - Px(12), window.Top, Px(12), Px(6));
                    else g.FillRectangle(brush, HalfOf(window, (DropSide)spot));
                    g.Restore(state);
                    g.DrawPath(pen, outline);
                    if (spot == GuideSpot.Into) g.DrawLine(pen, window.Left, window.Top + Px(6), window.Right, window.Top + Px(6));
                }
            }
        }
    }
}
