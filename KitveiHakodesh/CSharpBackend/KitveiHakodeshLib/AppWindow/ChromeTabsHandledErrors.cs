using System;
using System.Collections.Generic;

namespace KitveiHakodeshLib.AppWindow
{
    /// <summary>
    /// An error this library catches and carries on from still reaches the host: the host sets
    /// <see cref="Sink"/> (the Kitvei Hakodesh app prints it in its page console); until then
    /// reports wait in a short queue that <see cref="Drain"/> empties. Never swallow an exception
    /// silently unless on purpose (then say why in a comment).
    /// </summary>
    public static class ChromeTabsHandledErrors
    {
        private const int MaxQueued = 200;
        private static readonly object Gate = new object();
        private static readonly Queue<KeyValuePair<string, Exception>> Queued = new Queue<KeyValuePair<string, Exception>>();

        /// <summary>Set by the host to receive each report (where, exception).</summary>
        public static Action<string, Exception> Sink { get; set; }

        /// <summary>Report a handled exception.</summary>
        public static void Report(string where, Exception ex)
        {
            var sink = Sink;
            if (sink != null) { sink(where, ex); return; }
            lock (Gate)
            {
                if (Queued.Count >= MaxQueued) Queued.Dequeue();
                Queued.Enqueue(new KeyValuePair<string, Exception>(where, ex));
            }
        }

        /// <summary>The queued reports, oldest first, and the queue emptied.</summary>
        public static List<KeyValuePair<string, Exception>> Drain()
        {
            lock (Gate)
            {
                var all = new List<KeyValuePair<string, Exception>>(Queued);
                Queued.Clear();
                return all;
            }
        }
    }
}
