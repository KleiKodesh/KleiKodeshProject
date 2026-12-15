using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Windows.Forms;

namespace KitveiHakodeshLib.AppWindow
{
    public static partial class ScreenDocking
    {
        /// <summary>
        /// Windows Snap's behaviour, for zones Windows itself cannot snap to (Windows 7 and 8, Windows 10
        /// quarters): the window takes the zone; a shared edge dragged resizes the windows on both its
        /// sides; dragged away by its title bar it gets back its size from before; closed, minimized or
        /// dragged away, it leaves its place empty and the others do not move; maximized, it comes back to
        /// its size from before. (Minimize needs nothing: the zone is the window's ordinary place.)
        /// </summary>
        private sealed class SnapMimic : IWindowPlacer
        {
            private sealed class Entry { public Rectangle Zone, Free, Area; }

            private readonly Dictionary<Form, Entry> _entries = new Dictionary<Form, Entry>();
            private bool _watchesScreens;

            public void Snap(Form window, Rectangle zone)
            {
                if (window != null && !window.IsDisposed && window.IsHandleCreated) Snap(window, zone, FreeBeforeDrag(window));
            }

            /// <summary>The free place to remember for a window about to be snapped. Dragged here by its title bar: where the drag began, as Windows remembers it.</summary>
            public Rectangle FreeBeforeDrag(Form window)
                => _moved == window && !_moving && window.Bounds == _movedTo ? _movedFree : FreeBounds(window);

            public void Snap(Form window, Rectangle zone, Rectangle free)
            {
                SetVisibleBounds(window, zone);
                // What it really took: a window has a smallest size.
                _entries[window] = new Entry { Zone = VisibleBounds(window), Free = free, Area = Screen.FromHandle(window.Handle).WorkingArea };
                SetSquareCorners(window, true);
                if (_watchesScreens) return;
                _watchesScreens = true;
                Microsoft.Win32.SystemEvents.DisplaySettingsChanged += (s, e) => FitToScreens();
                Microsoft.Win32.SystemEvents.UserPreferenceChanged += (s, e) => { if (e.Category == Microsoft.Win32.UserPreferenceCategory.Desktop) FitToScreens(); };
            }

            // In its zone by the mimic. Moved or resized by anything else since, it is a plain window again.
            private bool IsOwn(Form window)
                => window != null && !window.IsDisposed && window.IsHandleCreated && _entries.TryGetValue(window, out Entry entry)
                   && (window.WindowState != FormWindowState.Normal || Near(VisibleBounds(window), entry.Zone));

            public bool IsSnapped(Form window)
                => IsOwn(window) || (window != null && !window.IsDisposed && window.IsHandleCreated && IsArranged(window.Handle));

            public Rectangle FreeBounds(Form window)
            {
                if (IsOwn(window)) return _entries[window].Free;
                if (window.IsHandleCreated && IsArranged(window.Handle) && TryGetNormalBounds(window.Handle, out Rectangle normal)) return normal;
                return window.WindowState == FormWindowState.Normal ? window.Bounds : window.RestoreBounds;
            }

            // The screen's size or the taskbar changed: each window keeps its share of the work area.
            private void FitToScreens()
            {
                foreach (KeyValuePair<Form, Entry> own in _entries.ToList())
                {
                    if (!IsOwn(own.Key) || own.Key.WindowState != FormWindowState.Normal) continue;
                    Rectangle was = own.Value.Area, now = Screen.FromHandle(own.Key.Handle).WorkingArea, z = own.Value.Zone;
                    if (was == now || was.Width <= 0 || was.Height <= 0) continue;
                    int X(int x) => now.Left + (int)Math.Round((x - was.Left) * (now.Width / (double)was.Width));
                    int Y(int y) => now.Top + (int)Math.Round((y - was.Top) * (now.Height / (double)was.Height));
                    Snap(own.Key, Rectangle.FromLTRB(X(z.Left), Y(z.Top), X(z.Right), Y(z.Bottom)), own.Value.Free);
                }
            }

            /// <summary>The window was maximized: it comes back from that to its place before the zone, as in Windows Snap.</summary>
            public void OnMaximized(Form window)
            {
                if (!_entries.TryGetValue(window, out Entry entry)) return;
                Forget(window);
                var placement = new WINDOWPLACEMENT { length = System.Runtime.InteropServices.Marshal.SizeOf(typeof(WINDOWPLACEMENT)) };
                if (!GetWindowPlacement(window.Handle, ref placement)) return;
                Point origin = PlacementOrigin(window.Handle);
                RECT r = placement.normalPosition;
                var back = new Rectangle(r.Left + origin.X, r.Top + origin.Y, r.Right - r.Left, r.Bottom - r.Top);
                const int Borders = 24; // the invisible resize borders, at any scale
                if (!Near(back, entry.Zone, Borders)) return; // it had left its zone
                Rectangle free = entry.Free;
                free.Offset(-origin.X, -origin.Y);
                placement.normalPosition = new RECT { Left = free.Left, Top = free.Top, Right = free.Right, Bottom = free.Bottom };
                SetWindowPlacement(window.Handle, ref placement);
            }

