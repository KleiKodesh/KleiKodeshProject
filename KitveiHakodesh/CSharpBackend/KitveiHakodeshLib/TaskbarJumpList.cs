using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Core.Common;
using KitveiHakodeshLib.Bridge;

namespace KitveiHakodeshLib
{
    /// <summary>
    /// The taskbar jump list: a group with the home page history, and the workspaces as its tasks
    /// (the page sends both whenever they change). Each item launches this exe with a link
    /// (<see cref="RecentLocationLink"/>, <see cref="WorkspaceLink"/>), which the running app
    /// forwards to the page like any other link.
    ///
    /// The workspaces are tasks, not a second group: Windows shows a set number of items for all
    /// groups together (10 by default), and tasks are not part of that number
    /// (ICustomDestinationList::BeginList, pcMinSlots), so they take none of the history's places.
    /// The tasks' heading is Windows' own and cannot be changed.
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
            /// <summary>The link this exe is launched with.</summary>
            public string Arguments;
            public string Title;
            public string Description;
            /// <summary>The item's tab strip icon key; its .ico in <see cref="IconFolder"/>, else the app icon.</summary>
            public string IconKey;
        }

        /// <summary>
        /// The history group's heading, in Windows' display language and not the app's: the rest of the menu is
        /// Windows' own. The app never sets CurrentUICulture, so it is the user's Windows display language.
        /// </summary>
        private static string Category =>
            CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "he" ? "נפתחו לאחרונה" : "Recently opened";

        private static readonly HashSet<string> RemovedArguments = new HashSet<string>(StringComparer.Ordinal);
        private static string _lastApplied;
        private static int removedCountWas;
        private static IReadOnlyList<Item> _lastItems;
        private static IReadOnlyList<Item> _lastTasks;
        private static string _iconFolder;

        /// <summary>UI thread (COM, STA). Replaces the app's group and tasks; an empty list removes its part.</summary>
        public static void Set(IReadOnlyList<Item> items, IReadOnlyList<Item> tasks)
        {
            if (!Enabled) return;
            _lastItems = items;
            _lastTasks = tasks;
            try { Apply(items, tasks); }
            catch (Exception ex) { HostErrorLog.Report("TaskbarJumpList.Set", ex); }
        }

        /// <summary>The icon keys of <paramref name="items"/> with no saved .ico yet: the page draws only those.</summary>
        public static string[] MissingIcons(IReadOnlyList<Item> items)
        {
            if (!Enabled || items == null) return Array.Empty<string>();
            var missing = new HashSet<string>(StringComparer.Ordinal);
            try
            {
                foreach (Item item in items)
                    if (!string.IsNullOrEmpty(item?.IconKey) && !File.Exists(IconPath(item.IconKey)))
                        missing.Add(item.IconKey);
            }
            catch (Exception ex) { HostErrorLog.Report("TaskbarJumpList.MissingIcons", ex); }
            return missing.ToArray();
        }

        /// <summary>
        /// Saves each icon (one PNG per size) as an .ico, then shows the last list again with them.
        /// UI thread. A failed save leaves that item on the app icon.
        /// </summary>
        public static void SaveIcons(IReadOnlyList<KeyValuePair<string, byte[][]>> icons)
        {
            if (!Enabled || icons == null || icons.Count == 0) return;
            foreach (var icon in icons)
            {
                try
                {
                    string path = IconPath(icon.Key);
                    string temp = path + ".tmp";
                    File.WriteAllBytes(temp, IcoFromPngs(icon.Value));
                    if (File.Exists(path)) File.Delete(path);
                    File.Move(temp, path);
                }
                catch (Exception ex) { HostErrorLog.Report("TaskbarJumpList.SaveIcons " + icon.Key, ex); }
            }
            if (_lastItems != null) Set(_lastItems, _lastTasks);
        }

        /// <summary>
        /// jump-list-icons\&lt;app version&gt; beside the app: a new version may draw its icons
        /// differently, so its first use starts a fresh folder and removes the older ones.
        /// </summary>
        private static string IconFolder
        {
            get
            {
                if (_iconFolder != null) return _iconFolder;
                string root = AppRootFolder.Subfolder(AppRootFolder.JumpListIcons);
                string version = System.Windows.Forms.Application.ProductVersion;
                foreach (char c in Path.GetInvalidFileNameChars()) version = version.Replace(c, '_');
                string folder = Path.Combine(root, version);
                Directory.CreateDirectory(folder);
                foreach (string old in Directory.GetDirectories(root))
                {
                    if (string.Equals(old, folder, StringComparison.OrdinalIgnoreCase)) continue;
                    try { Directory.Delete(old, true); }
                    catch (Exception ex) { HostErrorLog.Report("TaskbarJumpList: removing old icons " + old, ex); }
                }
                return _iconFolder = folder;
            }
        }

        /// <summary>The .ico of an icon key: a hash of the key, as site keys hold any character.</summary>
        private static string IconPath(string iconKey)
        {
            using (var sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(iconKey));
                var name = new StringBuilder(32);
                for (int i = 0; i < 16; i++) name.Append(hash[i].ToString("x2"));
                return Path.Combine(IconFolder, name + ".ico");
            }
        }

        /// <summary>An .ico holding each PNG as is (Windows Vista+ reads PNG entries); sizes from each PNG's header.</summary>
        private static byte[] IcoFromPngs(byte[][] pngs)
        {
            using (var ms = new MemoryStream())
            using (var w = new BinaryWriter(ms))
            {
                w.Write((ushort)0);
                w.Write((ushort)1);
                w.Write((ushort)pngs.Length);
                int offset = 6 + 16 * pngs.Length;
                foreach (byte[] png in pngs)
                {
                    if (png.Length < 24) throw new InvalidDataException("not a PNG");
                    int width = (png[16] << 24) | (png[17] << 16) | (png[18] << 8) | png[19];
                    int height = (png[20] << 24) | (png[21] << 16) | (png[22] << 8) | png[23];
                    w.Write((byte)(width >= 256 ? 0 : width));
                    w.Write((byte)(height >= 256 ? 0 : height));
                    w.Write((byte)0);   // no palette
                    w.Write((byte)0);   // reserved
                    w.Write((ushort)1); // planes
                    w.Write((ushort)32); // bits per pixel
                    w.Write(png.Length);
                    w.Write(offset);
                    offset += png.Length;
                }
                foreach (byte[] png in pngs) w.Write(png);
                w.Flush();
                return ms.ToArray();
            }
        }

        private static void Apply(IReadOnlyList<Item> items, IReadOnlyList<Item> tasks)
        {
            string category = Category;
            string exe = System.Windows.Forms.Application.ExecutablePath;
            var list = (ICustomDestinationList)new DestinationList();
            Guid objectArrayId = typeof(IObjectArray).GUID;
            list.BeginList(out uint maxSlots, ref objectArrayId, out object removedObject);
            try
            {
                CollectRemoved((IObjectArray)removedObject);

                var signature = new StringBuilder(category);
                IObjectCollection links = MakeLinks(exe, items, maxSlots, signature, out uint added);
                signature.Append("\n\ntasks");
                IObjectCollection taskLinks = MakeLinks(exe, tasks, uint.MaxValue, signature, out uint addedTasks);

                // The page resends on every history change; most leave the shown items as they were.
                if (signature.ToString() == _lastApplied && removedCountWas == RemovedArguments.Count)
                {
                    list.AbortList();
                    return;
                }
                bool refused = false;
                if (added > 0)
                {
                    // Refused when Windows' own "show recently opened items" setting is off: the
                    // tasks are still allowed then (ICustomDestinationList::AppendCategory, Remarks).
                    try { list.AppendCategory(category, (IObjectArray)links); }
                    catch (UnauthorizedAccessException ex) { refused = true; HostErrorLog.Report("TaskbarJumpList: history group refused", ex); }
                }
                if (addedTasks > 0) list.AddUserTasks((IObjectArray)taskLinks);
                list.CommitList();
                _lastApplied = refused ? null : signature.ToString(); // refused: the next send tries again
                removedCountWas = RemovedArguments.Count;
            }
            catch
            {
                try { list.AbortList(); } catch (Exception swallowed) { HostErrorLog.Report("TaskbarJumpList.Apply", swallowed); }
                throw;
            }
        }

        /// <summary>Up to <paramref name="max"/> shell links for the items, and what they show added to <paramref name="signature"/>.</summary>
        private static IObjectCollection MakeLinks(string exe, IReadOnlyList<Item> items, uint max, StringBuilder signature, out uint added)
        {
            var links = (IObjectCollection)new EnumerableObjectCollection();
            added = 0;
            foreach (Item item in items ?? Array.Empty<Item>())
            {
                if (added >= max) break;
                if (string.IsNullOrEmpty(item?.Arguments) || string.IsNullOrWhiteSpace(item.Title)) continue;
                if (RemovedArguments.Contains(item.Arguments)) continue;
                string icon = exe;
                if (!string.IsNullOrEmpty(item.IconKey))
                {
                    // An unreadable icon folder (read-only app folder) leaves the app icon.
                    try
                    {
                        string saved = IconPath(item.IconKey);
                        if (File.Exists(saved)) icon = saved;
                    }
                    catch (Exception ex) { HostErrorLog.Report("TaskbarJumpList: icon folder", ex); }
                }
                links.AddObject(MakeLink(exe, item.Arguments, item.Title.Trim(), item.Description, icon));
                signature.Append('\n').Append(item.Arguments).Append('\t').Append(item.Title).Append('\t').Append(item.Description).Append('\t').Append(icon);
                added++;
            }
            return links;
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

        private static IShellLinkW MakeLink(string exe, string arguments, string title, string description, string icon)
        {
            var link = (IShellLinkW)new ShellLink();
            link.SetPath(exe);
            link.SetArguments(arguments);
            link.SetIconLocation(icon, 0);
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
