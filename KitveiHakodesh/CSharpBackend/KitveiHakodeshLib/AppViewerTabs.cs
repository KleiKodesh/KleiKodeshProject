using System;
using System.Collections.Generic;
using System.Drawing;
using System.Text.Json;

namespace KitveiHakodeshLib
{
    /// <summary>A single Vue tab as reported by the frontend tab mirror.</summary>
    public class MirroredTabInfo
    {
        public string Id { get; set; }
        public string Title { get; set; }
        /// <summary>
        /// Which favicon this tab shows ("book", "pdf", …). Looked up in the icon set Vue
        /// sends separately via 'tabIcons'; empty or unknown means draw no icon.
        /// </summary>
        public string IconKey { get; set; }
    }

    /// <summary>A step of a tab dragged off the page-drawn strip ('tabDrag').</summary>
    public class PageTabDragEventArgs : EventArgs
    {
        public PageTabDragEventArgs(string windowKey, string tabId, string phase)
        {
            WindowKey = windowKey;
            TabId = tabId;
            Phase = phase;
        }

        public string WindowKey { get; }
        public string TabId { get; }
        /// <summary>started, moved, returned, cancelled or dropped.</summary>
        public string Phase { get; }
    }

    /// <summary>A page strip's tab midpoints, device px from the page's left edge, in strip order ('stripLayout').</summary>
    public class PageStripLayoutEventArgs : EventArgs
    {
        public PageStripLayoutEventArgs(string windowKey, double[] midpoints, bool rtl)
        {
            WindowKey = windowKey;
            Midpoints = midpoints;
            Rtl = rtl;
        }

        public string WindowKey { get; }
        public double[] Midpoints { get; }
        public bool Rtl { get; }
    }

    /// <summary>The rasterized favicon set from Vue, keyed by icon name.</summary>
    public class TabIconsChangedEventArgs : EventArgs
    {
        public TabIconsChangedEventArgs(IReadOnlyDictionary<string, Image> icons)
        {
            Icons = icons;
        }

        public IReadOnlyDictionary<string, Image> Icons { get; }
    }

    /// <summary>Full snapshot of the Vue tab store, sent via the 'tabsChanged' bridge action.</summary>
    public class TabsStateChangedEventArgs : EventArgs
    {
        public TabsStateChangedEventArgs(IReadOnlyList<MirroredTabInfo> tabs, string windowKey = "")
        {
            Tabs = tabs;
            WindowKey = windowKey ?? "";
        }

        /// <summary>
        /// The app window these tabs belong to: "" for the viewer's own window, else an extra
        /// window the page opened and draws itself (AppWindowRequested).
        /// </summary>
        public string WindowKey { get; }

        public IReadOnlyList<MirroredTabInfo> Tabs { get; }
    }

    // Tab mirroring between the Vue tab store and each window's hidden native tab list.
    //
    // Vue is the source of truth and draws the strip: it pushes full snapshots via the
    // 'tabsChanged' action whenever its tab list changes. The native copy serves screen
    // docking (the dragged tab's title and icon, the window's tab count).
    public partial class AppViewer
    {
        /// <summary>Raised on the UI thread whenever Vue reports a new tab snapshot.</summary>
        public event EventHandler<TabsStateChangedEventArgs> TabsStateChanged;

        /// <summary>
        /// Raised on the UI thread when Vue sends its rasterized favicon set — once at
        /// startup and again on a DPI change.
        /// </summary>
        public event EventHandler<TabIconsChangedEventArgs> TabIconsChanged;

        private void HandleTabsChanged(JsonElement root, string id)
        {
            _bridge.Reply(id, new { });

            var tabs = new List<MirroredTabInfo>();
            if (root.TryGetProperty("tabs", out var arr) && arr.ValueKind == JsonValueKind.Array)
            {
                foreach (var t in arr.EnumerateArray())
                {
                    string tabId = t.TryGetProperty("id", out var i) ? i.GetString() : null;
                    if (string.IsNullOrEmpty(tabId)) continue;
                    tabs.Add(new MirroredTabInfo
                    {
                        Id = tabId,
                        Title = t.TryGetProperty("title", out var ti) ? (ti.GetString() ?? "") : "",
                        IconKey = t.TryGetProperty("iconKey", out var ik) ? (ik.GetString() ?? "") : "",
                    });
                }
            }

            string windowKey = root.TryGetProperty("windowKey", out var w) && w.ValueKind == JsonValueKind.String ? w.GetString() : "";
            var state = new TabsStateChangedEventArgs(tabs, windowKey);
            _lastTabsStates[state.WindowKey] = state;
            TabsStateChanged?.Invoke(this, state);
        }

