#nullable enable
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

/// <summary>
/// A command of the menu Windows itself shows on a right-click, found by its name and run by the same shell object. The menu is not shown. Everything on ONE <see cref="ShellStaThread"/>.
/// COM through raw vtable slots, as in NativeFolderPicker (AOT, and the net48 host links this file).
/// </summary>
public sealed unsafe class ShellContextMenu : IDisposable
{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SHParseDisplayName(char* name, nint bindContext, nint* pidl, uint attributesIn, uint* attributesOut);
    [DllImport("shell32.dll")] private static extern int SHBindToParent(nint pidl, Guid* iid, nint* folder, nint* child);
    [DllImport("ole32.dll")] private static extern void CoTaskMemFree(nint pointer);
    [DllImport("user32.dll")] private static extern nint CreatePopupMenu();
    [DllImport("user32.dll")] private static extern int DestroyMenu(nint menu);
    [DllImport("user32.dll")] private static extern int GetMenuItemCount(nint menu);
    [DllImport("user32.dll")] private static extern int GetMenuItemInfoW(nint menu, uint item, int byPosition, MenuItemInfo* info);

    [StructLayout(LayoutKind.Sequential)]
    private struct MenuItemInfo
    {
        public uint Size, Mask, Type, State, Id;
        public nint Submenu, BitmapChecked, BitmapUnchecked, ItemData;
        public char* Text;
        public uint TextLength;
        public nint Bitmap;
    }

    // CMINVOKECOMMANDINFOEX
    [StructLayout(LayoutKind.Sequential)]
    private struct InvokeInfo
    {
        public uint Size, Mask;
        public nint Hwnd, Verb, Parameters, Directory;
        public int Show;
        public uint HotKey;
        public nint Icon, Title, VerbW, ParametersW;
        public char* DirectoryW;
        public nint TitleW;
        public int X, Y;
    }

    private static readonly Guid IID_IShellFolder = new("000214E6-0000-0000-C000-000000000046");
    private static readonly Guid IID_IContextMenu = new("000214E4-0000-0000-C000-000000000046");

    // Vtable slots; 0-2 are IUnknown.
    private const int SlotRelease = 2;
    private const int SlotGetUIObjectOf = 10;                        // IShellFolder
    private const int SlotQueryContextMenu = 3, SlotInvokeCommand = 4, SlotGetCommandString = 5; // IContextMenu

    private const uint FirstId = 1, LastId = 0x7FFF;
    private const uint CMF_DEFAULTONLY = 0x1;

    private static nint Vtbl(nint obj, int slot) => (*(nint**)obj)[slot];
    private static void Release(nint obj) { if (obj != 0) ((delegate* unmanaged[Stdcall]<nint, uint>)Vtbl(obj, SlotRelease))(obj); }
    private static void Check(int hr, string what) { if (hr < 0) throw new Win32Exception(hr, what + " failed: 0x" + hr.ToString("X8")); }

    private readonly string _folder;
    private nint _context, _menu;

    /// <summary>The command asked for; 0 when Windows does not offer it here.</summary>
    public int Command { get; private set; }

    private ShellContextMenu(string folder) => _folder = folder;

    /// <summary>To run <paramref name="verb"/> on one file or folder in <paramref name="folder"/>:
    /// without the lines of other programs, which take most of a menu's time.</summary>
    public static ShellContextMenu ForVerb(string folder, string path, string verb)
    {
        var result = new ShellContextMenu(folder);
        try { result.Load(path); result.Command = result.Find(verb); return result; }
        catch { result.Dispose(); throw; }
    }

    private void Load(string path)
    {
        nint shellFolder = 0, item = 0, name = 0, context = 0;
        try
        {
            // Its folder is asked of the item itself, which is right for a drive and a network share too.
            item = Parse(path);
            Guid iid = IID_IShellFolder;
            Check(SHBindToParent(item, &iid, &shellFolder, &name), "SHBindToParent");
            iid = IID_IContextMenu;
            Check(((delegate* unmanaged[Stdcall]<nint, nint, uint, nint*, Guid*, uint*, nint*, int>)Vtbl(shellFolder, SlotGetUIObjectOf))
                (shellFolder, 0, 1, &name, &iid, null, &context), "GetUIObjectOf");
            _context = context;
            _menu = CreatePopupMenu();
            Check(((delegate* unmanaged[Stdcall]<nint, nint, uint, uint, uint, uint, int>)Vtbl(_context, SlotQueryContextMenu))
                (_context, _menu, 0, FirstId, LastId, CMF_DEFAULTONLY), "QueryContextMenu");
        }
        finally
        {
            Release(shellFolder);
            CoTaskMemFree(item);
        }
    }

    private static nint Parse(string path)
    {
        nint pidl = 0;
        fixed (char* name = path) Check(SHParseDisplayName(name, 0, &pidl, 0, null), "SHParseDisplayName");
        return pidl;
    }

    /// <summary>The id of the enabled line with this language-free name; 0 when there is none.</summary>
    private int Find(string verb)
    {
        int count = GetMenuItemCount(_menu);
        for (int i = 0; i < count; i++)
        {
            var info = new MenuItemInfo { Size = (uint)sizeof(MenuItemInfo), Mask = 0x1 | 0x2 | 0x4 | 0x100 };   // state, id, submenu, type
            if (GetMenuItemInfoW(_menu, (uint)i, 1, &info) == 0 || (info.Type & 0x800) != 0 || info.Submenu != 0 || info.Id < FirstId || info.Id > LastId) continue;
            if (string.Equals(VerbOf(info.Id - FirstId), verb, StringComparison.OrdinalIgnoreCase)) return (info.State & 0x3) != 0 ? 0 : (int)info.Id;
        }
        return 0;
    }

    private string VerbOf(uint offset)
    {
        const int Size = 260;
        char* verb = stackalloc char[Size];
        for (int i = 0; i < Size; i++) verb[i] = '\0';
        int hr = ((delegate* unmanaged[Stdcall]<nint, nuint, uint, uint*, char*, uint, int>)Vtbl(_context, SlotGetCommandString))
            (_context, offset, 4 /* GCS_VERBW */, null, verb, Size - 1);
        return hr >= 0 ? new string(verb) : "";
    }

    /// <summary>Runs the command. It may show a window of its own and return only when that closes.</summary>
    public void Invoke(nint ownerWindow)
    {
        if (Command == 0) throw new InvalidOperationException("no such command");
        fixed (char* directory = _folder)
        {
            var info = new InvokeInfo
            {
                Size = (uint)sizeof(InvokeInfo),
                Mask = 0x4000,   // CMIC_MASK_UNICODE
                Hwnd = ownerWindow,
                Verb = (nint)(Command - FirstId),
                VerbW = (nint)(Command - FirstId),
                DirectoryW = directory,
                Show = 1,
            };
            int hr = ((delegate* unmanaged[Stdcall]<nint, InvokeInfo*, int>)Vtbl(_context, SlotInvokeCommand))(_context, &info);
            if (hr != unchecked((int)0x800704C7)) Check(hr, "InvokeCommand");   // cancelled by the user: not an error
        }
    }

    public void Dispose()
    {
        if (_menu != 0) DestroyMenu(_menu);
        Release(_context);
        _menu = _context = 0;
    }
}
