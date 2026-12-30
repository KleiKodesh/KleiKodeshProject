#nullable enable
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

/// <summary>One line of a Windows menu, for the page to draw.</summary>
public sealed class ShellMenuItem
{
    /// <summary>For <see cref="ShellContextMenu.Invoke"/>; 0 on a separator or a submenu.</summary>
    public int Id { get; set; }
    public string Label { get; set; } = "";
    /// <summary>The command's language-free name ("copy", "delete"), when it has one.</summary>
    public string Verb { get; set; } = "";
    /// <summary>The item's picture, PNG in base64.</summary>
    public string? IconPng { get; set; }
    public bool Separator { get; set; }
    public bool Disabled { get; set; }
    public bool Checked { get; set; }
    public bool IsDefault { get; set; }
    public bool HasSubmenu { get; set; }
    /// <summary>For <see cref="ShellContextMenu.OpenSubmenu"/>; 0 = none.</summary>
    public int SubmenuKey { get; set; }
}

/// <summary>
/// The menu Windows itself shows on a right-click ("Show more options"), other programs' commands included: read here, drawn by the
/// page, and the chosen command run by the same shell object. Everything on ONE <see cref="ShellStaThread"/>.
/// COM through raw vtable slots, as in NativeFolderPicker (AOT, and the net48 host links this file).
/// </summary>
public sealed unsafe class ShellContextMenu : IDisposable
{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SHParseDisplayName(char* name, nint bindContext, nint* pidl, uint attributesIn, uint* attributesOut);
    [DllImport("shell32.dll")] private static extern int SHBindToObject(nint parent, nint pidl, nint bindContext, Guid* iid, nint* result);
    [DllImport("shell32.dll")] private static extern nint ILFindLastID(nint pidl);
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
    private static readonly Guid IID_IContextMenu2 = new("000214F4-0000-0000-C000-000000000046");
    private static readonly Guid IID_IContextMenu3 = new("BCFCE0A0-EC17-11D0-8D10-00A0C90F2719");

    // Vtable slots; 0-2 are IUnknown.
    private const int SlotQueryInterface = 0, SlotRelease = 2;
    private const int SlotCreateViewObject = 8, SlotGetUIObjectOf = 10;                        // IShellFolder
    private const int SlotQueryContextMenu = 3, SlotInvokeCommand = 4, SlotGetCommandString = 5; // IContextMenu
    private const int SlotHandleMenuMsg = 6, SlotHandleMenuMsg2 = 7;                             // IContextMenu2 / 3

    private const uint FirstId = 1, LastId = 0x7FFF;
    private const uint CMF_CANRENAME = 0x10, CMF_EXTENDEDVERBS = 0x100;
    private const uint WM_INITMENUPOPUP = 0x0117;

    private static nint Vtbl(nint obj, int slot) => (*(nint**)obj)[slot];
    private static void Release(nint obj) { if (obj != 0) ((delegate* unmanaged[Stdcall]<nint, uint>)Vtbl(obj, SlotRelease))(obj); }
    private static void Check(int hr, string what) { if (hr < 0) throw new Win32Exception(hr, what + " failed: 0x" + hr.ToString("X8")); }

    private readonly string _folder;
    private readonly Dictionary<int, (nint Menu, int Position)> _submenus = new();
    private nint _context, _context2, _context3, _menu;

    /// <summary>The menu's own lines. A submenu's lines are read when it opens.</summary>
    public List<ShellMenuItem> Items { get; private set; } = new();

    private ShellContextMenu(string folder) => _folder = folder;

    /// <summary>The menu of <paramref name="paths"/> (all in <paramref name="folder"/>), or, with none, of the folder's empty space.
    /// <paramref name="extended"/>: as with Shift held.</summary>
    public static ShellContextMenu Open(string folder, IReadOnlyList<string> paths, bool extended)
    {
        var result = new ShellContextMenu(folder);
        try { result.Load(paths, extended); return result; }
        catch { result.Dispose(); throw; }
    }

    private void Load(IReadOnlyList<string> paths, bool extended)
    {
        var pidls = new List<nint>();
        nint shellFolder = 0;
        try
        {
            nint folderPidl = Parse(_folder);
            pidls.Add(folderPidl);
            Guid iid = IID_IShellFolder;
            Check(SHBindToObject(0, folderPidl, 0, &iid, &shellFolder), "SHBindToObject");

            iid = IID_IContextMenu;
            nint context = 0;
            if (paths.Count == 0)
                Check(((delegate* unmanaged[Stdcall]<nint, nint, Guid*, nint*, int>)Vtbl(shellFolder, SlotCreateViewObject))(shellFolder, 0, &iid, &context), "CreateViewObject");
            else
            {
                var children = new nint[paths.Count];
                for (int i = 0; i < children.Length; i++)
                {
                    nint item = Parse(paths[i]);
                    pidls.Add(item);
                    children[i] = ILFindLastID(item);
                }
                fixed (nint* list = children)
                    Check(((delegate* unmanaged[Stdcall]<nint, nint, uint, nint*, Guid*, uint*, nint*, int>)Vtbl(shellFolder, SlotGetUIObjectOf))
                        (shellFolder, 0, (uint)children.Length, list, &iid, null, &context), "GetUIObjectOf");
            }
            _context = context;
            _context3 = Query(IID_IContextMenu3);
            if (_context3 == 0) _context2 = Query(IID_IContextMenu2);

            _menu = CreatePopupMenu();
            uint flags = CMF_CANRENAME | (extended ? CMF_EXTENDEDVERBS : 0);
            Check(((delegate* unmanaged[Stdcall]<nint, nint, uint, uint, uint, uint, int>)Vtbl(_context, SlotQueryContextMenu))
                (_context, _menu, 0, FirstId, LastId, flags), "QueryContextMenu");
            Items = Read(_menu);
        }
        finally
        {
            Release(shellFolder);
            foreach (nint pidl in pidls) CoTaskMemFree(pidl);
        }
    }

