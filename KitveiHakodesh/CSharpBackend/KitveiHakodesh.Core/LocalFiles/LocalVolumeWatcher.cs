using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>
/// Tells when volumes come and go (a USB stick plugged in or pulled, an SD card, a drive letter changed). The standard Windows
/// mechanism: WM_DEVICECHANGE to a hidden top-level window on its own thread with its own message loop (the service has none),
/// registered for volume interface arrivals/removals (RegisterDeviceNotification, GUID_DEVINTERFACE_VOLUME) and receiving the
/// DBT_DEVTYP_VOLUME broadcasts (letter assigned/removed). Each notice compares the volume list (<see cref="LocalVolumes.Current"/>)
/// with the last one - again a moment later, since the letter can come after the device - and bumps <see cref="Version"/> and
/// raises <see cref="Changed"/> when it differs. <see cref="Start"/> does the first comparison at once (the startup check).
/// Backstops, so no change is ever missed for long (a notice the window did not get, a letter changed in Disk Management, a letter
/// assigned late, a BitLocker volume unlocked, a drive reformatted): the drive-letter mask (GetLogicalDrives, no disk access) every
/// 2 s, the full comparison every 30 s, and callers compare at the start of each user-space search (<see cref="CheckNow"/>).
/// If the notice window cannot be created the polls still run.
/// </summary>
public static class LocalVolumeWatcher
{
    private static readonly object Gate = new();
    private static long _version;
    private static string _lastKey = "";
    /// <summary>The list the last comparison read (the volume list as the watcher knows it now).</summary>
    private static IReadOnlyList<LocalVolume>? _last;
    private static Thread? _thread;
    private static TaskCompletionSource _next = new(TaskCreationOptions.RunContinuationsAsynchronously);
    /// <summary>One comparison at a time: two at once could store an older list after a newer one.</summary>
    private static readonly object CheckGate = new();
    private static Thread? _poll;
    private static readonly TimeSpan MaskPollEvery = TimeSpan.FromSeconds(2);
    private static readonly TimeSpan FullCheckEvery = TimeSpan.FromSeconds(30);

    [DllImport("kernel32.dll")] private static extern uint GetLogicalDrives();

    /// <summary>Raised (on a worker thread) after the volume list changed.</summary>
    public static event Action? Changed;

    /// <summary>Bumped on every change of the volume list.</summary>
    public static long Version => Interlocked.Read(ref _version);

    /// <summary>Starts watching (idempotent) and checks the volumes at once.</summary>
    public static void Start()
    {
        lock (Gate)
        {
            if (_thread is not null) return;
            _last = LocalVolumes.Current();
            _lastKey = KeyOf(_last);
            _thread = new Thread(MessageLoop) { IsBackground = true, Name = "volume watcher" };
            _thread.Start();
            _poll = new Thread(Poll) { IsBackground = true, Priority = ThreadPriority.BelowNormal, Name = "volume poll" };
            _poll.Start();
        }
    }

    /// <summary>
    /// The volumes as of the last comparison (a notice, the 2 s letter-mask poll, the 30 s full poll, or <see cref="CheckNow"/> at the
    /// start of each search): what a pass, a status or a PDF asks instead of reading every drive again. Before <see cref="Start"/>,
    /// a comparison now.
    /// </summary>
    public static IReadOnlyList<LocalVolume> Volumes
    {
        get
        {
            if (LocalVolumes.TestVolumes is { } test) return test();
            IReadOnlyList<LocalVolume>? last;
            lock (Gate) last = _thread is null ? null : _last;
            return last ?? CheckNow();
        }
    }

    /// <summary>Completes when <see cref="Version"/> moves past <paramref name="seen"/>.</summary>
    public static Task WaitForChangeAsync(long seen, CancellationToken token)
    {
        Task next;
        lock (Gate)
        {
            if (Version != seen) return Task.CompletedTask;
            next = _next.Task;
        }
        return next.WaitAsync(token);
    }

    /// <summary>Compares the volumes now with the last list; raises <see cref="Changed"/> when they differ. Also called by
    /// selftests after changing their simulated volumes. Returns the volumes it read (a search uses them: one read per search).</summary>
    public static IReadOnlyList<LocalVolume> CheckNow()
    {
        TaskCompletionSource? done = null;
        IReadOnlyList<LocalVolume> volumes;
        lock (CheckGate)
        {
            IReadOnlyList<LocalVolume>? previous;
            lock (Gate) previous = _last;
            volumes = LocalVolumes.Current(previous);
            string key = KeyOf(volumes);
            lock (Gate)
            {
                _last = volumes;
                if (key == _lastKey) return volumes;
                _lastKey = key;
                Interlocked.Increment(ref _version);
                done = _next;
                _next = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            }
        }
        done.TrySetResult();
        try { Changed?.Invoke(); }
        catch (Exception exception) { HandledErrorLog.Report("Volume watcher: a listener failed", exception); }
        return volumes;
    }

