using Microsoft.Web.WebView2.WinForms;
using System;
using System.Collections.Generic;
using System.Text.Json;

namespace KitveiHakodeshLib
{
    /// <summary>
    /// The app zoom as the browser's own page zoom, like Ctrl+Plus in a browser: menus and dialogs,
    /// measured positions and vh/vw all scale together. WebView2 zooms each view apart, so the page's
    /// zoom is set on the main view and on every window the page opened.
    /// </summary>
    public partial class AppViewer
    {
        private double _pageZoom = 1;

        /// <summary>The page's app zoom (1 = 100%).</summary>
        public double PageZoom => _pageZoom;

        /// <summary><see cref="PageZoom"/> changed: for what the host draws beside the page (the caption buttons).</summary>
        public event EventHandler PageZoomChanged;

        private readonly List<WebView2> _popupViews = new List<WebView2>();

        /// <summary>'setPageZoom': the page's app zoom, sent when it loads and on every change.</summary>
        private void HandleSetPageZoom(JsonElement root, string id)
        {
            _bridge.Reply(id, new { });
            if (!root.TryGetProperty("zoom", out var value) || !value.TryGetDouble(out double zoom) || zoom < 0.25 || zoom > 5) return;
            RaiseOnUi(() =>
            {
                _pageZoom = zoom;
                if (!_webView.IsDisposed) _webView.ZoomFactor = zoom;
                foreach (var view in _popupViews) view.ZoomFactor = zoom;
                PageZoomChanged?.Invoke(this, EventArgs.Empty);
            });
        }

        /// <summary>A window the page opened: given the zoom now, and each later change until it closes.</summary>
        private void FollowPageZoom(WebView2 popupView)
        {
            popupView.ZoomFactor = _pageZoom;
            _popupViews.Add(popupView);
            popupView.Disposed += (s, e) => _popupViews.Remove(popupView);
        }
    }
}
