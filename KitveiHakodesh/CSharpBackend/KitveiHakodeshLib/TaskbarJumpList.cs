using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using KitveiHakodeshLib.Bridge;

namespace KitveiHakodeshLib
{
    /// <summary>
    /// The taskbar jump list's own group with the home page history (the page sends the list
    /// whenever it changes). Each item launches this exe with a <see cref="RecentLocationLink"/>,
    /// which the running app forwards to the page like any other link.
    ///
    /// Off unless the standalone app opts in (in the Word add-in the process is WINWORD.EXE, and the
    /// list would replace Word's own). The app's taskbar button has no explicit AppUserModelID, so
    /// the list is the process's default one - the same one Windows' "Recent" group belongs to.
    ///
    /// Windows refuses a whole group (E_ACCESSDENIED) that holds an item the user removed with
    /// "Remove from this list", so those are kept out for the rest of the session.
    /// </summary>
    public static class TaskbarJumpList
    {
        /// <summary>Set by the standalone app at startup.</summary>
        public static bool Enabled { get; set; }

        public sealed class Item
        {
            public string Id;
            public string Title;
            public string Description;
        }

        private static readonly HashSet<string> RemovedArguments = new HashSet<string>(StringComparer.Ordinal);
        private static string _lastApplied;
        private static int removedCountWas;

        /// <summary>UI thread (COM, STA). Replaces the app's group; an empty list removes it.</summary>
        public static void Set(string category, IReadOnlyList<Item> items)
        {
            if (!Enabled) return;
            try { Apply(category, items); }
            catch (Exception ex) { HostErrorLog.Report("TaskbarJumpList.Set", ex); }
        }

        private static void Apply(string category, IReadOnlyList<Item> items)
        {
            string exe = System.Windows.Forms.Application.ExecutablePath;
            var list = (ICustomDestinationList)new DestinationList();
            Guid objectArrayId = typeof(IObjectArray).GUID;
            list.BeginList(out uint maxSlots, ref objectArrayId, out object removedObject);
            try
            {
                CollectRemoved((IObjectArray)removedObject);

                var links = (IObjectCollection)new EnumerableObjectCollection();
                var signature = new StringBuilder(category ?? "");
                uint added = 0;
                foreach (Item item in items ?? Array.Empty<Item>())
                {
                    if (added >= maxSlots) break;
                    if (string.IsNullOrEmpty(item?.Id) || string.IsNullOrWhiteSpace(item.Title)) continue;
                    string arguments = RecentLocationLink.For(item.Id);
                    if (RemovedArguments.Contains(arguments)) continue;
                    links.AddObject(MakeLink(exe, arguments, item.Title.Trim(), item.Description));
                    signature.Append('\n').Append(arguments).Append('\t').Append(item.Title).Append('\t').Append(item.Description);
                    added++;
                }

                // The page resends on every history change; most leave the shown items as they were.
                if (signature.ToString() == _lastApplied && removedCountWas == RemovedArguments.Count)
                {
                    list.AbortList();
                    return;
                }
                if (added > 0 && !string.IsNullOrWhiteSpace(category))
                    list.AppendCategory(category, (IObjectArray)links);
                list.CommitList();
                _lastApplied = signature.ToString();
                removedCountWas = RemovedArguments.Count;
            }
            catch
            {
                try { list.AbortList(); } catch (Exception swallowed) { HostErrorLog.Report("TaskbarJumpList.Apply", swallowed); }
                throw;
            }
        }

        private static void CollectRemoved(IObjectArray removed)
        {
            if (removed == null) return;
            removed.GetCount(out uint count);
            Guid linkId = typeof(IShellLinkW).GUID;
            for (uint i = 0; i < count; i++)
            {
                removed.GetAt(i, ref linkId, out object entry);
                if (!(entry is IShellLinkW link)) continue;
                var arguments = new StringBuilder(32768); // an escaped Hebrew id is 6 chars a letter
                link.GetArguments(arguments, arguments.Capacity);
                if (arguments.Length > 0) RemovedArguments.Add(arguments.ToString());
            }
        }