            public void PlaceFree(Form window, Rectangle bounds)
            {
                Forget(window);
                window.Bounds = bounds;
            }

            public void Forget(Form window)
            {
                if (_sized == window) { _sized = null; _sizedFrames = null; }
                if (_moved == window) { _moved = null; _moving = false; }
                if (_entries.Remove(window)) SetSquareCorners(window, false);
            }

            public string Describe(Form window) => IsOwn(window) ? "mimic" : IsSnapped(window) ? "snapped" : "free";

            // The last title-bar move: the window, its free place as it began, where it ended.
            private Form _moved;
            private bool _moving;
            private Rectangle _movedFree, _movedTo;

            /// <summary>The record serves the drop that ends the move (already queued), not a later snap.</summary>
            public void ForgetMoveAfterDrop(Form window)
            {
                if (_moved != window || window.IsDisposed || !window.IsHandleCreated) return;
                window.BeginInvoke(new Action(() => { if (_moved == window && !_moving) _moved = null; }));
            }

            public void OnMoving(Form window, ref RECT proposed)
            {
                if (!_moving || _moved != window)
                {
                    _moved = window;
                    _moving = true;
                    _movedFree = FreeBounds(window);
                }
                if (!IsOwn(window)) return; // Windows gives back the size of one it snapped
                // The entry stays: away from its zone it counts no more, and Escape puts the window back into it.
                Rectangle free = _entries[window].Free;
                SetSquareCorners(window, false);
                // Its own size back, the cursor at the same share of its width.
                int cursor = Cursor.Position.X, width = Math.Max(1, proposed.Right - proposed.Left);
                proposed.Left = cursor - (int)Math.Round(free.Width * ((cursor - proposed.Left) / (double)width));
                proposed.Right = proposed.Left + free.Width;
                proposed.Bottom = proposed.Top + free.Height;
            }

            // The edge drag in progress: the window, and the snapped windows of its screen as it began.
            private Form _sized;
            private Dictionary<Form, Rectangle> _sizedFrames;
            private Rectangle _sizedFree;
            private bool _sizedByWindows;

            /// <summary>
            /// An edge of a snapped window is dragged: it stops where a window sharing it would get smaller
            /// than it can be. The others follow when it is let go (OnSized), as in Windows Snap. Windows
            /// itself moves the ones it snapped when the dragged one is its own.
            /// </summary>
            public void OnSizing(Form window, int edge, ref RECT proposed)
            {
                if (_sized != window)
                {
                    if (!IsSnapped(window)) return;
                    _sized = window;
                    _sizedFree = FreeBounds(window);
                    _sizedByWindows = WindowsResizesNeighbours(window.Handle);
                    _sizedFrames = SnappedWindowsOn(Screen.FromHandle(window.Handle)).ToDictionary(w => w, VisibleBounds);
                    _sizedFrames[window] = VisibleBounds(window);
                }
                if (_sizedByWindows) return;

                Rectangle outer = window.Bounds, seen = VisibleBounds(window), from = _sizedFrames[window];
                int inLeft = seen.Left - outer.Left, inTop = seen.Top - outer.Top, inRight = outer.Right - seen.Right, inBottom = outer.Bottom - seen.Bottom;
                if (edge == WMSZ_LEFT || edge == WMSZ_TOPLEFT || edge == WMSZ_BOTTOMLEFT) proposed.Left = LimitEdge(window, true, from.Left, proposed.Left + inLeft) - inLeft;
                if (edge == WMSZ_RIGHT || edge == WMSZ_TOPRIGHT || edge == WMSZ_BOTTOMRIGHT) proposed.Right = LimitEdge(window, true, from.Right, proposed.Right - inRight) + inRight;
                if (edge == WMSZ_TOP || edge == WMSZ_TOPLEFT || edge == WMSZ_TOPRIGHT) proposed.Top = LimitEdge(window, false, from.Top, proposed.Top + inTop) - inTop;
                if (edge == WMSZ_BOTTOM || edge == WMSZ_BOTTOMLEFT || edge == WMSZ_BOTTOMRIGHT) proposed.Bottom = LimitEdge(window, false, from.Bottom, proposed.Bottom - inBottom) + inBottom;
            }

            /// <summary>A move ended, or the dragged edge was let go: then the windows sharing it take it up.</summary>
            public void OnSized(Form window)
            {
                if (_moved == window && _moving)
                {
                    _moving = false;
                    _movedTo = window.Bounds;
                }
                if (_sized != window) return;
                Dictionary<Form, Rectangle> began = _sizedFrames, frames = new Dictionary<Form, Rectangle>(began);
                _sized = null;
                _sizedFrames = null;
                if (window.IsDisposed || !window.IsHandleCreated || window.WindowState != FormWindowState.Normal) return;
                Rectangle from = began[window], now = VisibleBounds(window);
                if (now == from) return; // Escape
                if (!_sizedByWindows) _entries[window] = new Entry { Zone = now, Free = _sizedFree, Area = Screen.FromHandle(window.Handle).WorkingArea };
                if (now.Left != from.Left) MoveEdge(began, frames, window, true, from.Left, now.Left);
                if (now.Right != from.Right) MoveEdge(began, frames, window, true, from.Right, now.Right);
                if (now.Top != from.Top) MoveEdge(began, frames, window, false, from.Top, now.Top);
                if (now.Bottom != from.Bottom) MoveEdge(began, frames, window, false, from.Bottom, now.Bottom);
            }

