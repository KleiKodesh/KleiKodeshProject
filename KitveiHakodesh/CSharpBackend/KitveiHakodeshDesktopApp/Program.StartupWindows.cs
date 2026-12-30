using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.Linq;
using System.Windows.Forms;
using KitveiHakodesh.Core.Settings;
using KitveiHakodeshLib;
using KitveiHakodeshLib.AppWindow;

namespace KitveiHakodeshDesktopApp
{
    // Windows shown at once on a cold start, with the startup picture, before the page is up: every
    // window the page had on screen when the app last quit (and the calendar window, for the
    // calendar shortcut). The page's windows take them over where they are as it opens them; the
    // picture goes once the page has drawn (AppViewer.RemoveSplashWhenDrawn). Any the page does not
    // open again close once it has drawn. UI thread only.
    internal static partial class Program
    {
        // The popup name the page gives an app window, and the calendar shortcut's widget window.
        private const string AppWindowName = "appwindow-";
        private const string CalendarShortcutWindowName = "widget-calendar-shortcut";
        // A waiting app window for whichever window the page opens first (nothing was remembered).
        private const string AnyAppWindow = AppWindowName + "*";

        /// <summary>Shows the windows a cold start of this page host waits on.</summary>
        private static void ShowStartupWindows(MainForm main)
        {
            if (main.StartsWithCalendarOnly)
            {
                ShowWaitingCalendarWindow(main);
                return;
            }
            List<PagePlace> places = ParseLayout(AppSettingsRegistry.GetStartupWindows(main.WindowId));
            if (main.StartsWithWorkspace && places.Count > 1)
            {
                // It may be another workspace, whose windows the page alone knows (SwapStartupLayout): one waits, and the
                // others only come, in their places, if the page opens them - never windows that show and go again.
                PlacesBeforeReload[main].AddRange(places.Skip(1));
                places.RemoveRange(1, places.Count - 1);
            }
            ShowWaitingAppWindows(main, places);
            if (!main.WaitingWindows.Keys.Any(IsAppWindowName)) ShowAnyAppWindow(main);
        }

        private static bool IsAppWindowName(string name) => name.StartsWith(AppWindowName, StringComparison.Ordinal);

        private static void ShowWaitingAppWindows(MainForm main, List<PagePlace> places)
        {
            foreach (PagePlace place in places)
            {
                string name = AppWindowName + place.WindowKey;
                var window = new PageWindowForm(main, null) { StartPosition = FormStartPosition.Manual, Bounds = place.Bounds };
                if (place.Maximized) window.WindowState = FormWindowState.Maximized;
                if (!main.StartsWithWorkspace) ShowStartupSnapshot(window, place.WindowKey);
                if (place.SnapZone.IsEmpty) { ShowWaitingWindow(main, name, window); continue; }
                ScreenDocking.Attach(window, Docking);
                ScreenDocking.ShowSnapped(window, place.SnapZone, place.Bounds, () => ShowWaitingWindow(main, name, window));
            }
        }

        /// <summary>
        /// The page starts in another workspace than the app was closed in (AppViewer.SwapStartupLayout), before it opens
        /// any window: the waiting windows become those of <paramref name="next"/>. With no layout saved, one stays where it is.
        /// </summary>
        /// <returns>The layout the app was closed with.</returns>
        private static string SwapStartupLayout(MainForm main, string next)
        {
            string closedWith = AppSettingsRegistry.GetStartupWindows(main.WindowId);
            if (next == closedWith) return closedWith;
            SaveStartupWindows(main, next);
            PlacesBeforeReload[main].Clear();
            List<PagePlace> places = ParseLayout(next);
            var before = main.WaitingWindows.Where(w => IsAppWindowName(w.Key)).Skip(places.Count == 0 ? 1 : 0).ToList();
            foreach (var waiting in before) main.WaitingWindows.Remove(waiting.Key);
            // The new ones first: the app never leaves the screen.
            try { ShowWaitingAppWindows(main, places); }
            finally { foreach (var waiting in before) CloseWaitingWindow(waiting.Value); }
            return closedWith;
        }

        /// <summary>A waiting window for the page's next app window, at the page host's saved place.</summary>
        private static void ShowAnyAppWindow(MainForm main)
        {
            if (main.WaitingWindows.ContainsKey(AnyAppWindow)) return;
            var window = new PageWindowForm(main, null) { ClientSize = new Size(1000, 750), StartPosition = FormStartPosition.CenterScreen };
            main.LoadPlaceInto(window);
            ShowWaitingWindow(main, AnyAppWindow, window);
        }

