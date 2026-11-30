using System;
using System.Collections.Generic;

namespace DocConvertLib
{
    /// <summary>
    /// An error this library catches and handles (it carries on) still reaches the page's console in
    /// full: it queues here, Core's HandledErrorLog collects it with its own queue, and the service
    /// sends it with its next reply. Never swallow an exception silently - report it here.
    /// </summary>
    public static class HandledErrors
    {
        private const int MaxQueued = 200;
        private static readonly object Gate = new object();
        private static readonly Queue<string> Queued = new Queue<string>();

        /// <summary>Report a handled exception: where it happened and the whole exception.</summary>
        public static void Report(string where, Exception ex)
        {
            string text = "DocConvertLib " + where + ": " + (ex == null ? "(no exception)" : ex.ToString());
            lock (Gate)
            {
                if (Queued.Count >= MaxQueued) Queued.Dequeue();
                Queued.Enqueue(text);
            }
        }

        /// <summary>The queued reports, oldest first, and the queue emptied (empty when none).</summary>
        public static List<string> Drain()
        {
            lock (Gate)
            {
                var all = new List<string>(Queued);
                Queued.Clear();
                return all;
            }
        }
    }
}
