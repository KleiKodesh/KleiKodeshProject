using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace KitveiHakodeshLib.AppWindow
{
    // A whole window moved by its title bar: over another window's strip its tabs go in there
    // (a tool window becomes a tab); on a drop zone it snaps there; anywhere else it stays where it is put.
    public static partial class ScreenDocking
    {
        // ── A whole window moved by its title bar ───────────────────

        // The window moved by its title bar now (one at a time: there is one mouse), and whether it
        // has moved since the move began (a resize ends the same way).
        private static Form _movingWindow;

        // A window moved by its title bar is Windows' to move and snap; ours adds the screen-edge bands
        // (wider than where Windows Snap starts) and, over another of our windows, its tab strip, a thin
        // band along its edges and the guide in its center (ScreenDocking.DockGuide.cs). The band is far
        // thinner than a tab's, so an ordinary move stays an ordinary move.
        private const double WindowMoveEdgeShare = 0.08;

        private static void OnWindowMoving(Form window)
        {
            _movingWindow = window;
            Point cursor = Cursor.Position;
            IntPtr self = window.IsHandleCreated ? window.Handle : IntPtr.Zero;

            // Shift held: no zones and no guide, as for a tab.
            if ((Control.ModifierKeys & Keys.Shift) != 0)
            {
                SetDropTarget(DropKind.None, null, DropSide.Left, Rectangle.Empty);
                return;
            }

            // The screen's edge band, ahead of Windows Snap: that half or quarter, as for a tab. Also
            // when snapping is turned off in Windows' settings (user, 2026-12-15).
            if (TryScreenEdgeTarget(cursor, window)) return;

            // Only right over its tabs: a window passes other strips on its way.
            FluentChromeTabsForm strip = FluentChromeTabsForm.FormWithTabsAt(cursor, self);
            if (strip != null && strip != window && IsDropTarget(strip))
            {
                SetDropTarget(DropKind.Strip, strip, DropSide.Left, Rectangle.Empty);
                return;
            }
            Form under = OurWindowAt(cursor, self);
            if (under != null && under != window)
            {
                if (TryDockGuideTarget(window, under, cursor)) return;
                DropSide? side = EdgeZone(VisibleBounds(under), cursor, WindowMoveEdgeShare);
                if (side.HasValue && DockBesidePreview(under, side.Value, window).HasValue)
                {
                    SetDropTarget(DropKind.BesideWindow, under, side.Value, Rectangle.Empty, keepGuide: true, moving: window);
                    return;
                }
                SetDropTarget(DropKind.None, null, DropSide.Left, Rectangle.Empty, keepGuide: true);
                return;
            }
            SetDropTarget(DropKind.None, null, DropSide.Left, Rectangle.Empty);
        }

        private static void OnWindowMoveEnded(Form window)
        {
            if (_movingWindow != window) return; // a resize
            _movingWindow = null;
            DropKind kind = _dropKind;
            Form target = _dropWindow;
            DropSide side = _dropSide;
            SnapCell cell = _dropCell;
            Screen screen = _dropScreen;
            EndTabDragVisuals();
            // Escape cancelled the move (the button still held, or the key): nothing is docked.
            const int VK_ESCAPE = 0x1B;
            if ((Control.MouseButtons & MouseButtons.Left) != 0 || GetAsyncKeyState(VK_ESCAPE) < 0) return;
            if (SnappedByWindows(window)) return;
            Point cursor = Cursor.Position;

            switch (kind)
            {
                case DropKind.Strip:
                case DropKind.IntoWindow:
                    if (!(target is FluentChromeTabsForm strip) || strip.IsDisposed) return;
                    // Every tab of the moved window goes in there, in order; the window, left empty
                    // by the last one, closes (the host moves them). A tool window becomes a tab.
                    int position = kind == DropKind.Strip ? strip.DropIndexAtScreenPoint(cursor) : -1;
                    if (!(window is FluentChromeTabsForm source))
                    {
                        window.BeginInvoke(new Action(() => _host?.MergeIntoTabs(window, strip)));
                        return;
                    }
                    var tabs = new List<FluentTab>(source.Tabs);
                    window.BeginInvoke(new Action(() => { _ = MergeWindowIntoAsync(source, tabs, strip, position); }));
                    return;

                case DropKind.BesideWindow:
                    if (target == null || target.IsDisposed) return;
                    window.BeginInvoke(new Action(() =>
                    {
                        if (target.IsDisposed || SnappedByWindows(window)) return;
                        Rectangle? place = DockBesidePreview(target, side, window);
                        if (place.HasValue && MergeIntoDocked(window, null, place.Value)) return;
                        DockBesideAndFill(window, target, side);
                    }));
                    return;

                case DropKind.ScreenCell:
                    if (screen == null) return;
                    window.BeginInvoke(new Action(() =>
                    {
                        if (SnappedByWindows(window)) return;
                        if (MergeIntoDocked(window, null, ScreenCellRect(screen, cell, window))) return;
                        // A docking layout: the next of our windows behind it takes the rest first.
                        ArrangeOnScreen(window, NextWindowBehind(screen, window), screen, cell);
                    }));
                    return;

                default:
                    // Where it was put: an ordinary move.
                    return;
            }
        }

        // Windows has snapped or maximized the moved window itself (its own edge, its Snap Layouts bar):
        // that stands, ours does nothing more. Also true for a window that is gone.
        private static bool SnappedByWindows(Form window)
            => window.IsDisposed || !window.IsHandleCreated || window.WindowState != FormWindowState.Normal || IsArranged(window.Handle);

    }
}