    private static nint Parse(string path)
    {
        nint pidl = 0;
        fixed (char* name = path) Check(SHParseDisplayName(name, 0, &pidl, 0, null), "SHParseDisplayName");
        return pidl;
    }

    private nint Query(Guid iid)
    {
        nint result = 0;
        return ((delegate* unmanaged[Stdcall]<nint, Guid*, nint*, int>)Vtbl(_context, SlotQueryInterface))(_context, &iid, &result) >= 0 ? result : 0;
    }

    /// <summary>A submenu's lines. Its owner fills it now, as when Windows opens it.</summary>
    public List<ShellMenuItem> OpenSubmenu(int submenuKey)
    {
        if (!_submenus.TryGetValue(submenuKey, out var submenu)) return new List<ShellMenuItem>();
        nint position = submenu.Position, answer = 0;
        if (_context3 != 0)
            ((delegate* unmanaged[Stdcall]<nint, uint, nint, nint, nint*, int>)Vtbl(_context3, SlotHandleMenuMsg2))(_context3, WM_INITMENUPOPUP, submenu.Menu, position, &answer);
        else if (_context2 != 0)
            ((delegate* unmanaged[Stdcall]<nint, uint, nint, nint, int>)Vtbl(_context2, SlotHandleMenuMsg))(_context2, WM_INITMENUPOPUP, submenu.Menu, position);
        return Read(submenu.Menu);
    }

    private List<ShellMenuItem> Read(nint menu)
    {
        var items = new List<ShellMenuItem>();
        int count = GetMenuItemCount(menu);
        const int TextSize = 1024;
        char* text = stackalloc char[TextSize];
        for (int i = 0; i < count; i++)
        {
            text[0] = '\0';
            var info = new MenuItemInfo
            {
                Size = (uint)sizeof(MenuItemInfo),
                Mask = 0x1 | 0x2 | 0x4 | 0x40 | 0x80 | 0x100,   // state, id, submenu, string, bitmap, type
                Text = text, TextLength = TextSize,
            };
            if (GetMenuItemInfoW(menu, (uint)i, 1, &info) == 0) continue;
            if ((info.Type & 0x800) != 0)
            {
                if (items.Count > 0 && !items[items.Count - 1].Separator) items.Add(new ShellMenuItem { Separator = true });
                continue;
            }
            var item = new ShellMenuItem
            {
                Label = CleanLabel(new string(text)),
                Disabled = (info.State & 0x3) != 0,
                Checked = (info.State & 0x8) != 0,
                IsDefault = (info.State & 0x1000) != 0,
            };
            if (info.Submenu != 0)
            {
                item.HasSubmenu = true;
                item.SubmenuKey = _submenus.Count + 1;
                _submenus[item.SubmenuKey] = (info.Submenu, i);
            }
            else if (info.Id >= FirstId && info.Id <= LastId)
            {
                item.Id = (int)info.Id;
                item.Verb = VerbOf(info.Id - FirstId);
            }
            if (item.Label.Length == 0) item.Label = item.Verb;   // drawn by its program, no text to read
            if (item.Label.Length == 0) { System.Diagnostics.Trace.WriteLine("[shell menu] an item without text or name was left out, id " + info.Id); continue; }
            // Small values are Windows' own marks and -1 is "ask the program to draw it": not bitmaps.
            if (info.Bitmap > 11) { var png = ShellBitmapPng.From(info.Bitmap); if (png != null) item.IconPng = Convert.ToBase64String(png); }
            items.Add(item);
        }
        while (items.Count > 0 && items[items.Count - 1].Separator) items.RemoveAt(items.Count - 1);
        return items;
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

    /// <summary>The text without its key: "&amp;Copy\tCtrl+C" is "Copy", and "&amp;&amp;" is a real ampersand.</summary>
    internal static string CleanLabel(string text)
    {
        int tab = text.IndexOf('\t');
        if (tab >= 0) text = text.Substring(0, tab);
        var clean = new StringBuilder(text.Length);
        for (int i = 0; i < text.Length; i++)
        {
            if (text[i] == '&' && ++i >= text.Length) break;
            clean.Append(text[i]);
        }
        return clean.ToString().Trim();
    }

    /// <summary>Runs a command. It may show a window of its own and return only when that closes. <paramref name="shift"/>: as with Shift
    /// held - "delete" then deletes for good, after Windows' own question.</summary>
    public void Invoke(int id, nint ownerWindow, bool shift = false)
    {
        if (id < FirstId || id > LastId) throw new ArgumentOutOfRangeException(nameof(id));
        fixed (char* directory = _folder)
        {
            var info = new InvokeInfo
            {
                Size = (uint)sizeof(InvokeInfo),
                Mask = 0x4000u | (shift ? 0x10000000u : 0),   // CMIC_MASK_UNICODE, CMIC_MASK_SHIFT_DOWN
                Hwnd = ownerWindow,
                Verb = (nint)(id - FirstId),
                VerbW = (nint)(id - FirstId),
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
        Release(_context3); Release(_context2); Release(_context);
        _menu = _context3 = _context2 = _context = 0;
        _submenus.Clear();
    }
}