        // The calendar shortcut's window, where the calendar was last, until the page opens it.
        private static void ShowWaitingCalendarWindow(MainForm main)
        {
            var (x, y, width, height) = AppSettingsRegistry.GetPopupBounds(CalendarShortcutWindowName, 1040, 760);
            var window = new Form
            {
                Text = "",
                Icon = main.Icon,
                ShowInTaskbar = true,
                RightToLeft = RightToLeft.Yes,
                RightToLeftLayout = true,
                StartPosition = x == -1 ? FormStartPosition.CenterScreen : FormStartPosition.Manual,
                ClientSize = new Size(width, height),
            };
            if (x != -1) window.Location = new Point(x, y);
            window.Controls.Add(AppViewer.CreateStartupSplash(AppSettingsRegistry.GetDarkMode()));
            if (x != -1 && AppViewer.TryGetPopupSnap(CalendarShortcutWindowName, out Rectangle snapped, out Rectangle free))
                ScreenDocking.ShowSnapped(window, snapped, free, () => ShowWaitingWindow(main, CalendarShortcutWindowName, window));
            else ShowWaitingWindow(main, CalendarShortcutWindowName, window);
        }

        private static void ShowWaitingWindow(MainForm main, string name, Form window)
        {
            main.WaitingWindows[name] = window;
            // Closed by the reader before the page took it over: that window is simply gone (closing
            // the last one quits, PageWindowForm).
            window.FormClosed += (s, e) =>
            {
                if (!main.WaitingWindows.TryGetValue(name, out Form w) || w != window) return; // taken over
                main.WaitingWindows.Remove(name);
                // The calendar's window was all there was: closing it quits, as it would once open.
                if (!(window is PageWindowForm) && main.WaitingWindows.Count == 0) CloseHiddenMainIfNothingLeft(main);
            };
            window.Show();
        }

        /// <summary>The waiting window for the page's app window <paramref name="key"/>: its own, else any app window waiting.</summary>
        private static PageWindowForm TakeWaitingAppWindow(MainForm main, string key)
        {
            string name = AppWindowName + key;
            if (!main.WaitingWindows.ContainsKey(name))
            {
                if (PlacesBeforeReload[main].Exists(p => p.WindowKey == key)) return null; // it has a place of its own
                name = main.WaitingWindows.Keys.FirstOrDefault(IsAppWindowName);
            }
            return name == null ? null : TakeWaitingWindow(main, name) as PageWindowForm;
        }

        private static Form TakeWaitingWindow(MainForm main, string name)
        {
            if (name == null || !main.WaitingWindows.TryGetValue(name, out Form window)) return null;
            main.WaitingWindows.Remove(name);
            return window.IsDisposed ? null : window;
        }

        /// <summary>The page has drawn: windows it did not open again close.</summary>
        private static void CloseUnclaimedWaitingWindows(MainForm main)
        {
            foreach (Form window in main.WaitingWindows.Values.ToList()) CloseWaitingWindow(window);
            main.WaitingWindows.Clear();
        }

        private static void CloseWaitingWindow(Form window)
        {
            if (window is PageWindowForm page) page.ClosingByPage = true;
            if (!window.IsDisposed) window.Close();
        }

        /// <summary>Where a page window is: its free place, and whether it is maximized or snapped apart from that.</summary>
        private sealed class PagePlace
        {
            public string WindowKey;
            public Rectangle Bounds;
            public bool Maximized;
            public Rectangle SnapZone; // empty when not snapped
        }

        private static PagePlace PlaceOf(PageWindowForm window)
        {
            bool maximized = ScreenDocking.IsMaximizedWhenShown(window);
            Rectangle snapped = Rectangle.Empty, free = Rectangle.Empty;
            bool isSnapped = !maximized && ScreenDocking.TryGetSnap(window, out snapped, out free);
            return new PagePlace
            {
                WindowKey = window.WindowKey,
                Bounds = isSnapped ? free : window.WindowState == FormWindowState.Normal ? window.Bounds : window.RestoreBounds,
                Maximized = maximized,
                SnapZone = isSnapped ? snapped : Rectangle.Empty,
            };
        }

