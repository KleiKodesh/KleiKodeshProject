using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Windows.Forms;

namespace KitveiHakodeshLib.AppWindow
{
    // Which rectangle a drop means. Nothing is remembered: every answer comes from where the snapped
    // windows are on the screen at that moment, so a layout made with Win+arrow or the Snap Layouts
    // flyout counts exactly like one made with our drop zones.
    public static partial class ScreenDocking
    {
        /// <summary>A place on a screen: its halves and quarters, or all of it (maximized).</summary>
        // The sides first, in DropSide's order.
        public enum SnapCell { Left, Right, Top, Bottom, TopLeft, TopRight, BottomLeft, BottomRight, Maximized }

        // A drop never makes a window narrower or lower than this (device pixels).
        private const int MinDockedWidth = 320;
        private const int MinDockedHeight = 200;

        // Frames that meet within this many pixels share an edge.
        private const int EdgeTolerance = 2;

        private static bool IsQuarter(SnapCell cell) => cell >= SnapCell.TopLeft && cell <= SnapCell.BottomRight;

        // Our windows snapped on a screen and seen there now.
        private static List<Form> SnappedWindowsOn(Screen screen)
            => AllAppWindows().Where(w => !w.IsDisposed && w.IsHandleCreated && w.Visible && w.WindowState == FormWindowState.Normal
                && Placer.IsSnapped(w) && Screen.FromHandle(w.Handle).DeviceName == screen.DeviceName).ToList();

        /// <summary>
        /// The frames of the windows snapped on a screen, any program's, as Windows Snap counts them: not
        /// the ones hidden behind another window or on another virtual desktop.
        /// </summary>
        private static List<Rectangle> SnappedFramesOn(Screen screen, Form moving, Form target = null)
        {
            var frames = new List<Rectangle>();
            var above = new List<Rectangle>();
            for (IntPtr h = GetTopWindow(IntPtr.Zero); h != IntPtr.Zero; h = GetWindow(h, GW_HWNDNEXT))
            {
                if (!IsWindowVisible(h) || IsIconic(h) || NativeMethods.IsSeeThrough(h)) continue;
                if (moving != null && moving.IsHandleCreated && h == moving.Handle) continue;
                Rectangle frame = VisibleBounds(h);
                if (frame.Width <= 0 || frame.Height <= 0) continue;
                bool hidden = above.Exists(a => a.Contains(Rectangle.Inflate(frame, -EdgeTolerance, -EdgeTolerance)));
                above.Add(frame);
                if (hidden || (target != null && h == target.Handle)) continue;
                bool snapped = Control.FromHandle(h) is Form form && Windows.Contains(form) ? Placer.IsSnapped(form) : !NativeMethods.IsZoomed(h) && IsArranged(h);
                if (snapped && screen.Bounds.IntersectsWith(frame) && Screen.FromHandle(h).DeviceName == screen.DeviceName) frames.Add(frame);
            }
            return frames;
        }

