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
        /// dragged away, it leaves its place empty and the others do not move. (Minimize, maximize and
        /// restore need nothing: the zone is the window's ordinary place.)
        /// </summary>
        private sealed class SnapMimic : IWindowPlacer
        {
            private sealed class Entry { public Rectangle Zone, Free, Area; }

            private readonly Dictionary<Form, Entry> _entries = new Dictionary<Form, Entry>();
            private bool _watchesScreens;

            public void Snap(Form window, Rectangle zone)
            {
                if (window != null && !window.IsDisposed && window.IsHandleCreated) Snap(window, zone, FreeBounds(window));
            }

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

            public void PlaceFree(Form window, Rectangle bounds)
            {
                Forget(window);
                window.Bounds = bounds;
            }

            public void Forget(Form window)
            {
                if (_entries.Remove(window)) SetSquareCorners(window, false);
            }

            public string Describe(Form window) => IsOwn(window) ? "mimic" : IsSnapped(window) ? "snapped" : "free";

            public void OnMoving(Form window, ref RECT proposed)
            {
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

            /// <summary>
            /// The windows on the dragged edge follow it. Windows resizes the ones it snapped itself when
            /// the dragged one is its own; the mimic's always follow here.
            /// </summary>
            public void OnSizing(Form window, int edge, ref RECT proposed)
            {
                if (!IsSnapped(window)) return;
                bool windowsOwn = WindowsResizesNeighbours(window.Handle);
                if (windowsOwn && _entries.Count == 0) return;

                Rectangle outer = window.Bounds, seen = VisibleBounds(window);
                int left = proposed.Left + (seen.Left - outer.Left), right = proposed.Right - (outer.Right - seen.Right);
                int top = proposed.Top + (seen.Top - outer.Top), bottom = proposed.Bottom - (outer.Bottom - seen.Bottom);
                if (edge == WMSZ_LEFT || edge == WMSZ_TOPLEFT || edge == WMSZ_BOTTOMLEFT) left = MoveEdge(window, true, seen.Left, left, windowsOwn);
                if (edge == WMSZ_RIGHT || edge == WMSZ_TOPRIGHT || edge == WMSZ_BOTTOMRIGHT) right = MoveEdge(window, true, seen.Right, right, windowsOwn);
                if (edge == WMSZ_TOP || edge == WMSZ_TOPLEFT || edge == WMSZ_TOPRIGHT) top = MoveEdge(window, false, seen.Top, top, windowsOwn);
                if (edge == WMSZ_BOTTOM || edge == WMSZ_BOTTOMLEFT || edge == WMSZ_BOTTOMRIGHT) bottom = MoveEdge(window, false, seen.Bottom, bottom, windowsOwn);
                if (windowsOwn) return;

                EntryOf(window).Zone = Rectangle.FromLTRB(left, top, right, bottom);
                proposed.Left = left - (seen.Left - outer.Left);
                proposed.Top = top - (seen.Top - outer.Top);
                proposed.Right = right + (outer.Right - seen.Right);
                proposed.Bottom = bottom + (outer.Bottom - seen.Bottom);
            }

            // Moves the line at `from` (an x when vertical, else a y) that the window's edge is on; returns
            // where it went: no side of it gets smaller than its windows can be.
            private int MoveEdge(Form window, bool vertical, int from, int to, bool windowsOwn)
            {
                Dictionary<Form, Rectangle> frames = SnappedWindowsOn(Screen.FromHandle(window.Handle)).ToDictionary(w => w, VisibleBounds);
                if (!frames.ContainsKey(window)) return to;
                bool Before(Form w) => Math.Abs((vertical ? frames[w].Right : frames[w].Bottom) - from) <= EdgeTolerance;
                bool After(Form w) => Math.Abs((vertical ? frames[w].Left : frames[w].Top) - from) <= EdgeTolerance;
                bool Face(Form a, Form b) => vertical
                    ? Math.Min(frames[a].Bottom, frames[b].Bottom) - Math.Max(frames[a].Top, frames[b].Top) > EdgeTolerance
                    : Math.Min(frames[a].Right, frames[b].Right) - Math.Max(frames[a].Left, frames[b].Left) > EdgeTolerance;

                // Every window that meets another across the line, starting from this one.
                var line = new List<Form> { window };
                for (int i = 0; i < line.Count; i++)
                    foreach (Form w in frames.Keys)
                        if (!line.Contains(w) && Face(line[i], w) && ((Before(line[i]) && After(w)) || (After(line[i]) && Before(w)))) line.Add(w);
                if (line.Count == 1) return to; // nobody on the other side

                if (!windowsOwn)
                {
                    int low = int.MinValue, high = int.MaxValue;
                    foreach (Form w in line)
                    {
                        int least = vertical ? Math.Max(MinDockedWidth, MinimumWidthOf(w)) : MinDockedHeight;
                        if (Before(w)) low = Math.Max(low, (vertical ? frames[w].Left : frames[w].Top) + least);
                        else high = Math.Min(high, (vertical ? frames[w].Right : frames[w].Bottom) - least);
                    }
                    if (low > high) return from;
                    to = Math.Max(low, Math.Min(high, to));
                }
                foreach (Form w in line)
                {
                    if (w == window || (windowsOwn && !IsOwn(w))) continue;
                    Rectangle f = frames[w];
                    Rectangle moved = Before(w)
                        ? (vertical ? Rectangle.FromLTRB(f.Left, f.Top, to, f.Bottom) : Rectangle.FromLTRB(f.Left, f.Top, f.Right, to))
                        : (vertical ? Rectangle.FromLTRB(to, f.Top, f.Right, f.Bottom) : Rectangle.FromLTRB(f.Left, to, f.Right, f.Bottom));
                    Entry entry = EntryOf(w);
                    SetVisibleBounds(w, moved);
                    entry.Zone = VisibleBounds(w);
                }
                return to;
            }

            // One Windows snapped, but whose shared edge it does not move: from here on the mimic keeps it.
            private Entry EntryOf(Form window)
            {
                if (!IsOwn(window)) _entries[window] = new Entry { Free = FreeBounds(window), Zone = VisibleBounds(window), Area = Screen.FromHandle(window.Handle).WorkingArea };
                return _entries[window];
            }

            private static bool Near(Rectangle a, Rectangle b)
                => Math.Abs(a.Left - b.Left) <= EdgeTolerance && Math.Abs(a.Top - b.Top) <= EdgeTolerance
                   && Math.Abs(a.Right - b.Right) <= EdgeTolerance && Math.Abs(a.Bottom - b.Bottom) <= EdgeTolerance;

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
