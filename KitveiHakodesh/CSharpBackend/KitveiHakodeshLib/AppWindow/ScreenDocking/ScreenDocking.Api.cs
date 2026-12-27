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
    public static partial class ScreenDocking
    {
        // ── For hosts and tests: docking without a drag ──────────────────────────

        /// <summary>Docks a window into a screen's half or quarter (as a tab dropped there would).</summary>
        public static void Dock(Form window, Screen screen, SnapCell cell)
        {
            DockToScreen(window, screen, cell);
        }

        /// <summary>Docks a window at a side of another (as a tab dropped at that edge would).</summary>
        public static void DockNextTo(Form window, Form target, DropSide side)
        {
            DockBeside(window, target, side);
        }

        /// <summary>How the window is placed: snapped by Windows, by the mimic, or free.</summary>
        public static string Describe(Form window) => Placer.Describe(window);

        /// <summary>
        /// Where a snapped window is and the free place it has apart from that (both as Form.Bounds), to
        /// snap it again in a later run (<see cref="ShowSnapped"/>). A minimized one counts: it comes back
        /// into its snap. False when not snapped, or maximized.
        /// </summary>
        public static bool TryGetSnap(Form window, out Rectangle snapped, out Rectangle free)
        {
            snapped = free = Rectangle.Empty;
            if (window.IsDisposed || !window.IsHandleCreated || window.WindowState == FormWindowState.Maximized) return false;
            bool minimized = window.WindowState == FormWindowState.Minimized;
            // Minimized, only its normal place tells: the free one, apart from where it was. (The mimic keeps its own.)
            if (minimized && TryGetPlaceBehindMinimized(window.Handle, out free) && !SnapMimic.Near(free, window.RestoreBounds)) { }
            else if (Placer.IsSnapped(window)) free = Placer.FreeBounds(window);
            else return false;
            snapped = minimized ? window.RestoreBounds : window.Bounds;
            return true;
        }

        /// <summary>The window is maximized, or minimized and comes back maximized.</summary>
        public static bool IsMaximizedWhenShown(Form window)
        {
            if (window.WindowState != FormWindowState.Minimized || !window.IsHandleCreated) return window.WindowState == FormWindowState.Maximized;
            var placement = new WINDOWPLACEMENT { length = Marshal.SizeOf(typeof(WINDOWPLACEMENT)) };
            return GetWindowPlacement(window.Handle, ref placement) && (placement.flags & WPF_RESTORETOMAXIMIZED) != 0;
        }

        /// <summary>
        /// Shows a window snapped where it was in an earlier run. Windows snaps only a window on screen, so
        /// it shows unseen first, on its free place (Windows remembers that as the size it gives back when
        /// dragged away), and is seen once it is in its zone. With the zone no longer inside a screen's work
        /// area it stays on its free place.
        /// </summary>
        public static void ShowSnapped(Form window, Rectangle snapped, Rectangle free, Action show)
        {
            window.Opacity = 0;
            show();
            try
            {
                window.Bounds = free;
                Rectangle seen = VisibleBounds(window), outer = window.Bounds;
                Rectangle zone = Rectangle.FromLTRB(snapped.Left + seen.Left - outer.Left, snapped.Top + seen.Top - outer.Top,
                    snapped.Right + seen.Right - outer.Right, snapped.Bottom + seen.Bottom - outer.Bottom);
                if (Screen.AllScreens.Any(s => Rectangle.Inflate(s.WorkingArea, EdgeTolerance, EdgeTolerance).Contains(zone)))
                {
                    Placer.Snap(window, zone);
                    if (!IsInItsZone(window)) { RevealWhenSnapped(window); return; }
                }
            }
            catch (Exception ex) { ChromeTabsHandledErrors.Report("ScreenDocking.ShowSnapped", ex); } // a plain window then
            Reveal(window);
        }

        private static void Reveal(Form window)
        {
            if (!window.IsDisposed) window.Opacity = 1;
        }

        private static bool IsInItsZone(Form window) => !WindowsSnapPlacer.IsOnItsWay(window) && Placer.IsSnapped(window);

        // The shell may finish a snap in its own time: seen after that, or after a second at most.
        private static void RevealWhenSnapped(Form window)
        {
            int began = Environment.TickCount;
            var timer = new Timer { Interval = 15 };
            timer.Tick += (s, e) =>
            {
                try
                {
                    if (!window.IsDisposed && Environment.TickCount - began < 1000)
                    {
                        WindowsSnapPlacer.OnPlaced(window); // a window not attached yet has no messages here
                        if (!IsInItsZone(window)) return;
                    }
                }
                catch (Exception ex) { ChromeTabsHandledErrors.Report("ScreenDocking.RevealWhenSnapped", ex); }
                timer.Dispose();
                WindowsSnapPlacer.StopWaiting(window); // too late now, or closed
                Reveal(window);
            };
            timer.Start();
        }

        /// <summary>Minimizes every window of the app.</summary>
        public static void MinimizeAll()
        {
            foreach (Form window in AllAppWindows())
                if (!window.IsDisposed && window.Visible && window.WindowState != FormWindowState.Minimized)
                    window.WindowState = FormWindowState.Minimized;
        }

        /// <summary>What the eye sees of a window (its frame without the invisible resize borders).</summary>
        public static Rectangle VisibleBoundsOf(Form form) => VisibleBounds(form);

        /// <summary>The mimic's edge drag of a window (WMSZ_* edge) to the proposed rectangle, and let go: the others follow.</summary>
        public static void ResizeEdge(Form window, int edge, Rectangle proposed)
        {
            var r = new RECT { Left = proposed.Left, Top = proposed.Top, Right = proposed.Right, Bottom = proposed.Bottom };
            Placer.OnSizing(window, edge, ref r);
            window.Bounds = Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
            Placer.OnSized(window);
        }

        /// <summary>The mimic's title-bar move of a window to the proposed rectangle: what it becomes (a docked one leaves its place).</summary>
        public static Rectangle MoveBy(Form window, Rectangle proposed)
        {
            var r = new RECT { Left = proposed.Left, Top = proposed.Top, Right = proposed.Right, Bottom = proposed.Bottom };
            Placer.OnMoving(window, ref r);
            return Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
        }
    }
}