        /// <summary>
        /// A screen's cell as a drop would give it now: across from a snapped window it takes the space
        /// that window leaves (as Windows Snap does), else the plain half or quarter.
        /// </summary>
        private static Rectangle ScreenCellRect(Screen screen, SnapCell cell, Form moving)
        {
            Rectangle area = screen.WorkingArea;
            if (cell == SnapCell.Maximized) return area;
            bool left = cell == SnapCell.Left || cell == SnapCell.TopLeft || cell == SnapCell.BottomLeft;
            bool top = cell == SnapCell.Top || cell == SnapCell.TopLeft || cell == SnapCell.TopRight;
            bool hasSide = cell != SnapCell.Top && cell != SnapCell.Bottom, hasRow = cell != SnapCell.Left && cell != SnapCell.Right;

            Rectangle plain = area;
            if (hasSide) plain = HalfOf(plain, left ? DropSide.Left : DropSide.Right);
            if (hasRow) plain = HalfOf(plain, top ? DropSide.Top : DropSide.Bottom);

            Rectangle zone = plain;
            List<Rectangle> frames = SnappedFramesOn(screen, moving);
            // Windows 10 gives a quarter half the screen's width whatever stands across from it (measured).
            bool windows10Quarter = hasSide && hasRow && Placer is WindowsSnapPlacer && Environment.OSVersion.Version.Build < 22000;
            // The nearest window that does not itself stand on this side sets the line.
            if (hasSide && !windows10Quarter)
            {
                int line = left ? int.MaxValue : int.MinValue;
                foreach (Rectangle f in frames)
                {
                    bool onThisSide = left ? f.Left <= area.Left + EdgeTolerance : f.Right >= area.Right - EdgeTolerance;
                    if (onThisSide || Math.Min(f.Bottom, plain.Bottom) - Math.Max(f.Top, plain.Top) <= EdgeTolerance) continue;
                    line = left ? Math.Min(line, f.Left) : Math.Max(line, f.Right);
                }
                if (line != int.MaxValue && line != int.MinValue)
                    zone = left ? Rectangle.FromLTRB(area.Left, zone.Top, line, zone.Bottom) : Rectangle.FromLTRB(line, zone.Top, area.Right, zone.Bottom);
            }
            if (hasRow)
            {
                int line = top ? int.MaxValue : int.MinValue;
                foreach (Rectangle f in frames)
                {
                    bool onThisSide = top ? f.Top <= area.Top + EdgeTolerance : f.Bottom >= area.Bottom - EdgeTolerance;
                    if (onThisSide || Math.Min(f.Right, zone.Right) - Math.Max(f.Left, zone.Left) <= EdgeTolerance) continue;
                    line = top ? Math.Min(line, f.Top) : Math.Max(line, f.Bottom);
                }
                if (line != int.MaxValue && line != int.MinValue)
                    zone = top ? Rectangle.FromLTRB(zone.Left, area.Top, zone.Right, line) : Rectangle.FromLTRB(zone.Left, line, zone.Right, area.Bottom);
            }
            int least = moving == null ? MinDockedWidth : Math.Max(MinDockedWidth, MinimumWidthOf(moving));
            return zone.Width >= least && zone.Height >= MinDockedHeight ? zone : plain;
        }

        /// <summary>
        /// Where a window dropped at a side of another goes (null: nowhere). Beside a window not snapped:
        /// that half of the screen (the other window takes the rest, DockBesideAndFill). Beside a snapped
        /// one: the free space next to it, else that half of its own place (it keeps the other half).
        /// </summary>
        private static Rectangle? DockBesidePreview(Form target, DropSide side, Form moving)
        {
            if (target.FormBorderStyle == FormBorderStyle.None) return null; // full screen
            Screen screen = Screen.FromHandle(target.Handle);
            if (target.WindowState != FormWindowState.Normal || !Placer.IsSnapped(target)) return ScreenCellRect(screen, (SnapCell)side, moving);

            Rectangle area = screen.WorkingArea, own = VisibleBounds(target), zone;
            bool sideways = side == DropSide.Left || side == DropSide.Right;
            int least = sideways ? Math.Max(MinDockedWidth, moving == null ? 0 : MinimumWidthOf(moving)) : MinDockedHeight;
            switch (side)
            {
                case DropSide.Left: zone = Rectangle.FromLTRB(area.Left, own.Top, Math.Max(area.Left, own.Left), own.Bottom); break;
                case DropSide.Right: zone = Rectangle.FromLTRB(Math.Min(area.Right, own.Right), own.Top, area.Right, own.Bottom); break;
                case DropSide.Top: zone = Rectangle.FromLTRB(own.Left, area.Top, own.Right, Math.Max(area.Top, own.Top)); break;
                default: zone = Rectangle.FromLTRB(own.Left, Math.Min(area.Bottom, own.Bottom), own.Right, area.Bottom); break;
            }
            Rectangle inside = Rectangle.Inflate(zone, -EdgeTolerance, -EdgeTolerance);
            if ((sideways ? zone.Width : zone.Height) >= least && !SnappedFramesOn(screen, moving, target).Exists(f => f.IntersectsWith(inside)))
                return zone;
            // Split only where both halves are places Windows Snap has: a window spanning the screen that
            // way (a half into two quarters, the full screen into two halves). A quarter never splits.
            bool spans = sideways ? own.Width >= area.Width - 2 * EdgeTolerance : own.Height >= area.Height - 2 * EdgeTolerance;
            Rectangle split = HalfOf(own, side);
            if (spans && (sideways ? split.Width : split.Height) >= least) return split;
            // No split (a quarter): the place next to it on that side, even with another window there -
            // the dropped one docks over it, as a tab dropped on that place would (users, 2026-12-22).
            return (sideways ? zone.Width : zone.Height) >= least ? zone : (Rectangle?)null;
        }

