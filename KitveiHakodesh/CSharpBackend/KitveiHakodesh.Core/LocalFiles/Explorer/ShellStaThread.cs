#nullable enable
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

/// <summary>
/// One STA thread with a message pump, for Windows shell objects (menus, icons): other programs' code runs in them, so it never
/// runs on the UI thread, and work that takes too long is given up. A thread stuck in such code cannot be stopped: it is left
/// behind and the next work gets a new one. Shell objects belong to the thread that made them and are lost with it.
/// </summary>
public sealed class ShellStaThread : IDisposable
{
    [DllImport("ole32.dll")] private static extern int OleInitialize(nint reserved);
    [DllImport("ole32.dll")] private static extern void OleUninitialize();
    [DllImport("user32.dll")] private static extern unsafe uint MsgWaitForMultipleObjectsEx(uint count, nint* handles, uint ms, uint wakeMask, uint flags);
    [DllImport("user32.dll")] private static extern unsafe int PeekMessageW(Msg* msg, nint hwnd, uint min, uint max, uint remove);
    [DllImport("user32.dll")] private static extern unsafe int TranslateMessage(Msg* msg);
    [DllImport("user32.dll")] private static extern unsafe nint DispatchMessageW(Msg* msg);

    [StructLayout(LayoutKind.Sequential)]
    private struct Msg { public nint Hwnd; public uint Message; public nint WParam, LParam; public uint Time; public int X, Y; public uint Private; }

    private sealed class Work { public Action Run = () => { }; public int State; }   // 0 waiting, 1 started, 2 given up before it started

    private sealed class Worker
    {
        public readonly Queue<Work> Queue = new();
        public readonly AutoResetEvent Wake = new(false);
        public volatile bool Stopped;
    }

    private readonly object _lock = new();
    private readonly string _name;
    private Worker? _worker;
    private bool _disposed;

    public ShellStaThread(string name) => _name = name;

    /// <summary>Runs <paramref name="work"/> on the thread. TimeoutException after <paramref name="timeoutMs"/> (Timeout.Infinite = no limit).</summary>
    public async Task<T> Run<T>(Func<T> work, int timeoutMs)
    {
        var done = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        var item = new Work();
        item.Run = () =>
        {
            try { done.TrySetResult(work()); }
            catch (Exception ex) { done.TrySetException(ex); }
        };
        Worker worker;
        lock (_lock)
        {
            if (_disposed) throw new ObjectDisposedException(_name);
            worker = _worker ??= Start();
            worker.Queue.Enqueue(item);
        }
        worker.Wake.Set();

        if (timeoutMs != Timeout.Infinite)
        {
            using var cancel = new CancellationTokenSource();
            if (await Task.WhenAny(done.Task, Task.Delay(timeoutMs, cancel.Token)).ConfigureAwait(false) != done.Task)
            {
                // Still waiting behind other work: only this one is given up. Already running: the thread is stuck in it.
                if (Interlocked.CompareExchange(ref item.State, 2, 0) != 0) Abandon(worker);
                throw new TimeoutException(_name + ": no answer within " + timeoutMs + " ms");
            }
            cancel.Cancel();
        }
        return await done.Task.ConfigureAwait(false);
    }

    private void Abandon(Worker stuck)
    {
        Worker? next = null;
        lock (_lock)
        {
            if (_worker != stuck) return;
            stuck.Stopped = true;
            _worker = null;
            if (stuck.Queue.Count > 0 && !_disposed)
            {
                next = _worker = Start();
                while (stuck.Queue.Count > 0) next.Queue.Enqueue(stuck.Queue.Dequeue());
            }
        }
        next?.Wake.Set();
    }

    private Worker Start()
    {
        var worker = new Worker();
        var thread = new Thread(() => Loop(worker)) { IsBackground = true, Name = _name };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        return worker;
    }

    private unsafe void Loop(Worker worker)
    {
        bool ole = OleInitialize(0) >= 0;   // the clipboard commands need OLE, not only COM
        try
        {
            nint wake = worker.Wake.SafeWaitHandle.DangerousGetHandle();
            while (true)
            {
                while (true)
                {
                    Work? work = null;
                    lock (_lock) { if (!worker.Stopped && worker.Queue.Count > 0) work = worker.Queue.Dequeue(); }
                    if (work == null) break;
                    if (Interlocked.CompareExchange(ref work.State, 1, 0) == 0) work.Run();
                }
                if (worker.Stopped) return;
                MsgWaitForMultipleObjectsEx(1, &wake, 0xFFFFFFFF, 0x04FF /* QS_ALLINPUT */, 0x0004 /* MWMO_INPUTAVAILABLE */);
                Msg msg;
                while (PeekMessageW(&msg, 0, 0, 0, 1) != 0) { TranslateMessage(&msg); DispatchMessageW(&msg); }
            }
        }
        finally { if (ole) OleUninitialize(); GC.KeepAlive(worker); }
    }

    /// <summary>Ends the thread after the work already asked for.</summary>
    public void Dispose()
    {
        Worker? worker;
        lock (_lock) { if (_disposed) return; _disposed = true; worker = _worker; _worker = null; }
        if (worker == null) return;
        lock (_lock) worker.Queue.Enqueue(new Work { Run = () => worker.Stopped = true });
        worker.Wake.Set();
    }
}