        // The last snapshot per app window: a window's strip may be made after its first one came.
        private readonly Dictionary<string, TabsStateChangedEventArgs> _lastTabsStates = new Dictionary<string, TabsStateChangedEventArgs>();

        /// <summary>An extra app window closed: its last tab snapshot goes.</summary>
        public void ForgetTabsState(string windowKey) => _lastTabsStates.Remove(windowKey ?? "");

        /// <summary>The page's last tab snapshot for an app window ("" = this viewer's own), or null.</summary>
        public TabsStateChangedEventArgs LastTabsState(string windowKey)
            => _lastTabsStates.TryGetValue(windowKey ?? "", out var state) ? state : null;

        /// <summary>The page's last favicon set, or null before the first one came.</summary>
        public IReadOnlyDictionary<string, Image> LastTabIcons { get; private set; }

        /// <summary>
        /// Vue's rasterized favicon set, keyed by icon name. Sent once per session and
        /// again whenever the device pixel ratio changes, so the bitmaps always match the
        /// size the strip draws them at.
        /// </summary>
        private void HandleTabIcons(JsonElement root, string id)
        {
            _bridge.Reply(id, new { });

            var icons = new Dictionary<string, Image>();
            if (root.TryGetProperty("icons", out var arr) && arr.ValueKind == JsonValueKind.Array)
            {
                foreach (var entry in arr.EnumerateArray())
                {
                    string key = entry.TryGetProperty("key", out var k) ? k.GetString() : null;
                    string png = entry.TryGetProperty("png", out var p) ? p.GetString() : null;
                    if (string.IsNullOrEmpty(key) || string.IsNullOrEmpty(png)) continue;

                    // "data:image/png;base64,...." — take what follows the comma.
                    int comma = png.IndexOf(',');
                    if (comma >= 0) png = png.Substring(comma + 1);

                    try
                    {
                        byte[] bytes = Convert.FromBase64String(png);
                        // The stream must stay alive for the Image's lifetime (GDI+ reads
                        // lazily), so no using block here.
                        icons[key] = Image.FromStream(new System.IO.MemoryStream(bytes));
                    }
                    catch
                    {
                        // A malformed icon just means that tab draws without one.
                    }
                }
            }

            if (icons.Count == 0) return;
            LastTabIcons = icons;

            if (InvokeRequired)
                Invoke(new Action(() => TabIconsChanged?.Invoke(this, new TabIconsChangedEventArgs(icons))));
            else
                TabIconsChanged?.Invoke(this, new TabIconsChangedEventArgs(icons));
        }

        /// <summary>
        /// Moves a tab into another window this page draws - live, nothing reloads:
        /// <paramref name="windowKey"/> "" is this viewer's own window, null a new window.
        /// </summary>
        public void MoveTabToAppWindow(string tabId, string windowKey, int position)
            => _bridge?.PushEvent(new { @event = "moveTabToAppWindow", tabId, windowKey, position });

        /// <summary>The reader closed a window this page draws: the page closes its tabs, then the window.</summary>
        public void CloseAppWindow(string windowKey)
            => _bridge?.PushEvent(new { @event = "closeAppWindow", windowKey });

        /// <summary>Opens another window of this page, with a new tab in it.</summary>
        public void OpenNewAppWindow()
            => _bridge?.PushEvent(new { @event = "openNewAppWindow" });

        // ── Page-drawn strip: the window's caption-button corner ────────────────────
        //
        // The page draws the tab strip and must leave the caption buttons' corner free.
        // Each window reports its corner (device px) whenever it changes; the last one per
        // window is kept so a page that loads later can ask for all of them (captionAreas).

        private readonly Dictionary<string, object> _captionAreas = new Dictionary<string, object>();

        /// <summary>
        /// Tells the page the caption-button corner of app window <paramref name="windowKey"/>
        /// ("" = this viewer's own): its width and height in device pixels, and whether the window
        /// is maximized (no top resize band then).
        /// </summary>
        public void NotifyCaptionArea(string windowKey, double width, double height, bool maximized, bool onLeft)
        {
            var area = new { windowKey = windowKey ?? "", width, height, maximized, onLeft };
            lock (_captionAreas) _captionAreas[windowKey ?? ""] = area;
            _bridge?.PushEvent(new { @event = "captionArea", windowKey = windowKey ?? "", width, height, maximized, onLeft });
        }

