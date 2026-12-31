#nullable enable
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

/// <summary>
/// Tells the page that a drive came or went (a USB stick, a card in a reader, a network drive), by the shell's own notices, which Explorer
/// goes by too (SHChangeNotifyRegister); and lets a drive go when Windows is about to remove it (the documented way: DBT_DEVTYP_HANDLE).
/// Both need a window: a hidden one, on a thread of its own, from the first question on. (The service's LocalVolumeWatcher follows the
/// indexed drives; it is not in the app's process, and does not know the user's network drives.)
/// </summary>
public static class ExplorerDriveWatch
{
    private const int WaitMs = 20_000, SettleMs = 300;
    private static readonly object Gate = new();
    private static int _version = 1;
    private static TaskCompletionSource<bool> _changed = New();
    private static Task<IntPtr>? _window;
    private static TaskCompletionSource<bool> New() => new(TaskCreationOptions.RunContinuationsAsynchronously);

    /// <summary>The number of changes so far: at once when it is not <paramref name="known"/> (0 = the first question), else after a change or 20 seconds.</summary>
    public static async Task<int> Next(int known)
    {
        await Window().ConfigureAwait(false);
        Task change;
        lock (Gate) change = _version == known ? _changed.Task : Task.CompletedTask;
        // One drive gives several notices: they are told once.
        if (!change.IsCompleted && await Task.WhenAny(change, Task.Delay(WaitMs)).ConfigureAwait(false) == change) await Task.Delay(SettleMs).ConfigureAwait(false);
        lock (Gate) return _version;
    }

    private static void Bump()
    {
        TaskCompletionSource<bool> changed;
        lock (Gate) { _version++; changed = _changed; _changed = New(); }
        changed.TrySetResult(true);
    }

    // ── Before a removal ──

    private sealed class Holder : IDisposable
    {
        public IntPtr Handle, Notice;
        public Action LetGo = () => { };
        public void Dispose()
        {
            IntPtr handle, notice;
            lock (Holders) { handle = Handle; notice = Notice; Handle = Notice = IntPtr.Zero; Holders.Remove(notice); }
            if (notice != IntPtr.Zero) UnregisterDeviceNotification(notice);
            if (handle != IntPtr.Zero) CloseHandle(handle);
        }
    }
    private static readonly Dictionary<IntPtr, Holder> Holders = new();

    /// <summary>Until the answer is disposed: <paramref name="letGo"/> is called when Windows asks to remove the drive or card <paramref name="folder"/>
    /// is on, before it looks who still uses it. Null: this place cannot tell (a network folder).</summary>
    internal static IDisposable? BeforeRemoval(string folder, Action letGo)
    {
        IntPtr window = Window().GetAwaiter().GetResult();
        if (window == IntPtr.Zero || folder.StartsWith("\\\\", StringComparison.Ordinal)) return null;
        IntPtr handle = CreateFileW(folder, 0, 7, IntPtr.Zero, 3, 0x02000000 /* a folder */, IntPtr.Zero);
        if (handle == new IntPtr(-1)) return null;
        var filter = new HandleNotice { Size = Marshal.SizeOf<HandleNotice>(), Type = HandleType, Handle = handle };
        IntPtr notice = RegisterDeviceNotificationW(window, ref filter, 0);
        if (notice == IntPtr.Zero) { CloseHandle(handle); return null; }
        var holder = new Holder { Handle = handle, Notice = notice, LetGo = letGo };
        lock (Holders) Holders[notice] = holder;
        return holder;
    }

    private static void LetGo(IntPtr notice)
    {
        Holder? holder;
        lock (Holders) Holders.TryGetValue(notice, out holder);
        if (holder == null) return;
        holder.LetGo();
        holder.Dispose();
    }

    /// <summary>Selftests: the message Windows sends before a removal, for everyone who holds a folder. How many there were.</summary>
    internal static int AskRemovalForTest()
    {
        List<IntPtr> notices;
        lock (Holders) notices = new List<IntPtr>(Holders.Keys);
        foreach (IntPtr notice in notices)
        {
            var message = new HandleNotice { Size = Marshal.SizeOf<HandleNotice>(), Type = HandleType, Notice = notice };
            IntPtr memory = Marshal.AllocHGlobal(message.Size);
            Marshal.StructureToPtr(message, memory, false);
            SendMessageW(Window().Result, WM_DEVICECHANGE, new IntPtr(QueryRemove), memory);
            Marshal.FreeHGlobal(memory);
        }
        return notices.Count;
    }

    // ── The window ──

    private const uint WM_DEVICECHANGE = 0x0219, WM_DRIVES = 0x8001;
    private const int HandleType = 6, QueryRemove = 0x8001, CustomEvent = 0x8006;
    /// <summary>An eject of a card or disc locks the volume: told so before it does.</summary>
    private static readonly Guid VolumeLock = new("50708874-c9af-11d1-8fef-00a0c9a06d32");
    /// <summary>MEDIAINSERTED, MEDIAREMOVED, DRIVEREMOVED, DRIVEADD, DRIVEADDGUI.</summary>
    private const int DriveEvents = 0x20 | 0x40 | 0x80 | 0x100 | 0x10000;
    private const string ThisPc = "::{20D04FE0-3AEA-1069-A2D8-08002B30309D}";

