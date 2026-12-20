using System;
using System.Threading;

namespace KitveiHakodeshLib.Bridge
{
    /// <summary>
    /// Timing of the service calls the relay forwards, for the speed rig (e2e-hosted/speed-audit.mjs).
    /// Every time is wall-clock Unix ms, so it lines up with the page's (performance.timeOrigin + now)
    /// and the service's ([ipc-timing] in its logs\service.log).
    /// <list type="bullet">
    ///   <item>One "[ipc-relay]" line per call in logs\pdf-open.log: when the event reached the UI thread,
    ///   when the pipe call started and ended (off the UI thread), and when the response was handed back
    ///   to WebView2 (on the UI thread). The first <see cref="MaxCalls"/> calls only.</item>
    ///   <item>"[ui-lag]" lines: the UI thread was asked to run something every 20 ms; each time it took
    ///   more than 40 ms to get to it, when and how long. For the first <see cref="ProbeSeconds"/> s only.</item>
    /// </list>
    /// </summary>
    internal static class RelayTiming
    {
        private const int MaxCalls = 3000;
        private const int ProbeSeconds = 90;
        private static int _logged;

        public static long Now() { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }

        public static bool On { get { return Volatile.Read(ref _logged) < MaxCalls; } }

        public static void Call(string op, long eventAt, long pipeStart, long pipeEnd, long handedBack, int bytes)
        {
            if (Interlocked.Increment(ref _logged) > MaxCalls) return;
            PdfOpenLog.Log("ipc-relay", op + " event " + eventAt + " pipe " + pipeStart + "-" + pipeEnd +
                " handed " + handedBack + " (ui wait before pipe " + (pipeStart - eventAt) + " ms, pipe " + (pipeEnd - pipeStart) +
                " ms, ui wait after " + (handedBack - pipeEnd) + " ms, " + bytes + " bytes)");
        }

        /// <summary>Starts the UI-thread lag probe on <paramref name="ui"/> (the relay's UI context); one per process.</summary>
        public static void StartUiLagProbe(SynchronizationContext ui)
        {
            if (Interlocked.Exchange(ref _probeStarted, 1) == 1) return;
            long until = Now() + ProbeSeconds * 1000L;
            int pending = 0;
            Timer timer = null;
            timer = new Timer(_ =>
            {
                long asked = Now();
                if (asked > until) { timer.Dispose(); return; }
                if (Interlocked.Exchange(ref pending, 1) == 1) return; // the last one has not run yet
                ui.Post(__ =>
                {
                    long ran = Now();
                    Volatile.Write(ref pending, 0);
                    if (ran - asked > 40) PdfOpenLog.Log("ui-lag", "asked " + asked + " ran " + ran + " (" + (ran - asked) + " ms)");
                }, null);
            }, null, 20, 20);
            _probe = timer; // kept reachable until it disposes itself
        }
        private static int _probeStarted;
        private static Timer _probe;
    }
}
