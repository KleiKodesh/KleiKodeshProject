using System.Diagnostics;
using KitveiHakodeshService.Diagnostics;

namespace KitveiHakodeshService.Ipc;

/// <summary>
/// Startup timing of the pipe requests, for the speed rig (e2e-hosted/speed-audit.mjs): per request,
/// in ms since the process started, when its connection was accepted, when its handler began, when
/// the request was read, answered and written, and how many were in the dispatcher at once. One line
/// each in logs\service.log ("[ipc-timing]"), for the first <see cref="MaxRequests"/> requests only.
/// </summary>
internal static class IpcTiming
{
    private const int MaxRequests = 300;
    private static readonly DateTime ProcessStartUtc = Process.GetCurrentProcess().StartTime.ToUniversalTime();
    private static int _logged;
    private static int _inDispatch;

    public static double Now() => (DateTime.UtcNow - ProcessStartUtc).TotalMilliseconds;

    public static void Log(string what) => ServiceFileLog.Log($"[ipc-timing] {what} at {Now():F0} ms");

    /// <summary>Null once the first MaxRequests requests are logged: no cost after startup.</summary>
    public static Request? Begin(byte[] request, double acceptedAt, double startedAt)
    {
        if (Volatile.Read(ref _logged) >= MaxRequests) return null;
        string op;
        try { op = MessagePack.MessagePackSerializer.Deserialize<RpcRequest>(request, MsgPack.Options)?.Op ?? "?"; }
        catch { op = "?"; }
        return new Request(op, acceptedAt, startedAt, Now(), Interlocked.Increment(ref _inDispatch));
    }

    public sealed class Request(string op, double acceptedAt, double startedAt, double readAt, int concurrent)
    {
        private double _answeredAt;

        public void Answered()
        {
            Interlocked.Decrement(ref _inDispatch);
            _answeredAt = Now();
        }

        public void Written()
        {
            if (Interlocked.Increment(ref _logged) > MaxRequests) return;
            ServiceFileLog.Log($"[ipc-timing] {op} accepted {acceptedAt:F0} handler {startedAt:F0} read {readAt:F0} " +
                $"answered {_answeredAt:F0} written {Now():F0} ms (dispatch {_answeredAt - readAt:F0} ms, {concurrent} in dispatch)");
        }
    }
}
