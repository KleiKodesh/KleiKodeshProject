namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>
/// One disk walk per drive at a time: the file index's full-drive walk (no MFT) and the user-space folder indexes' listings
/// (no USN journal) never read the same disk together. A short walk (a folder listing) waits for the gate; the long walk (a whole
/// drive) gives way to it at its checkpoints (<see cref="Hold.YieldIfWanted"/>) and waits while a short one is waiting, so a
/// folder index is never held up for a whole drive pass. Process-wide; never held across an await.
/// </summary>
public static class LocalDriveWalkGate
{
    private static readonly object Lock = new();
    private static readonly HashSet<char> Busy = new();
    private static readonly Dictionary<char, int> ShortWaiters = new();

    /// <summary>A folder listing on <paramref name="drive"/>: waits until no other walk holds it.</summary>
    public static Hold EnterShort(char drive, CancellationToken token) => Enter(char.ToUpperInvariant(drive), isShort: true, token);

    /// <summary>A whole-drive walk: waits until no walk holds the drive and no folder listing is waiting for it.</summary>
    public static Hold EnterLong(char drive, CancellationToken token) => Enter(char.ToUpperInvariant(drive), isShort: false, token);

    private static Hold Enter(char drive, bool isShort, CancellationToken token)
    {
        lock (Lock)
        {
            if (isShort) ShortWaiters[drive] = ShortWaiters.GetValueOrDefault(drive) + 1;
            try
            {
                while (Busy.Contains(drive) || (!isShort && ShortWaiters.GetValueOrDefault(drive) > 0))
                {
                    token.ThrowIfCancellationRequested();
                    Monitor.Wait(Lock, 500);
                }
                Busy.Add(drive);
            }
            finally
            {
                if (isShort) ShortWaiters[drive]--;
            }
        }
        return new Hold(drive);
    }

    private static void Exit(char drive)
    {
        lock (Lock)
        {
            Busy.Remove(drive);
            Monitor.PulseAll(Lock);
        }
    }

    public sealed class Hold : IDisposable
    {
        private readonly char _drive;
        private bool _held = true;

        internal Hold(char drive) => _drive = drive;

        /// <summary>The long walk's checkpoint: a folder listing waiting for this drive goes first, then the walk goes on.</summary>
        public void YieldIfWanted(CancellationToken token)
        {
            bool wanted;
            lock (Lock) wanted = ShortWaiters.GetValueOrDefault(_drive) > 0;
            if (!wanted) return;
            Exit(_drive);
            _held = false;
            Enter(_drive, isShort: false, token);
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
