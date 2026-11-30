using Microsoft.Web.WebView2.WinForms;
using System;
using System.Windows.Forms;

namespace KitveiHakodeshLib.Bridge
{
    /// <summary>
    /// Thin wrapper around the WebView2 postMessage API.
    /// Passed to each handler so they can reply to JS without depending on AppViewer.
    /// </summary>
    public class WebBridge
    {
        private readonly WebView2 _webView;
        private readonly Control _control;

        public WebBridge(WebView2 webView, Control control)
        {
            _webView = webView;
            _control = control;
        }

        public void Reply(string id, object payload)
        {
            string json = JsonPayloadWriter.ToJson(payload);
            string withId = json.Length > 2
                ? "{\"id\":\"" + id + "\"," + json.Substring(1)
                : "{\"id\":\"" + id + "\"}";
            Post(withId);
        }

        /// <summary>A failed request: the short message for the page, and the full exception (type, stack,
        /// inner exceptions) that the page prints to its console.</summary>
        public void ReplyError(string id, Exception ex) =>
            Reply(id, new { error = ex.Message, detail = ex.ToString() });

        public void PushEvent(object payload)
        {
            Post(JsonPayloadWriter.ToJson(payload));
        }

        private void Post(string json)
        {
            if (_control.IsDisposed || _webView.IsDisposed) return;

            void Send()
            {
                try
                {
                    if (!_control.IsDisposed && !_webView.IsDisposed && _webView.CoreWebView2 != null)
                        _webView.CoreWebView2.PostWebMessageAsJson(json);
                }
                catch (Exception ex) { /* WebView2 torn down during shutdown */ HostErrorLog.Report("WebBridge.Post", ex); }
            }

            try
            {
                // BeginInvoke, not Invoke: a background caller must not block on a busy
                // UI thread — accelerator keys (Ctrl+Tab etc.) are serviced by that same
                // thread and any queued work directly delays keyboard input delivery.
                if (_control.InvokeRequired)
                    _control.BeginInvoke(new Action(Send));
                else
                    Send();
            }
            catch (Exception ex) { /* Control disposed between check and invoke */ HostErrorLog.Report("WebBridge.Post", ex); }
        }
    }
}
