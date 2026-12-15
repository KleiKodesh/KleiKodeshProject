using System.Drawing;
using System.Windows.Forms;

namespace KitveiHakodeshLib.AppWindow
{
    // The one seam between deciding and placing: ScreenDocking decides which window goes into which
    // zone; a placer puts it there. Chosen once per process: Windows' own snap where WinSnap has a
    // route (ScreenDocking.WindowsSnap.cs), else direct placement. Nothing else in ScreenDocking
    // knows which one runs.
    public static partial class ScreenDocking
    {
        private interface IWindowPlacer
        {
            /// <summary>Puts the window's visible frame on the zone (physical px), keeping its place in the window order.</summary>
            void Place(Form window, Rectangle zone);

            /// <summary>Puts a window that leaves its zone at free bounds (outer, as Form.Bounds) where our code chose them.</summary>
            void PlaceFree(Form window, Rectangle bounds);

            /// <summary>The window's WM_WINDOWPOSCHANGED (after it).</summary>
            void OnWindowPosChanged(Form window);

            /// <summary>The window closed.</summary>
            void Forget(Form window);

            /// <summary>
            /// Windows resizes the neighbours of a docked window whose shared edge is dragged, and gives a
            /// docked window dragged away its size from before (so ScreenDocking only follows the lines).
            /// </summary>
            bool WindowsOwnsResize(Form window);

            /// <summary>For tests: how the placer last placed the window.</summary>
            string Describe(Form window);
        }

        private static IWindowPlacer _placer;

        // First asked on the UI thread (WinSnap needs an STA thread to find its route).
        private static IWindowPlacer Placer => _placer ?? (_placer = WindowsSnapPlacer.TryCreate() ?? (IWindowPlacer)new DirectPlacer());

        /// <summary>No snap route on this Windows: every window is put in its zone by SetWindowPos.</summary>
        private sealed class DirectPlacer : IWindowPlacer
        {
            public void Place(Form window, Rectangle zone) => SetVisibleBounds(window, zone);
            public void PlaceFree(Form window, Rectangle bounds) => window.Bounds = bounds;
            public void OnWindowPosChanged(Form window) { }
            public void Forget(Form window) { }
            public bool WindowsOwnsResize(Form window) => false;
            public string Describe(Form window) => "placed";
        }
    }
}
