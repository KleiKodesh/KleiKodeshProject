namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// Searches and snippet requests read the folder indexes together (read side); removing a folder, rebuilding the shared index set and
/// the shutdown need them alone (write side). A waiting writer goes first: readers that come after it wait for it (no starvation).
/// Async, so a reader never holds a thread while it waits.
/// </summary>
internal sealed class UserSpaceFolderIndexReadWriteGate
{
    /// <summary>Taken by a writer for its whole turn; a reader passes through it, so it waits behind a writer that came first.</summary>
    private readonly SemaphoreSlim _turnstile = new(1, 1);
    /// <summary>Held by the readers as a group (the first takes it, the last gives it back), or by one writer.</summary>
    private readonly SemaphoreSlim _room = new(1, 1);
    private readonly SemaphoreSlim _readersMutex = new(1, 1);
    private int _readers;

    public async Task<IDisposable> ReadAsync(CancellationToken token)
    {
        await _turnstile.WaitAsync(token).ConfigureAwait(false);
        _turnstile.Release();
        await _readersMutex.WaitAsync(token).ConfigureAwait(false);
        try
        {
            if (++_readers == 1)
            {
                try { await _room.WaitAsync(token).ConfigureAwait(false); }
                catch { _readers--; throw; }
            }
        }
        finally { _readersMutex.Release(); }
        return new Releaser(ReleaseRead);
    }

    private void ReleaseRead()
    {
        _readersMutex.Wait();
        try { if (--_readers == 0) _room.Release(); }
        finally { _readersMutex.Release(); }
    }

    public async Task<IDisposable> WriteAsync(CancellationToken token)
    {
        await _turnstile.WaitAsync(token).ConfigureAwait(false);
        try { await _room.WaitAsync(token).ConfigureAwait(false); }
        catch { _turnstile.Release(); throw; }
        return new Releaser(() => { _room.Release(); _turnstile.Release(); });
    }

    private sealed class Releaser(Action release) : IDisposable
    {
        private int _done;
        public void Dispose() { if (Interlocked.Exchange(ref _done, 1) == 0) release(); }
    }
}
