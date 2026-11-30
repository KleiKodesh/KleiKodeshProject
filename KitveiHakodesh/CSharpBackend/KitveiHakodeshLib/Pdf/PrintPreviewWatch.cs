using System;
using System.Collections.Generic;
using System.Text.Json;
using KitveiHakodeshLib.Bridge;
using Microsoft.Web.WebView2.Core;

namespace KitveiHakodeshLib
{
    /// <summary>
    /// Tells the page when the browser's print preview closes (printed, cancelled, Esc, window closed).
    ///
    /// The page has no signal of its own (measured, WebView2 158): window.print() returns at once with the preview
    /// still up, and afterprint goes to the built-in PDF viewer inside the print frame, never to the page (Chromium
    /// sends it to the frame that started the print; for a PDF that is the viewer's own page). Focus coming back to the
    /// frame was measured unreliable (it came in 2 runs, in none of 3 others). The preview itself is a page of the
    /// browser (edge://print/...): the DevTools Target domain reports it, created and destroyed, from any view of the
    /// browser - destroyed within milliseconds of every close, also while the window is minimized (measured).
    /// So the main view watches the browser's targets and pushes "printPreviewClosed" when a print-preview target goes;
    /// the page removes its print frame then (PdfReaderView printViaFrame). Never throws.
    /// </summary>
    internal static class PrintPreviewWatch
    {
        public static void Start(CoreWebView2 core, WebBridge bridge)
        {
            try
            {
                var previews = new HashSet<string>();
                void Note(string json, bool destroyed)
                {
                    try
                    {
                        using (var doc = JsonDocument.Parse(json))
                        {
                            var root = doc.RootElement;
                            if (destroyed)
                            {
                                string id = root.GetProperty("targetId").GetString();
                                if (id == null || !previews.Remove(id)) return;
                                PdfOpenLog.Log("print", "print preview closed, still open: " + previews.Count);
                                bridge.PushEvent(new { @event = "printPreviewClosed", stillOpen = previews.Count });
                                return;
                            }
                            var info = root.GetProperty("targetInfo");
                            string url = info.TryGetProperty("url", out var u) ? u.GetString() ?? "" : "";
                            // The preview page starts as about:blank and is renamed to edge://print/ (targetInfoChanged).
                            if (!url.StartsWith("edge://print", StringComparison.OrdinalIgnoreCase) &&
                                !url.StartsWith("chrome://print", StringComparison.OrdinalIgnoreCase)) return;
                            if (info.TryGetProperty("type", out var t) && t.GetString() != "page") return;
                            if (previews.Add(info.GetProperty("targetId").GetString())) PdfOpenLog.Log("print", "print preview open");
                        }
                    }
                    catch (Exception ex) { PdfOpenLog.LogException("print", "print preview target event", ex); }
                }
                core.GetDevToolsProtocolEventReceiver("Target.targetCreated").DevToolsProtocolEventReceived += (s, e) => Note(e.ParameterObjectAsJson, false);
                core.GetDevToolsProtocolEventReceiver("Target.targetInfoChanged").DevToolsProtocolEventReceived += (s, e) => Note(e.ParameterObjectAsJson, false);
                core.GetDevToolsProtocolEventReceiver("Target.targetDestroyed").DevToolsProtocolEventReceived += (s, e) => Note(e.ParameterObjectAsJson, true);
                var _ = core.CallDevToolsProtocolMethodAsync("Target.setDiscoverTargets", "{\"discover\":true}");
            }
            catch (Exception ex) { PdfOpenLog.LogException("print", "PrintPreviewWatch.Start", ex); }
        }
    }
}
