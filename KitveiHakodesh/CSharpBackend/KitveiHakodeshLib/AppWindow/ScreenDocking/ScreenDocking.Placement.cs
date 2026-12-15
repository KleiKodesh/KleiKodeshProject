using System.Drawing;
using System.Windows.Forms;

namespace KitveiHakodeshLib.AppWindow
{
    // The one seam between the drop zones and the snapping. ScreenDocking only adds larger drop zones,
    // a guide and previews to Windows Snap (user, 2026-12-15): it picks a zone and hands the window
    // over. From there on the window is Windows' - its shared resize, its snap group, what happens
    // when one is closed, minimized or dragged away. ScreenDocking keeps no layout of its own.
    //
    // Where Windows has no snap route for a zone (Windows 7 and 8, Windows 10 quarters),
    // ScreenDocking.SnapMimic.cs does what Windows Snap would have done.
    public static partial class ScreenDocking
    {
        private interface IWindowPlacer
        {
            /// <summary>Snaps the window: its visible frame on the zone (physical px).</summary>
            void Snap(Form window, Rectangle zone);

            /// <summary>The window is snapped now, whoever snapped it (the reader with Win+arrow too).</summary>
            bool IsSnapped(Form window);

            /// <summary>The window's place and size when not snapped (outer, as Form.Bounds).</summary>
            Rectangle FreeBounds(Form window);

            /// <summary>Puts a window, no longer snapped, at free bounds our code chose (outer, as Form.Bounds).</summary>
            void PlaceFree(Form window, Rectangle bounds);

            /// <summary>An edge of the window is dragged (WM_SIZING).</summary>
            void OnSizing(Form window, int edge, ref RECT proposed);

            /// <summary>The drag of an edge, or a move, ended (WM_EXITSIZEMOVE).</summary>
            void OnSized(Form window);

            /// <summary>The window is dragged by its title bar (WM_MOVING).</summary>
            void OnMoving(Form window, ref RECT proposed);

            /// <summary>The window closed.</summary>
            void Forget(Form window);

            /// <summary>For tests: how the window is placed.</summary>
            string Describe(Form window);
        }

        private static IWindowPlacer _placer;
        private static int _placerRetryAt;

        // The windows Windows could not snap, whichever placer runs.
        private static readonly SnapMimic Mimic = new SnapMimic();

        // First asked on the UI thread (WinSnap needs an STA thread to find its route).
        private static IWindowPlacer Placer
        {
            get
            {
                if (_placer != null) return _placer;
#if DEBUG
                // Tests the mimic on a Windows that has the real snap.
                if (System.Environment.GetEnvironmentVariable("KITVEI_SNAP_MIMIC") == "1") return _placer = Mimic;
#endif
                // Failed for now (Explorer restarting, say), not for good: asked again a little later.
                if (_placerRetryAt != 0 && System.Environment.TickCount - _placerRetryAt < 0) return Mimic;
                if (WindowsSnapPlacer.TryCreate(out WindowsSnapPlacer windows)) return _placer = windows ?? (IWindowPlacer)Mimic;
                _placerRetryAt = (System.Environment.TickCount + 5000) | 1;
                return Mimic;
            }
        }
    }
}