    private static string KeyOf(IReadOnlyList<LocalVolume> volumes) =>
        string.Join("|", volumes.Select(v => v.Id + "=" + v.MountRoot + "#" + v.Serial).OrderBy(s => s, StringComparer.Ordinal));

    /// <summary>The backstop polls: the letter mask every 2 s (a letter came or went: compare), the full list every 30 s.</summary>
    private static void Poll()
    {
        uint mask = GetLogicalDrives();
        DateTime lastFull = DateTime.UtcNow;
        while (true)
        {
            Thread.Sleep(MaskPollEvery);
            try
            {
                uint now = GetLogicalDrives();
                if (now != mask || DateTime.UtcNow - lastFull >= FullCheckEvery)
                {
                    mask = now;
                    lastFull = DateTime.UtcNow;
                    CheckNow();
                }
            }
            catch (Exception exception) { HandledErrorLog.Report("Volume watcher: the poll failed", exception); }
        }
    }

    /// <summary>A notice came: check at once, and again shortly (the letter may be assigned after the device arrives).</summary>
    private static void OnNotice()
    {
        ThreadPool.QueueUserWorkItem(_ =>
        {
            try
            {
                CheckNow();
                Thread.Sleep(1500);
                CheckNow();
            }
            catch (Exception exception) { HandledErrorLog.Report("Volume watcher: checking the volumes failed", exception); }
        });
    }

    // ── the hidden window ─────────────────────────────────────────────────────

    private const uint WM_DEVICECHANGE = 0x0219;
    private const int DBT_DEVICEARRIVAL = 0x8000, DBT_DEVICEQUERYREMOVE = 0x8001, DBT_DEVICEREMOVECOMPLETE = 0x8004;
    private const int DBT_DEVTYP_HANDLE = 6;
    private static IntPtr _hwnd;

    // ── "Safely remove": DBT_DEVICEQUERYREMOVE on a handle of the volume ─────

    [StructLayout(LayoutKind.Sequential)]
    private struct DEV_BROADCAST_HANDLE
    {
        public int dbch_size; public int dbch_devicetype; public int dbch_reserved; public IntPtr dbch_handle; public IntPtr dbch_hdevnotify;
        public Guid dbch_eventguid; public int dbch_nameoffset; public byte dbch_data;
    }

    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr RegisterDeviceNotificationW(IntPtr recipient, ref DEV_BROADCAST_HANDLE filter, int flags);
    [DllImport("user32.dll")] private static extern bool UnregisterDeviceNotification(IntPtr handle);

    private sealed class RemovalNotice : IDisposable
    {
        /// <summary>The volume's root as registered (lower case, no trailing separator): the holders of one volume stop together.</summary>
        public required string Volume;
        public Microsoft.Win32.SafeHandles.SafeFileHandle? Handle;
        public IntPtr Notify;
        public Action? OnQueryRemove;
        /// <summary>A removal query is being answered for it (the window thread unregisters it then, not the owner).</summary>
        public bool InQuery;
        /// <summary>Set when the owner let go (its job stopped and closed what it had open on the volume).</summary>
        public readonly ManualResetEventSlim Released = new();

        /// <summary>The owner is done with it: its handle closes now; the notification is unregistered here unless a removal query
        /// for it is being answered on the window thread (then that thread unregisters it once the query is answered).</summary>
        public void Dispose()
        {
            Released.Set();
            lock (Notices)
            {
                Handle?.Dispose();
                Handle = null;
                if (!InQuery) Unregister();
            }
        }

        /// <summary>Under the Notices lock.</summary>
        public void Unregister()
        {
            if (Notify == IntPtr.Zero) return;
            Notices.Remove(Notify);
            UnregisterDeviceNotification(Notify);
            Notify = IntPtr.Zero;
        }
    }

    private static readonly Dictionary<IntPtr, RemovalNotice> Notices = new();
    /// <summary>Volumes (<see cref="VolumeKey"/>) whose removal query is being answered now (under the Notices lock).</summary>
    private static readonly HashSet<string> QueriesInProgress = new(StringComparer.Ordinal);

