using System;
using System.Collections.Generic;

namespace KitveiHakodesh.Core.Common
{
    /// <summary>
    /// An error that is caught and handled (the code carries on: a best-effort cleanup, a probe, a
    /// fallback) still reaches the page's console in full. Core and the service report here instead
    /// of swallowing; the service sends the queue with its next reply (<see cref="Drain"/>) and the
    /// page prints each one. The desktop app compiles this file too (linked) and sets <see cref="Sink"/>
    /// to send each report to its page at once.
    /// </summary>
    public static class HandledErrorLog
    {
        private const int MaxQueued = 200;
        private static readonly object Gate = new object();
        private static readonly Queue<string> Queued = new Queue<string>();

        /// <summary>Set by a host that shows reports itself (the desktop app); otherwise they queue.</summary>
        public static Action<string, Exception>? Sink { get; set; }

        /// <summary>Report a handled exception: where it happened and the whole exception.</summary>
        public static void Report(string where, Exception ex)
        {
            var sink = Sink;
            if (sink != null) { sink(where, ex); return; }
            string text = where + ": " + (ex?.ToString() ?? "(no exception)");
            lock (Gate)
            {
                if (Queued.Count >= MaxQueued) Queued.Dequeue();
                Queued.Enqueue(text);
            }
        }

        /// <summary>The queued reports, oldest first, and the queue emptied; null when there are none.</summary>
        public static List<string>? Drain()
        {
            lock (Gate)
            {
                if (Queued.Count == 0) return null;
                var all = new List<string>(Queued);
                Queued.Clear();
                return all;
            }
        }
    }
}
