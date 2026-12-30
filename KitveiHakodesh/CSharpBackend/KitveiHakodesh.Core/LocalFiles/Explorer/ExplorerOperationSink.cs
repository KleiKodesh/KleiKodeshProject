#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

/// <summary>What Windows did to one item: enough to do the opposite.</summary>
public sealed class ExplorerChange
{
    /// <summary>Where it was; null: it was made (a copy, a new folder).</summary>
    public string? From;
    /// <summary>Where it is; in the Recycle Bin the file there.</summary>
    public string To = "";
    /// <summary>In the Recycle Bin: Windows' own name of the item there (an ITEMIDLIST), by which it is put back.</summary>
    public byte[]? BinItem;
}

/// <summary>
/// Told by Windows' file operation (IFileOperationProgressSink) what became of each item: a file of a taken name may have got another
/// one, a skipped one stayed. Built by hand, as the other COM here: the service is compiled ahead of time, without COM wrappers.
/// </summary>
internal sealed unsafe class ExplorerOperationSink : IDisposable
{
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int QueryFn(nint self, Guid* iid, nint* result);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate uint CountFn(nint self);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int PlainFn(nint self);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int FinishFn(nint self, int hr);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int ProgressFn(nint self, uint total, uint done);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int PreRenameFn(nint self, uint flags, nint item, nint name);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int PostRenameFn(nint self, uint flags, nint item, nint name, int hr, nint created);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int PreTransferFn(nint self, uint flags, nint item, nint into, nint name);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int PostTransferFn(nint self, uint flags, nint item, nint into, nint name, int hr, nint created);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int PreDeleteFn(nint self, uint flags, nint item);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int PostDeleteFn(nint self, uint flags, nint item, int hr, nint created);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int PostNewFn(nint self, uint flags, nint into, nint name, nint template, uint attributes, int hr, nint created);

    [DllImport("shell32.dll")] private static extern int SHGetIDListFromObject(nint item, nint* pidl);
    [DllImport("shell32.dll")] private static extern uint ILGetSize(nint pidl);

    private static readonly Guid IUnknown = new("00000000-0000-0000-C000-000000000046"), ISink = new("04b0f1a7-9490-44bc-96e1-4296a31252e2");

    private readonly Delegate[] _methods;   // held: Windows has only their addresses
    private readonly nint _object;
    private readonly HashSet<string> _asked = new(StringComparer.OrdinalIgnoreCase), _taken;

    public List<ExplorerChange> Changes { get; } = new();
    /// <summary>The items something was done to, by where they were.</summary>
    public HashSet<string> Handled { get; } = new(StringComparer.OrdinalIgnoreCase);
    /// <summary>Something was done that cannot be taken back: a file replaced, a folder merged into another, a delete past the Recycle Bin.</summary>
    public bool HasLasting { get; private set; }

    /// <param name="taken">Where the results would go and something already is.</param>
    public ExplorerOperationSink(HashSet<string> taken)
    {
        _taken = taken;
        PreTransferFn preTransfer = (_, _, _, _, _) => 0;
        PlainFn plain = _ => 0;
        CountFn count = _ => 1;   // lives as long as the operation, which ends before this is disposed
        _methods = new Delegate[]
        {
            new QueryFn(Query), count, count,
            plain, new FinishFn((_, _) => 0),
            new PreRenameFn((_, _, _, _) => 0), new PostRenameFn((_, _, item, _, hr, created) => Moved(item, hr, created)),
            preTransfer, new PostTransferFn((_, _, item, _, _, hr, created) => Moved(item, hr, created)),
            preTransfer, new PostTransferFn((_, _, item, _, _, hr, created) => IsAsked(item) ? Made(hr, created) : 0),
            new PreDeleteFn((_, _, _) => 0), new PostDeleteFn((_, _, item, hr, created) => Deleted(item, hr, created)),
            new PreRenameFn((_, _, _, _) => 0), new PostNewFn((_, _, _, _, _, _, hr, created) => Made(hr, created)),
            new ProgressFn((_, _, _) => 0), plain, plain, plain,
        };
        _object = Marshal.AllocHGlobal(sizeof(nint) * (_methods.Length + 1));
        var cells = (nint*)_object;
        cells[0] = (nint)(cells + 1);
        for (int i = 0; i < _methods.Length; i++) cells[i + 1] = Marshal.GetFunctionPointerForDelegate(_methods[i]);
    }

    public nint Pointer => _object;
    public void Dispose() { Marshal.FreeHGlobal(_object); GC.KeepAlive(_methods); }

    private static int Query(nint self, Guid* iid, nint* result)
    {
        bool known = *iid == IUnknown || *iid == ISink;
        *result = known ? self : 0;
        return known ? 0 : unchecked((int)0x80004002);
    }

    /// <summary>The operation is for this item: what Windows tells of the files inside it is passed over. By Windows' own spelling of its path.</summary>
    public void Ask(nint item) { if (PathOf(item) is { } path) _asked.Add(path); }

    private bool IsAsked(nint item) => PathOf(item) is { } path && _asked.Contains(path);

    private int Moved(nint item, int hr, nint created)
    {
        if (hr >= 0 && PathOf(item) is { } from && _asked.Contains(from)) Add(from, created);
        return 0;
    }

    private int Made(int hr, nint created)
    {
        if (hr >= 0) Add(null, created);
        return 0;
    }

    private void Add(string? from, nint created)
    {
        if (created == 0 || PathOf(created) is not { } to) return;   // skipped by the user
        if (from != null) Handled.Add(from);
        if (_taken.Contains(to)) HasLasting = true;
        else Changes.Add(new ExplorerChange { From = from, To = to });
    }

    private int Deleted(nint item, int hr, nint created)
    {
        if (hr < 0 || PathOf(item) is not { } from || !_asked.Contains(from)) return 0;
        Handled.Add(from);
        nint pidl = 0;
        if (created == 0 || PathOf(created) is not { } to || SHGetIDListFromObject(created, &pidl) < 0) { if (!Exists(from)) HasLasting = true; return 0; }
        var bin = new byte[ILGetSize(pidl)];
        Marshal.Copy(pidl, bin, 0, bin.Length);
        Marshal.FreeCoTaskMem(pidl);
        Changes.Add(new ExplorerChange { From = from, To = to, BinItem = bin });
        return 0;
    }

    public static bool Exists(string path) => File.Exists(path) || Directory.Exists(path);

    private static string? PathOf(nint item)
    {
        if (item == 0) return null;
        nint text = 0;
        if (((delegate* unmanaged[Stdcall]<nint, uint, nint*, int>)(*(nint**)item)[5])(item, 0x80058000 /* SIGDN_FILESYSPATH */, &text) < 0) return null;
        try { return Marshal.PtrToStringUni(text); }
        finally { Marshal.FreeCoTaskMem(text); }
    }
}