    /// <summary>True while a "Safely remove" query for the volume at <paramref name="root"/> is being answered: a job about to start on
    /// it skips (it would only hold the volume the user is removing).</summary>
    public static bool IsRemovalPending(string root)
    {
        lock (Notices) return QueriesInProgress.Contains(VolumeKey(root));
    }
    private static readonly TimeSpan RemovalWait = TimeSpan.FromSeconds(2);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

    private static string VolumeKey(string root) => root.TrimEnd('\\').ToLowerInvariant();

    /// <summary>
    /// While the returned object lives, "Safely remove" of the volume at <paramref name="root"/> calls <paramref name="onQueryRemove"/>
    /// first (on the notice window's thread: it must only cancel the owner's own work); the request then waits - once for all the
    /// holders of that volume, at most 2 s - for the owners to dispose the returned objects (their jobs stopped and closed their files on
    /// the volume), and closes the volume handles this holds, so the removal is not refused because of us (DBT_DEVTYP_HANDLE, the
    /// documented way). A job on a volume holds one for its run. Null when the notice window is not there (the job runs without it).
    /// </summary>
    public static IDisposable? RegisterRemovalNotice(string root, Action onQueryRemove)
    {
        if (_hwnd == IntPtr.Zero || root.Length == 0 || IsRemovalPending(root)) return null;
        var handle = CreateFileW(root.TrimEnd('\\') + "\\", 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);   // FILE_FLAG_BACKUP_SEMANTICS: a folder
        if (handle.IsInvalid) { handle.Dispose(); return null; }
        var filter = new DEV_BROADCAST_HANDLE { dbch_size = Marshal.SizeOf<DEV_BROADCAST_HANDLE>(), dbch_devicetype = DBT_DEVTYP_HANDLE, dbch_handle = handle.DangerousGetHandle() };
        IntPtr notify = RegisterDeviceNotificationW(_hwnd, ref filter, DEVICE_NOTIFY_WINDOW_HANDLE);
        if (notify == IntPtr.Zero) { handle.Dispose(); return null; }
        var notice = new RemovalNotice { Volume = VolumeKey(root), Handle = handle, Notify = notify, OnQueryRemove = onQueryRemove };
        lock (Notices) Notices[notify] = notice;
        return notice;
    }

    private static void OnQueryRemove(IntPtr lParam)
    {
        if (lParam == IntPtr.Zero || Marshal.ReadInt32(lParam, 4) != DBT_DEVTYP_HANDLE) return;
        IntPtr notify = Marshal.PtrToStructure<DEV_BROADCAST_HANDLE>(lParam).dbch_hdevnotify;
        string? volume;
        lock (Notices) volume = Notices.TryGetValue(notify, out RemovalNotice? notice) ? notice.Volume : null;
        if (volume is not null) AnswerQueryRemove(volume);
    }

    /// <summary>
    /// A removal query for a volume (Windows sends one per registered handle, in turn; the first answers for all): every holder of that
    /// volume is told to stop at once, then ONE shared wait of at most 2 s for all of them to let go, then their handles close and their
    /// notifications are unregistered here, on the window thread. An owner that disposes meanwhile only closes its handle (InQuery), so
    /// a notification is never unregistered from another thread while its own message is being handled.
    /// </summary>
    private static void AnswerQueryRemove(string volume)
    {
        List<RemovalNotice> holders;
        lock (Notices)
        {
            if (!QueriesInProgress.Add(volume)) return;   // answered already by the first of its notices
            holders = Notices.Values.Where(n => n.Volume == volume && !n.InQuery).ToList();
            foreach (RemovalNotice n in holders) n.InQuery = true;
        }
        foreach (RemovalNotice n in holders)
        {
            try { n.OnQueryRemove?.Invoke(); }
            catch (Exception exception) { HandledErrorLog.Report("Volume watcher: stopping work for a safe removal failed", exception); }
        }
        DateTime deadline = DateTime.UtcNow + RemovalWait;
        bool allStopped = true;
        foreach (RemovalNotice n in holders)
        {
            TimeSpan left = deadline - DateTime.UtcNow;
            if (!n.Released.Wait(left > TimeSpan.Zero ? left : TimeSpan.Zero)) allStopped = false;
        }
        if (!allStopped) HandledErrorLog.Report("Volume watcher: a job did not stop within 2 s of a safe removal request", new TimeoutException());
        lock (Notices)
            foreach (RemovalNotice n in holders)
            {
                n.Handle?.Dispose();   // our handle on the volume closes now: the removal is not refused for it
                n.Handle = null;
                n.Unregister();
            }
        lock (Notices) QueriesInProgress.Remove(volume);
    }