            private static bool EndsAt(Rectangle r, bool vertical, int at) => Math.Abs((vertical ? r.Right : r.Bottom) - at) <= EdgeTolerance;
            private static bool StartsAt(Rectangle r, bool vertical, int at) => Math.Abs((vertical ? r.Left : r.Top) - at) <= EdgeTolerance;

            // Every window that meets another across the line at `at` (an x when vertical, else a y), starting from this one.
            private static List<Form> WindowsOnLine(Dictionary<Form, Rectangle> frames, Form window, bool vertical, int at)
            {
                bool Face(Rectangle a, Rectangle b) => vertical
                    ? Math.Min(a.Bottom, b.Bottom) - Math.Max(a.Top, b.Top) > EdgeTolerance
                    : Math.Min(a.Right, b.Right) - Math.Max(a.Left, b.Left) > EdgeTolerance;
                var line = new List<Form> { window };
                for (int i = 0; i < line.Count; i++)
                {
                    Rectangle one = frames[line[i]];
                    foreach (Form w in frames.Keys)
                        if (!line.Contains(w) && Face(one, frames[w])
                            && ((EndsAt(one, vertical, at) && StartsAt(frames[w], vertical, at)) || (StartsAt(one, vertical, at) && EndsAt(frames[w], vertical, at)))) line.Add(w);
                }
                return line;
            }

            // Where the line can go: no side of it gets smaller than its windows can be.
            private int LimitEdge(Form window, bool vertical, int from, int to)
            {
                List<Form> line = WindowsOnLine(_sizedFrames, window, vertical, from);
                if (line.Count == 1) return to; // nobody on the other side
                int low = int.MinValue, high = int.MaxValue;
                foreach (Form w in line)
                {
                    if (w.IsDisposed) continue;
                    Rectangle f = _sizedFrames[w];
                    int least = vertical ? Math.Max(MinDockedWidth, MinimumWidthOf(w)) : MinDockedHeight;
                    if (EndsAt(f, vertical, from)) low = Math.Max(low, (vertical ? f.Left : f.Top) + least);
                    else high = Math.Min(high, (vertical ? f.Right : f.Bottom) - least);
                }
                return low > high ? from : Math.Max(low, Math.Min(high, to));
            }

            // Moves the line for the other windows on it: who is on it as the drag began, each from where it is
            // now (a corner moves two lines).
            private void MoveEdge(Dictionary<Form, Rectangle> began, Dictionary<Form, Rectangle> frames, Form window, bool vertical, int from, int to)
            {
                foreach (Form w in WindowsOnLine(began, window, vertical, from))
                {
                    if (w == window || w.IsDisposed || !w.IsHandleCreated || (_sizedByWindows && !IsOwn(w))) continue;
                    Rectangle f = frames[w];
                    Rectangle moved = EndsAt(began[w], vertical, from)
                        ? (vertical ? Rectangle.FromLTRB(f.Left, f.Top, to, f.Bottom) : Rectangle.FromLTRB(f.Left, f.Top, f.Right, to))
                        : (vertical ? Rectangle.FromLTRB(to, f.Top, f.Right, f.Bottom) : Rectangle.FromLTRB(f.Left, to, f.Right, f.Bottom));
                    Entry entry = EntryOf(w);
                    SetVisibleBounds(w, moved);
                    entry.Zone = VisibleBounds(w);
                    frames[w] = entry.Zone;
                }
            }

            // One Windows snapped, but whose shared edge it does not move: from here on the mimic keeps it.
            private Entry EntryOf(Form window)
            {
                if (!IsOwn(window)) _entries[window] = new Entry { Free = FreeBounds(window), Zone = VisibleBounds(window), Area = Screen.FromHandle(window.Handle).WorkingArea };
                return _entries[window];
            }

            private static bool Near(Rectangle a, Rectangle b, int tolerance = EdgeTolerance)
                => Math.Abs(a.Left - b.Left) <= tolerance && Math.Abs(a.Top - b.Top) <= tolerance
                   && Math.Abs(a.Right - b.Right) <= tolerance && Math.Abs(a.Bottom - b.Bottom) <= tolerance;

            // Snapped windows have square corners on Windows 11; older Windows has no such attribute.
            private static void SetSquareCorners(Form window, bool square)
            {
                if (window.IsDisposed || !window.IsHandleCreated) return;
                const int DONOTROUND = 1, DEFAULT = 0;
                int value = square ? DONOTROUND : DEFAULT;
                DwmSetWindowAttribute(window.Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref value, sizeof(int));
            }
        }
    }
}
