using System;
using System.Collections.Generic;
using System.Diagnostics;

namespace KitveiHakodeshLib.Bridge
{
    /// <summary>
    /// Errors inside the app that have no request to answer (a background task, an event handler, a
    /// best-effort cleanup): every one reaches the page's console in full (JsBridge prints the
    /// "hostError" event). Errors before a page exists wait in a short queue and go out once a page's
    /// bridge attaches. Also written to the debug output.
    /// </summary>
    public static class HostErrorLog
    {
        private const int MaxQueued = 200;
        private static readonly object Gate = new object();
        private static readonly List<WebBridge> Bridges = new List<WebBridge>();
        private static readonly Queue<object> Queued = new Queue<object>();
        [ThreadStatic] private static bool _reporting;

        // Core files the app compiles (linked) report their handled errors here too.
        // So do the tab strip's (FluentChromeTabs).
        static HostErrorLog()
        {
            KitveiHakodesh.Core.Common.HandledErrorLog.Sink = Report;
            KitveiHakodeshLib.AppWindow.ChromeTabsHandledErrors.Sink = Report;
            foreach (var early in KitveiHakodeshLib.AppWindow.ChromeTabsHandledErrors.Drain()) Report(early.Key, early.Value);
        }

        /// <summary>Report an exception that is otherwise handled (the caller carries on).</summary>
        public static void Report(string where, Exception ex) =>
            Report(where, ex?.Message ?? "(no exception)", ex?.ToString());

        /// <summary>Report a failure that is not an exception.</summary>
        public static void Report(string where, string error, string detail = null)
        {
            Debug.WriteLine("[host error] " + where + ": " + (detail ?? error));
            // A failure while sending a report (the bridge being torn down) must not report itself again.
            if (_reporting) return;
            _reporting = true;
            try
            {
                var payload = new { @event = "hostError", where, error, detail };
                WebBridge[] targets;
                lock (Gate)
                {
                    targets = Bridges.ToArray();
                    if (targets.Length == 0)
                    {
                        if (Queued.Count >= MaxQueued) Queued.Dequeue();
                        Queued.Enqueue(payload);
                        return;
                    }
                }
                foreach (var b in targets) b.PushEvent(payload);
            }
            catch (Exception sendFailed) { Debug.WriteLine("[host error] report not sent: " + sendFailed); }
            finally { _reporting = false; }
        }

        /// <summary>A page's bridge: gets the queued reports now and every later one.</summary>
        public static void Attach(WebBridge bridge)
        {
            object[] backlog;
            lock (Gate)
            {
                if (!Bridges.Contains(bridge)) Bridges.Add(bridge);
                backlog = Queued.ToArray();
                Queued.Clear();
            }
            foreach (var p in backlog) bridge.PushEvent(p);
            // Linked Core code that reported before this class first ran (the Sink was not set yet).
            var early = KitveiHakodesh.Core.Common.HandledErrorLog.Drain();
            if (early != null) foreach (var text in early) Report("core (before the page)", text);
        }

        /// <summary>The page's view is closing.</summary>
        public static void Detach(WebBridge bridge)
        {
            lock (Gate) Bridges.Remove(bridge);
        }
    }
}