    /// <summary>Selftests: a "Safely remove" query for the volume at <paramref name="root"/>, answered on a thread of its own (as the
    /// window thread would). Returns at once.</summary>
    internal static void QueryRemoveForTest(string root)
    {
        string volume = VolumeKey(root);
        ThreadPool.QueueUserWorkItem(_ => AnswerQueryRemove(volume));
    }

    /// <summary>Selftests: true when the notice window exists (a removal notice can be held).</summary>
    internal static bool NoticesAvailable => _hwnd != IntPtr.Zero;

    private const int DBT_DEVTYP_DEVICEINTERFACE = 5;
    private const int DEVICE_NOTIFY_WINDOW_HANDLE = 0;
    private static readonly Guid VolumeInterface = new("53f5630d-b6bf-11d0-94f2-00a0c91efb8b");

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WNDCLASSEX
    {
        public int cbSize; public uint style; public IntPtr lpfnWndProc; public int cbClsExtra; public int cbWndExtra;
        public IntPtr hInstance; public IntPtr hIcon; public IntPtr hCursor; public IntPtr hbrBackground;
        public string? lpszMenuName; public string lpszClassName; public IntPtr hIconSm;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct DEV_BROADCAST_DEVICEINTERFACE { public int dbcc_size; public int dbcc_devicetype; public int dbcc_reserved; public Guid dbcc_classguid; public short dbcc_name; }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern ushort RegisterClassExW(ref WNDCLASSEX wc);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateWindowExW(uint exStyle, string className, string windowName, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
    [DllImport("user32.dll")] private static extern IntPtr DefWindowProcW(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern int GetMessageW(out MSG msg, IntPtr hwnd, uint min, uint max);
    [DllImport("user32.dll")] private static extern bool TranslateMessage(ref MSG msg);
    [DllImport("user32.dll")] private static extern IntPtr DispatchMessageW(ref MSG msg);
    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr RegisterDeviceNotificationW(IntPtr recipient, ref DEV_BROADCAST_DEVICEINTERFACE filter, int flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetModuleHandleW(string? name);

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static IntPtr WndProc(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam)
    {
        if (msg == WM_DEVICECHANGE && (int)wParam == DBT_DEVICEQUERYREMOVE) OnQueryRemove(lParam);
        if (msg == WM_DEVICECHANGE && (int)wParam is DBT_DEVICEARRIVAL or DBT_DEVICEREMOVECOMPLETE) OnNotice();
        return DefWindowProcW(hwnd, msg, wParam, lParam);
    }

    private static unsafe void MessageLoop()
    {
        try
        {
            IntPtr instance = GetModuleHandleW(null);
            var wc = new WNDCLASSEX
            {
                cbSize = Marshal.SizeOf<WNDCLASSEX>(),
                lpfnWndProc = (IntPtr)(delegate* unmanaged[Stdcall]<IntPtr, uint, IntPtr, IntPtr, IntPtr>)&WndProc,
                hInstance = instance,
                lpszClassName = "KitveiHakodeshVolumeWatcher",
            };
            if (RegisterClassExW(ref wc) == 0) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "RegisterClassEx");
            // a hidden TOP-LEVEL window (not message-only): the DBT_DEVTYP_VOLUME broadcasts go to top-level windows only
            IntPtr hwnd = CreateWindowExW(0, wc.lpszClassName, "", 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, instance, IntPtr.Zero);
            if (hwnd == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "CreateWindowEx");
            _hwnd = hwnd;
            var filter = new DEV_BROADCAST_DEVICEINTERFACE
            {
                dbcc_size = Marshal.SizeOf<DEV_BROADCAST_DEVICEINTERFACE>(),
                dbcc_devicetype = DBT_DEVTYP_DEVICEINTERFACE,
                dbcc_classguid = VolumeInterface,
            };
            if (RegisterDeviceNotificationW(hwnd, ref filter, DEVICE_NOTIFY_WINDOW_HANDLE) == IntPtr.Zero)
                HandledErrorLog.Report("Volume watcher: RegisterDeviceNotification failed (only the volume broadcasts are seen)",
                    new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error()));
            while (GetMessageW(out MSG m, IntPtr.Zero, 0, 0) > 0)
            {
                TranslateMessage(ref m);
                DispatchMessageW(ref m);
            }
        }
        catch (Exception exception)
        {
            HandledErrorLog.Report("Volume watcher: the device notice window could not be created; the polls still follow the volumes", exception);
        }
    }
}
