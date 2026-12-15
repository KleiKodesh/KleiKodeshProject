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
        /// A snapped window's zone (its visible frame) and the free place it has apart from it (as
        /// Form.Bounds), to snap it again in a later run (<see cref="RestoreSnap"/>). False when it is
        /// not snapped, or is minimized or maximized.
        /// </summary>
        public static bool TryGetSnap(Form window, out Rectangle zone, out Rectangle free)
        {
            zone = free = Rectangle.Empty;
            if (window.WindowState != FormWindowState.Normal || !Placer.IsSnapped(window)) return false;
            zone = VisibleBounds(window);
            free = Placer.FreeBounds(window);
            return true;
        }

        /// <summary>
        /// Snaps a shown window into the zone it had in an earlier run. It is put on its free place first:
        /// Windows remembers that as the size it gives back when dragged away. With the zone no longer
        /// inside a screen's work area, the window stays on its free place.
        /// </summary>
        public static void RestoreSnap(Form window, Rectangle zone, Rectangle free)
        {
            window.Bounds = free;
            if (Screen.AllScreens.Any(s => Rectangle.Inflate(s.WorkingArea, EdgeTolerance, EdgeTolerance).Contains(zone)))
                Placer.Snap(window, zone);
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
