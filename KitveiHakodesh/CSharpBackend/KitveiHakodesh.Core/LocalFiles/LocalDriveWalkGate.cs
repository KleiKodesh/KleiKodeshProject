namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>
/// One disk walk per drive at a time: the file index's full-drive walk (no MFT) and the user-space folder indexes' listings
/// (no USN journal) never read the same disk together. Fair both ways: a short walk (a folder listing) takes a ticket and waits
/// for the drive; the long walk (a whole drive) lets in, at each checkpoint (<see cref="Hold.YieldIfWanted"/>), exactly the
/// listings that were waiting then, and goes on as soon as they are done - a listing that arrives meanwhile waits for the next
/// checkpoint. So a folder index never waits a whole drive pass, and a stream of listings never stops the drive walk.
/// Process-wide; never held across an await.
/// </summary>
public static class LocalDriveWalkGate
{
    private sealed class DriveState
    {
        public bool Busy;
        public long NextTicket;
        /// <summary>Tickets of the listings waiting (not yet in, not cancelled).</summary>
        public readonly SortedSet<long> WaitingShort = new();
        /// <summary>While the long walk waits: the last ticket it lets in before it; else -1.</summary>
        public long LongLetsInUpTo = -1;
    }

    private static readonly object Lock = new();
    private static readonly Dictionary<char, DriveState> Drives = new();

    private static DriveState StateOf(char drive)
    {
        if (!Drives.TryGetValue(drive, out DriveState? state)) Drives[drive] = state = new DriveState();
        return state;
    }

    /// <summary>A folder listing on <paramref name="drive"/>: waits until no other walk holds it and its turn has come.</summary>
    public static Hold EnterShort(char drive, CancellationToken token)
    {
        drive = char.ToUpperInvariant(drive);
        lock (Lock)
        {
            DriveState state = StateOf(drive);
            long ticket = state.NextTicket++;
            state.WaitingShort.Add(ticket);
            try
            {
                // a listing that came after the waiting long walk's turn was set waits for its next checkpoint
                // FIFO among listings: only the oldest waiting ticket goes in
                while (state.Busy || ticket != state.WaitingShort.Min || (state.LongLetsInUpTo >= 0 && ticket > state.LongLetsInUpTo))
                {
                    token.ThrowIfCancellationRequested();
                    Monitor.Wait(Lock, 500);
                }
                state.Busy = true;
            }
            finally
            {
                state.WaitingShort.Remove(ticket);
                Monitor.PulseAll(Lock);
            }
        }
        return new Hold(drive);
    }

    /// <summary>A whole-drive walk: waits until the listings waiting now are done and no walk holds the drive.</summary>
    public static Hold EnterLong(char drive, CancellationToken token)
    {
        drive = char.ToUpperInvariant(drive);
        EnterLongCore(drive, releaseFirst: false, token);
        return new Hold(drive);
    }

    /// <param name="releaseFirst">A checkpoint: the drive is released and the cutoff set in one step, so no listing that
    /// arrives after the checkpoint gets in ahead of the walk.</param>
    private static void EnterLongCore(char drive, bool releaseFirst, CancellationToken token)
    {
        lock (Lock)
        {
            DriveState state = StateOf(drive);
            state.LongLetsInUpTo = state.NextTicket - 1;
            if (releaseFirst)
            {
                state.Busy = false;
                Monitor.PulseAll(Lock);
            }
            try
            {
                while (state.Busy || (state.WaitingShort.Count > 0 && state.WaitingShort.Min <= state.LongLetsInUpTo))
                {
                    token.ThrowIfCancellationRequested();
                    Monitor.Wait(Lock, 500);
                }
                state.Busy = true;
            }
            finally
            {
                state.LongLetsInUpTo = -1;
                Monitor.PulseAll(Lock);
            }
        }
    }

    private static void Exit(char drive)
    {
        lock (Lock)
        {
            StateOf(drive).Busy = false;
            Monitor.PulseAll(Lock);
        }
    }

    public sealed class Hold : IDisposable
    {
        private readonly char _drive;
        private bool _held = true;

        internal Hold(char drive) => _drive = drive;

        /// <summary>The long walk's checkpoint: the listings waiting for this drive now go first, then the walk goes on.</summary>
        public void YieldIfWanted(CancellationToken token)
        {
            bool wanted;
            lock (Lock) wanted = StateOf(_drive).WaitingShort.Count > 0;
            if (!wanted) return;
            _held = false;
            EnterLongCore(_drive, releaseFirst: true, token);
            _held = true;
        }

        public void Dispose()
        {
            if (!_held) return;
            _held = false;
            Exit(_drive);
        }
    }
}