        /// <summary>The windows of this page on screen now and where each is, as <see cref="ParseLayout"/> reads them.</summary>
        private static string LayoutOf(MainForm main, List<string> keys)
        {
            var entries = new List<string>();
            foreach (PageWindowForm window in PageWindows)
            {
                // A window the reader just closed is hidden for a moment (PageWindowForm.CloseWhenAnotherWindowStays): when the app quits it still comes back.
                if (window.PageOwner != main || window.IsDisposed || (!window.Visible && !PageWindowsClosing.Contains(window)) || window.WindowKey == null) continue;
                PagePlace place = PlaceOf(window);
                Rectangle normal = place.Bounds, snapped = place.SnapZone;
                int state = place.Maximized ? 1 : snapped.IsEmpty ? 0 : 2;
                // Snapped: its free place, and after it the place it is snapped to.
                string snap = state != 2 ? "" : string.Format(CultureInfo.InvariantCulture, ",{0},{1},{2},{3}", snapped.X, snapped.Y, snapped.Width, snapped.Height);
                keys.Add(window.WindowKey);
                entries.Add(string.Format(CultureInfo.InvariantCulture, "{0}@{1},{2},{3},{4},{5}",
                    AppWindowName + window.WindowKey, normal.X, normal.Y, normal.Width, normal.Height, state) + snap);
            }
            return string.Join("|", entries);
        }

        /// <summary>The windows of a saved layout (<see cref="LayoutOf"/>).</summary>
        private static List<PagePlace> ParseLayout(string layout)
        {
            var places = new List<PagePlace>();
            foreach (string entry in layout.Split('|'))
            {
                if (!TryParseStartupWindow(entry, out string name, out Rectangle bounds, out bool maximized, out Rectangle snapZone)) continue;
                if (!name.StartsWith(AppWindowName, StringComparison.Ordinal)) continue;
                places.Add(new PagePlace { WindowKey = name.Substring(AppWindowName.Length), Bounds = bounds, Maximized = maximized, SnapZone = snapZone });
            }
            return places;
        }

        /// <summary>The app quits: the windows of this page on screen now come back first, next start.</summary>
        private static void RememberStartupWindows(MainForm main)
        {
            var keys = new List<string>();
            string layout = LayoutOf(main, keys);
            DeleteForgottenSnapshots(keys);
            SaveStartupWindows(main, layout);
        }

        /// <summary>Also when the workspace changes: after a crash the next start must not take the windows of the one left for its own.</summary>
        private static void SaveStartupWindows(MainForm main, string layout)
        {
            try { AppSettingsRegistry.SetStartupWindows(main.WindowId, layout); }
            catch (Exception) { /* registry unwritable: the next start shows one window */ }
        }

        private static bool TryParseStartupWindow(string entry, out string name, out Rectangle bounds, out bool maximized, out Rectangle snapZone)
        {
            name = null; bounds = snapZone = Rectangle.Empty; maximized = false;
            int at = entry.IndexOf('@');
            if (at <= 0) return false;
            string[] p = entry.Substring(at + 1).Split(',');
            if (p.Length != 5 && p.Length != 9) return false;
            int[] n = new int[p.Length];
            for (int i = 0; i < n.Length; i++)
                if (!int.TryParse(p[i], NumberStyles.Integer, CultureInfo.InvariantCulture, out n[i])) return false;
            if (n[2] <= 0 || n[3] <= 0) return false;
            name = entry.Substring(0, at);
            bounds = new Rectangle(n[0], n[1], n[2], n[3]);
            maximized = n[4] == 1;
            if (n.Length == 9 && n[4] == 2 && n[7] > 0 && n[8] > 0) snapZone = new Rectangle(n[5], n[6], n[7], n[8]);
            // A place on a screen no longer there: centred on the main screen instead.
            Rectangle place = bounds;
            if (!Screen.AllScreens.Any(s => s.WorkingArea.IntersectsWith(place)))
            {
                Rectangle area = Screen.PrimaryScreen.WorkingArea;
                bounds = new Rectangle(area.Left + Math.Max(0, (area.Width - bounds.Width) / 2),
                    area.Top + Math.Max(0, (area.Height - bounds.Height) / 2), Math.Min(bounds.Width, area.Width), Math.Min(bounds.Height, area.Height));
            }
            return true;
        }
    }
}