        private static IShellLinkW MakeLink(string exe, string arguments, string title, string description)
        {
            var link = (IShellLinkW)new ShellLink();
            link.SetPath(exe);
            link.SetArguments(arguments);
            link.SetIconLocation(exe, 0);
            if (!string.IsNullOrEmpty(description))
                link.SetDescription(description.Length > 259 ? description.Substring(0, 259) : description);

            // The text the jump list shows is the link's title property, not its file name.
            var store = (IPropertyStore)link;
            var key = new PropertyKey { fmtid = new Guid("F29F85E0-4FF9-1068-AB91-08002B27B3D9"), pid = 2 }; // PKEY_Title
            var value = new PropVariant { vt = 31 /* VT_LPWSTR */, pointer = Marshal.StringToCoTaskMemUni(title) };
            try
            {
                store.SetValue(ref key, ref value);
                store.Commit();
            }
            finally { Marshal.FreeCoTaskMem(value.pointer); }
            return link;
        }

        // ── COM ─────────────────────────────────────────────────────────────────

        [ComImport, Guid("77f10cf0-3db5-4966-b520-b7c54fd35ed6"), ClassInterface(ClassInterfaceType.None)]
        private class DestinationList { }

        [ComImport, Guid("2d3468c1-36a7-43b6-ac24-d3f02fd9607a"), ClassInterface(ClassInterfaceType.None)]
        private class EnumerableObjectCollection { }

        [ComImport, Guid("00021401-0000-0000-C000-000000000046"), ClassInterface(ClassInterfaceType.None)]
        private class ShellLink { }

        [ComImport, Guid("6332DEBF-87B5-4670-90C0-5E57B408A49E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface ICustomDestinationList
        {
            void SetAppID([MarshalAs(UnmanagedType.LPWStr)] string appId);
            void BeginList(out uint minSlots, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out object removed);
            void AppendCategory([MarshalAs(UnmanagedType.LPWStr)] string category, [MarshalAs(UnmanagedType.Interface)] IObjectArray items);
            void AppendKnownCategory(int category);
            void AddUserTasks([MarshalAs(UnmanagedType.Interface)] IObjectArray tasks);
            void CommitList();
            void GetRemovedDestinations(ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out object removed);
            void DeleteList([MarshalAs(UnmanagedType.LPWStr)] string appId);
            void AbortList();
        }

        [ComImport, Guid("92CA9DCD-5622-4bba-A805-5E9F541BD8C9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IObjectArray
        {
            void GetCount(out uint count);
            void GetAt(uint index, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out object value);
        }

        [ComImport, Guid("5632b1a4-e38a-400a-928a-d4cd63230295"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IObjectCollection
        {
            // IObjectArray
            void GetCount(out uint count);
            void GetAt(uint index, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out object value);
            // IObjectCollection
            void AddObject([MarshalAs(UnmanagedType.Interface)] object value);
            void AddFromArray([MarshalAs(UnmanagedType.Interface)] IObjectArray source);
            void RemoveObjectAt(uint index);
            void Clear();
        }

        [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IShellLinkW
        {
            void GetPath([MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int maxPath, IntPtr findData, uint flags);
            void GetIDList(out IntPtr idList);
            void SetIDList(IntPtr idList);
            void GetDescription([MarshalAs(UnmanagedType.LPWStr)] StringBuilder name, int maxName);
            void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string name);
            void GetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] StringBuilder dir, int maxPath);
            void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string dir);
            void GetArguments([MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int maxPath);
            void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
            void GetHotkey(out short hotkey);
            void SetHotkey(short hotkey);
            void GetShowCmd(out int showCmd);
            void SetShowCmd(int showCmd);
            void GetIconLocation([MarshalAs(UnmanagedType.LPWStr)] StringBuilder iconPath, int maxPath, out int icon);
            void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string iconPath, int icon);
            void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string relativePath, uint reserved);
            void Resolve(IntPtr hwnd, uint flags);
            void SetPath([MarshalAs(UnmanagedType.LPWStr)] string file);
        }

        [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IPropertyStore
        {
            void GetCount(out uint count);
            void GetAt(uint index, out PropertyKey key);
            void GetValue(ref PropertyKey key, out PropVariant value);
            void SetValue(ref PropertyKey key, ref PropVariant value);
            void Commit();
        }

        [StructLayout(LayoutKind.Sequential, Pack = 4)]
        private struct PropertyKey
        {
            public Guid fmtid;
            public uint pid;
        }

        // PROPVARIANT: a 2-byte type, 6 reserved bytes, then the value (16 bytes on x86, 24 on x64).
        [StructLayout(LayoutKind.Sequential)]
        private struct PropVariant
        {
            public ushort vt;
            public ushort reserved1, reserved2, reserved3;
            public IntPtr pointer;
            public IntPtr pointer2;
        }
    }
}