        private static void DockBeside(Form window, Form target, DropSide side)
        {
            if (window.IsDisposed || target.IsDisposed || window == target) return;
            Rectangle? zone = DockBesidePreview(target, side, window);
            if (!zone.HasValue) return;
            SnapInto(window, zone.Value);
            window.Activate();
        }

        private static void DockToScreen(Form window, Screen screen, SnapCell cell)
        {
            if (window.IsDisposed) return;
            if (cell == SnapCell.Maximized) MaximizeOn(window, screen);
            else SnapInto(window, ScreenCellRect(screen, cell, window));
            window.Activate();
        }

        private static void MaximizeOn(Form window, Screen screen)
        {
            bool there = Screen.FromHandle(window.Handle).DeviceName == screen.DeviceName;
            if (there && window.WindowState == FormWindowState.Maximized) return;
            if (!there)
            {
                // A window maximizes on the screen it is on.
                if (window.WindowState != FormWindowState.Normal) window.WindowState = FormWindowState.Normal;
                Point corner = screen.WorkingArea.Location;
                Placer.PlaceFree(window, KeepOnScreen(new Rectangle(corner, Placer.FreeBounds(window).Size), corner));
            }
            window.WindowState = FormWindowState.Maximized;
        }

        private static void SnapInto(Form window, Rectangle zone)
        {
            if (window.WindowState != FormWindowState.Normal) window.WindowState = FormWindowState.Normal;
            Placer.Snap(window, zone);
        }

        // The narrowest a window can be made: its strip's need, or its own minimum.
        private static int MinimumWidthOf(Form window)
            => (window as FluentChromeTabsForm)?.MinimumWindowWidthPx
               ?? Math.Max(window.MinimumSize.Width, SystemInformation.MinimumWindowSize.Width);

        // ── Title bars of windows side by side ───────────────────────────────────

        private static bool _captionsPending;

        // Asked after every change of place; done once, when Windows has finished it.
        private static void UpdateCompactCaptionsSoon(Form window)
        {
            if (_captionsPending || window.IsDisposed || !window.IsHandleCreated) return;
            _captionsPending = true;
            // Not through the window: closed before its turn, it would never run.
            System.Threading.SynchronizationContext context = System.Threading.SynchronizationContext.Current;
            if (context == null) UpdateCompactCaptions();
            else context.Post(_ => UpdateCompactCaptions(), null);
        }

        /// <summary>A window snapped with another on its screen shows only close in its title bar; the rest go into its "more" menu.</summary>
        private static void UpdateCompactCaptions()
        {
            _captionsPending = false;
            var compact = new HashSet<Form>();
            foreach (Screen screen in Screen.AllScreens)
            {
                List<Form> snapped = SnappedWindowsOn(screen);
                if (snapped.Count >= 2) compact.UnionWith(snapped);
            }
            foreach (Form window in AllAppWindows())
                if (window is FluentChromeTabsForm tabs && !tabs.IsDisposed) tabs.CompactCaption = compact.Contains(tabs);
        }
    }
}