    [UnmanagedFunctionPointer(CallingConvention.Winapi)] private delegate IntPtr WindowProcedure(IntPtr window, uint message, IntPtr w, IntPtr l);
    private static readonly WindowProcedure Procedure = OnMessage;   // kept: Windows holds only its address

    private static Task<IntPtr> Window()
    {
        lock (Gate)
        {
            if (_window != null) return _window;
            var made = new TaskCompletionSource<IntPtr>(TaskCreationOptions.RunContinuationsAsynchronously);
            var thread = new Thread(() => Run(made)) { IsBackground = true, Name = "explorer-drives" };
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            return _window = made.Task;
        }
    }

    private static void Run(TaskCompletionSource<IntPtr> made)
    {
        IntPtr thisPc = IntPtr.Zero;
        try
        {
            // A name of its own: the add-in may be loaded twice in one process.
            string name = "KitveiHakodeshDrives" + Guid.NewGuid().ToString("N");
            var type = new WindowClass { Size = Marshal.SizeOf<WindowClass>(), Procedure = Marshal.GetFunctionPointerForDelegate(Procedure), Instance = GetModuleHandleW(null), Name = name };
            if (RegisterClassExW(ref type) == 0) throw new Win32Exception(Marshal.GetLastWin32Error(), "RegisterClassEx");
            IntPtr window = CreateWindowExW(0, name, "", 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, type.Instance, IntPtr.Zero);
            if (window == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateWindowEx");
            // Without the shell's notices (the installed service has no shell) a drive is still let go before its removal.
            if (SHParseDisplayName(ThisPc, IntPtr.Zero, out thisPc, 0, IntPtr.Zero) >= 0)
            {
                var place = new NotifyEntry { Item = thisPc, Recursive = 1 };
                if (SHChangeNotifyRegister(window, 2 /* SHCNRF_ShellLevel */, DriveEvents, WM_DRIVES, 1, ref place) == 0) Console.Error.WriteLine("explorer drives: the shell gives no notices");
            }
            made.TrySetResult(window);
            while (GetMessageW(out Message message, IntPtr.Zero, 0, 0) > 0) DispatchMessageW(ref message);
        }
        // Without it the drives are read when the page asks for them, as before.
        catch (Exception ex) { Console.Error.WriteLine("explorer drives: no notices: " + ex); made.TrySetResult(IntPtr.Zero); }
        finally { Marshal.FreeCoTaskMem(thisPc); }
    }

    private static IntPtr OnMessage(IntPtr window, uint message, IntPtr w, IntPtr l)
    {
        try
        {
            if (message == WM_DRIVES) { Bump(); return IntPtr.Zero; }
            if (message == WM_DEVICECHANGE && l != IntPtr.Zero && Marshal.ReadInt32(l, 4) == HandleType)
            {
                int what = unchecked((int)w.ToInt64());
                var notice = Marshal.PtrToStructure<HandleNotice>(l);
                if (what == QueryRemove || (what == CustomEvent && notice.Event == VolumeLock)) LetGo(notice.Notice);
                return new IntPtr(1);
            }
        }
        catch (Exception ex) { Console.Error.WriteLine("explorer drives: " + ex); }
        return DefWindowProcW(window, message, w, l);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct HandleNotice { public int Size, Type, Reserved; public IntPtr Handle, Notice; public Guid Event; public int NameOffset; public byte Data; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WindowClass
    {
        public int Size; public uint Style; public IntPtr Procedure; public int ClassExtra, WindowExtra; public IntPtr Instance, Icon, Cursor, Background;
        [MarshalAs(UnmanagedType.LPWStr)] public string? Menu; [MarshalAs(UnmanagedType.LPWStr)] public string Name; public IntPtr SmallIcon;
    }
    [StructLayout(LayoutKind.Sequential)] private struct NotifyEntry { public IntPtr Item; public int Recursive; }
    [StructLayout(LayoutKind.Sequential)] private struct Message { public IntPtr Window; public uint Id; public IntPtr W, L; public uint Time; public int X, Y; }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern ushort RegisterClassExW(ref WindowClass type);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern IntPtr CreateWindowExW(uint extra, string type, string title, uint style, int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr given);
    [DllImport("user32.dll")] private static extern IntPtr DefWindowProcW(IntPtr window, uint message, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] private static extern IntPtr SendMessageW(IntPtr window, uint message, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] private static extern int GetMessageW(out Message message, IntPtr window, uint first, uint last);
    [DllImport("user32.dll")] private static extern IntPtr DispatchMessageW(ref Message message);
    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr RegisterDeviceNotificationW(IntPtr window, ref HandleNotice filter, int flags);
    [DllImport("user32.dll")] private static extern int UnregisterDeviceNotification(IntPtr notice);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetModuleHandleW(string? name);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll")] private static extern int CloseHandle(IntPtr handle);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] private static extern int SHParseDisplayName(string name, IntPtr context, out IntPtr item, uint asked, IntPtr given);
    [DllImport("shell32.dll")] private static extern uint SHChangeNotifyRegister(IntPtr window, int sources, int events, uint message, int count, ref NotifyEntry entries);
}
