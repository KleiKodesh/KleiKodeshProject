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
    // (a tool window becomes a tab); let go anywhere else it takes the place nearest the cursor.
    public static partial class ScreenDocking
    {
        // ── A whole window moved by its title bar ───────────────────

        // The window moved by its title bar now (one at a time: there is one mouse), and whether it
        // has moved since the move began (a resize ends the same way).
        private static Form _movingWindow;

        // A window moved by its title bar reacts only over another of our windows: its strip takes
        // the moved window's tabs, a thin band along its edge docks the moved window beside it (with
        // the same preview as a tab). Nothing else - no screen zones, no window middles, a band far
        // thinner than a tab's - so an ordinary move stays an ordinary move. Let go elsewhere, the
        // window stays exactly where it was put, even over another: a deliberate move wins.
        private const double WindowMoveEdgeShare = 0.08;

        private static void OnWindowMoving(Form window)
        {
            _movingWindow = window;
            _mergingWindow = window;
            Point cursor = Cursor.Position;
            IntPtr self = window.IsHandleCreated ? window.Handle : IntPtr.Zero;

            // The screen's edge band, ahead of Windows Snap: that half or quarter, as for a tab.
            if (TryScreenEdgeTarget(cursor)) return;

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
                DropSide? side = EdgeZone(VisibleBounds(under), cursor, WindowMoveEdgeShare);
                if (side.HasValue && DockBesidePreview(under, side.Value).HasValue)
                {
                    SetDropTarget(DropKind.BesideWindow, under, side.Value, Rectangle.Empty);
                    return;
                }
            }
            SetDropTarget(DropKind.None, null, DropSide.Left, Rectangle.Empty);
        }

        private static void OnWindowMoveEnded(Form window)
        {
            if (_movingWindow != window) return; // a resize
            _movingWindow = null;
            _mergingWindow = null;
            DropKind kind = _dropKind;
            Form target = _dropWindow;
            DropSide side = _dropSide;
            SnapCell cell = _dropCell;
            Screen screen = _dropScreen;
            EndTabDragVisuals();
            // Windows Snap may have maximized it at the top edge: our own screen place still wins.
            if (window.IsDisposed || (window.WindowState != FormWindowState.Normal && kind != DropKind.ScreenCell)) return;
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
                        if (window.IsDisposed || target.IsDisposed) return;
                        DockBeside(window, target, side);
                        TidyScreen(Screen.FromHandle(target.Handle));
                    }));
                    return;

                case DropKind.ScreenCell:
                    if (screen == null) return;
                    window.BeginInvoke(new Action(() =>
                    {
                        if (window.IsDisposed) return;
                        DockToScreen(window, screen, cell);
                        TidyScreen(screen);
                    }));
                    return;

                default:
                    // Where it was put: an ordinary move.
                    return;
            }
        }

        private static void SetStripTarget(FluentChromeTabsForm strip)
        {
            _stripTarget = strip;
        }

        /// <summary>
        /// A window is being resized by an edge: a docked one moves the lines it is on (ScreenDocking.Layout.cs).
        /// Where Windows owns that (a snapped window: it resizes the snapped neighbours itself), ScreenDocking
        /// only follows the new lines afterwards (OnDockedWindowResized).
        /// </summary>
        private static void OnWindowSizing(Form window, int edge, ref RECT proposed)
        {
            if (GroupHasWindowsOwnedMember(window))
            {
                // A window placed directly beside snapped ones (no snap route for its zone, Windows 10
                // quarters): Windows moves none of them for it, so it keeps its cell.
                SnapGroup group = GroupOf(window, out int slot, out int part);
                if (group == null || Placer.WindowsOwnsResize(window)) return;
                Rectangle cell = RectOf(group, slot, part < 0 ? 0 : part), outer = window.Bounds, seen = VisibleBounds(window);
                proposed.Left = cell.Left - (seen.Left - outer.Left);
                proposed.Top = cell.Top - (seen.Top - outer.Top);
                proposed.Right = cell.Right + (outer.Right - seen.Right);
                proposed.Bottom = cell.Bottom + (outer.Bottom - seen.Bottom);
                return;
            }
            OnDockedWindowSizing(window, edge, ref proposed);
        }


        // Any window of its group snapped by Windows: the edge drag is Windows' (never ours over a snapped window).
        private static bool GroupHasWindowsOwnedMember(Form window)
        {
            SnapGroup group = GroupOf(window, out _, out _);
            if (group == null) return Placer.WindowsOwnsResize(window);
            foreach (SnapSlot slot in group.Slots)
                if (Placer.WindowsOwnsResize(slot.A) || Placer.WindowsOwnsResize(slot.B)) return true;
            return false;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct WINDOWPOS
        {
            public IntPtr hwnd, hwndInsertAfter;
            public int x, y, cx, cy;
            public uint flags;
        }

        /// <summary>
        /// A window is about to change its place in the window order (WM_WINDOWPOSCHANGING) -
        /// a click inside it, activation, anything. The upper window of a stacked pair never goes
        /// above the lower one: it lands directly beneath it, and when it is coming to the front
        /// the lower window comes too (without the focus), so the pair stays in front together.
        /// </summary>
        private static void OnWindowPosChanging(Form window, ref WINDOWPOS pos)
        {
            const uint SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOZORDER = 0x4, SWP_NOACTIVATE = 0x10;
            if ((pos.flags & SWP_NOZORDER) != 0) return;
            if (window == _movingWindow) return; // being dragged: it stays in front
            Form below = WindowBelow(window);
            if (below == null || below.IsDisposed || !below.IsHandleCreated) return;
            if (below.WindowState == FormWindowState.Minimized) return;
            IntPtr lower = below.Handle;
            if (pos.hwndInsertAfter == lower) return;

            // To the front (HWND_TOP / HWND_TOPMOST): the window below first.
            if (pos.hwndInsertAfter == IntPtr.Zero || pos.hwndInsertAfter == new IntPtr(-1))
                SetWindowPos(lower, IntPtr.Zero, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
            pos.hwndInsertAfter = lower;
        }
    }
}
