using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Semantic.ChunkKeys;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// Otzaria's chunk keys of one library (which line each Otzaria vector was embedded from), in their own store file
/// beside the app (<c>semantic\otzaria-chunk-keys\&lt;library&gt;\chunk-keys.&lt;n&gt;</c>), never in the full-text
/// index. Built in the background from seforim.db, book by book (<see cref="ChunkKeyStore.Build"/>), the first time a
/// search needs them and again when the library changes (another library version or file size); a search meanwhile
/// is told the index is being built. One build at a time per app; cancelled on <see cref="Dispose"/>.
/// </summary>
public sealed class OtzariaChunkKeys : IDisposable
{
    /// <summary>The folder under the app's semantic folder that holds every library's store.</summary>
    public const string FolderName = "otzaria-chunk-keys";
    private const string StoreName = "chunk-keys";
    /// <summary>A failed build is not started again for this long (unless the library changes): its error is shown.</summary>
    private static readonly TimeSpan RetryFailedAfter = TimeSpan.FromMinutes(10);
    /// <summary>Another window of the app builds the same store: looked at again after this long.</summary>
    private static readonly TimeSpan BusyElsewhereWait = TimeSpan.FromSeconds(10);

    private readonly object _lock = new();
    private readonly CancellationTokenSource _disposed = new();
    private Task? _build;
    private CancellationTokenSource? _buildCts;
    private string _buildingPath = "", _buildingIdentity = "";
    // the last build that did not finish: its library identity, error (null: another window was building) and when
    private string _failedIdentity = "";
    private string? _failedError;
    private DateTime _failedAt;

    // the running build's, counted in books
    private volatile Common.ProgressEta? _eta;
    private double _percentage;

    /// <summary>How far the build running here is and its time left; nulls when none runs here or it is not known yet.</summary>
    public (double? Percentage, int? EtaSeconds) BuildProgress =>
        _eta is { } eta ? (Math.Round(Volatile.Read(ref _percentage), 1), eta.SecondsLeft) : (null, null);

    /// <summary>Reports on the building thread itself (System.Progress would post, out of order).</summary>
    private sealed class Reporter(OtzariaChunkKeys owner, Common.ProgressEta eta) : IProgress<ChunkKeyBuildProgress>
    {
        public void Report(ChunkKeyBuildProgress p)
        {
            Volatile.Write(ref owner._percentage, p.BooksTotal > 0 ? 100.0 * p.BooksDone / p.BooksTotal : 0);
            eta.Report(p.BooksDone, p.BooksTotal);
        }
    }

    /// <summary>The answer for a library: its store, or why there is none yet.</summary>
    public readonly record struct Lookup(ChunkKeyStore? Store, string? Error)
    {
        /// <summary>No store and no error: it is being built (here or in another window of the app).</summary>
        public bool Building => Store == null && Error == null;
    }

    /// <summary>The store's base path for <paramref name="dbPath"/>: a folder per library (its full path's hash).</summary>
    public static string StorePath(string dbPath)
    {
        string full = Path.GetFullPath(dbPath);
        string id = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(full.ToUpperInvariant())), 0, 8).ToLowerInvariant();
        return Path.Combine(SemanticPackLocation.AppFolder, FolderName, id, StoreName);
    }

    /// <summary>The library as the keys were built from it: its path, Otzaria's library version and the file's size.
    /// Not its write time: Otzaria owns the file, and a write that changes no line must not cost a rebuild.
    /// Throws <see cref="IOException"/> while the version cannot be read (the file busy): never an identity of its own.</summary>
    public static string Identity(string dbPath)
    {
        int version = OtzariaSemanticPack.LibraryVersion(dbPath);
        if (version <= 0) throw new IOException("Otzaria's library version cannot be read now");
        return string.Create(System.Globalization.CultureInfo.InvariantCulture,
            $"{Path.GetFullPath(dbPath)}|{version}|{new FileInfo(dbPath).Length}");
    }

    /// <summary>The library's store, opened (the caller disposes it); else a build is started in the background
    /// (unless one for it runs, or the last one failed a short while ago: its error is returned).</summary>
    public Lookup OpenOrStartBuild(string dbPath)
    {
        string path = StorePath(dbPath);
        string identity = Identity(dbPath);
        lock (_lock)
        {
            if (_build is { IsCompleted: false })
            {
                // Never opened while built here (the build deletes older builds once done). A build of this library as it
                // was before (another identity) is let go: the one wanted starts when it has stopped.
                if (_buildingPath == path && _buildingIdentity != identity) _buildCts!.Cancel();
                if (_buildingPath == path) return new Lookup(null, null);
            }
            var store = ChunkKeyStore.Open(path, identity);
            if (store != null) return new Lookup(store, null);
            if (_build is { IsCompleted: false }) return new Lookup(null, null); // another library's build first
            if (_disposed.IsCancellationRequested) return new Lookup(null, "closing");
            if (_failedIdentity == identity)
            {
                var since = DateTime.UtcNow - _failedAt;
                if (_failedError == null && since < BusyElsewhereWait) return new Lookup(null, null);
                if (_failedError != null && since < RetryFailedAfter) return new Lookup(null, _failedError);
            }
            _buildCts?.Dispose();
            _buildCts = CancellationTokenSource.CreateLinkedTokenSource(_disposed.Token);
            var ct = _buildCts.Token;
            _buildingPath = path;
            _buildingIdentity = identity;
            _build = Task.Run(() => Build(dbPath, path, identity, ct));
            return new Lookup(null, null);
        }
    }

    /// <summary>Stops a build of <paramref name="dbPath"/>'s store and waits for it (before its files are deleted).</summary>
    public void Forget(string dbPath)
    {
        string path = StorePath(dbPath);
        Task? build = null;
        lock (_lock)
        {
            if (_build is { IsCompleted: false } && _buildingPath == path)
            {
                _buildCts!.Cancel();
                build = _build;
            }
            if (_failedIdentity.StartsWith(Path.GetFullPath(dbPath) + "|", StringComparison.Ordinal)) _failedIdentity = "";
        }
        build?.Wait(TimeSpan.FromSeconds(30));
    }

    private void Build(string dbPath, string path, string identity, CancellationToken ct)
    {
        string? error;
        var eta = new Common.ProgressEta();
        Volatile.Write(ref _percentage, 0);
        _eta = eta;
        try
        {
            using (var library = new SeforimDbChunkKeyLibrary(dbPath))
                ChunkKeyStore.Build(path, identity, library, new Reporter(this, eta), ct);
            return;
        }
        catch (Exception e) when (ct.IsCancellationRequested && e is OperationCanceledException or AggregateException) { return; }
        catch (IOException e) when ((e.HResult & 0xFFFF) is 32 or 33 && File.Exists(path + ".tmp"))
        {
            error = null; // another window of the app is building it (it holds the .tmp): wait for that one
        }
        catch (Exception e)
        {
            // every other failure is shown to the user by the next searches, and tried again later
            var inner = e is AggregateException a ? a.Flatten().InnerExceptions[0] : e;
            error = "Otzaria's chunk keys could not be built: " + inner.Message;
        }
        finally { _eta = null; }
        lock (_lock)
        {
            _failedIdentity = identity;
            _failedError = error;
            _failedAt = DateTime.UtcNow;
        }
    }

    public void Dispose()
    {
        _disposed.Cancel();
        Task? build;
        lock (_lock) build = _build;
        try { build?.Wait(TimeSpan.FromSeconds(10)); }
        catch (AggregateException) { }
    }
}