        /// <summary>A closed window's corner is dropped.</summary>
        // Written on the UI thread, read on the bridge's (HandleCaptionAreas): locked.
        public void ForgetCaptionArea(string windowKey) { lock (_captionAreas) _captionAreas.Remove(windowKey ?? ""); }

        /// <summary>A page-strip tab drag step outside its strip ('tabDrag'): started, moved, returned, cancelled, dropped.</summary>
        public event EventHandler<PageTabDragEventArgs> PageTabDragged;

        /// <summary>A page strip's tab midpoints changed ('stripLayout'), for drops onto it.</summary>
        public event EventHandler<PageStripLayoutEventArgs> PageStripLayoutChanged;

        private void HandleTabDrag(JsonElement root, string id)
        {
            _bridge.Reply(id, new { });
            var args = new PageTabDragEventArgs(
                root.TryGetProperty("windowKey", out var w) ? (w.GetString() ?? "") : "",
                root.TryGetProperty("tabId", out var t) ? (t.GetString() ?? "") : "",
                root.TryGetProperty("phase", out var p) ? (p.GetString() ?? "") : "");
            RaiseOnUi(() => PageTabDragged?.Invoke(this, args));
        }

        private void HandleStripLayout(JsonElement root, string id)
        {
            _bridge.Reply(id, new { });
            var mids = new List<double>();
            if (root.TryGetProperty("midpoints", out var arr) && arr.ValueKind == JsonValueKind.Array)
                foreach (var m in arr.EnumerateArray()) if (m.TryGetDouble(out double v)) mids.Add(v);
            var args = new PageStripLayoutEventArgs(
                root.TryGetProperty("windowKey", out var w) ? (w.GetString() ?? "") : "",
                mids.ToArray(),
                root.TryGetProperty("rtl", out var r) && r.ValueKind == JsonValueKind.True);
            RaiseOnUi(() => PageStripLayoutChanged?.Invoke(this, args));
        }

        private void RaiseOnUi(Action raise)
        {
            if (InvokeRequired) BeginInvoke(raise);
            else raise();
        }

        /// <summary>
        /// Set by the host: takes the saved layout of the workspace the page is about to reload into (null when it has
        /// none: its window opens where the reader is) and gives back that of the windows open now ('swapWindowLayout').
        /// </summary>
        public Func<string, string> SwapWindowLayout { get; set; }

        private void HandleSwapWindowLayout(JsonElement root, string id)
        {
            string next = root.TryGetProperty("next", out var n) ? n.GetString() : null;
            RaiseOnUi(() => _bridge.Reply(id, new { current = SwapWindowLayout?.Invoke(string.IsNullOrEmpty(next) ? null : next) ?? "" }));
        }

        /// <summary>
        /// Set by the host: the page starts in another workspace than the app was closed in. Takes that workspace's saved
        /// layout (null when it has none) for the windows waiting on screen, and gives back the layout the app was closed with
        /// ('swapStartupLayout').
        /// </summary>
        public Func<string, string> SwapStartupLayout { get; set; }

        private void HandleSwapStartupLayout(JsonElement root, string id)
        {
            string next = root.TryGetProperty("next", out var n) ? n.GetString() : null;
            RaiseOnUi(() => _bridge.Reply(id, new { current = SwapStartupLayout?.Invoke(next ?? "") ?? "" }));
        }

        /// <summary>
        /// Set by the host: brings the page's app window of this key to the front ('raiseAppWindow': something opened
        /// from outside is shown in a window other than the one the host raised).
        /// </summary>
        public Action<string> RaiseAppWindow { get; set; }

        private void HandleRaiseAppWindow(JsonElement root, string id)
        {
            string key = root.TryGetProperty("windowKey", out var k) ? k.GetString() : null;
            RaiseOnUi(() => { RaiseAppWindow?.Invoke(key ?? ""); _bridge.Reply(id, new { ok = true }); });
        }

        private void HandleCaptionAreas(string id)
        {
            List<object> areas;
            lock (_captionAreas) areas = new List<object>(_captionAreas.Values);
            _bridge.Reply(id, new { areas });
        }
    }
}
