using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace KleiKodesh.ProgramInPane
{
    /// <summary>One entry of the picker: a Store app (by app id) or a program (by its exe).</summary>
    internal sealed class PickedApp
    {
        public string Name, AppId, ExePath;
        public bool IsStoreApp => AppId != null;
        public Image Icon;
        public string IconName;
    }

    /// <summary>
    /// The app picker: a search box, the apps as a list of tiles (icon, name, "Store app" / "Program"), Open / Cancel,
    /// and "Browse for a program..." for any other exe. Standard controls only, laid out by a table that sizes itself,
    /// so it scales with the display (nothing drawn by hand). Lists everything in the Start menu that can be started
    /// here: Store apps (by app id) and programs whose entry leads to an .exe.
    /// </summary>
    internal sealed class AppPicker : Form
    {
        List<PickedApp> _all = new List<PickedApp>();
        readonly TextBox _search;
        readonly ListView _list;
        readonly ImageList _icons;
        readonly Button _open;
        readonly ProgressBar _progress;

        public PickedApp Choice { get; private set; }
        public string BrowsedExe { get; private set; }

        public AppPicker()
        {
            Text = KleiKodesh.Helpers.AddinUiLanguage.T("פתיחה בחלונית", "Open in pane");
            RightToLeft = KleiKodesh.Helpers.AddinUiLanguage.IsEnglish ? RightToLeft.No : RightToLeft.Yes;
            RightToLeftLayout = RightToLeft == RightToLeft.Yes;
            Font = new Font("Segoe UI", 9f);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.Sizable;
            MinimizeBox = MaximizeBox = ShowInTaskbar = false;
            float k;
            using (var g = CreateGraphics()) k = g.DpiX / 96f;
            int S(int px) => (int)Math.Round(px * k);
            ClientSize = new Size(S(440), S(540));
            MinimumSize = new Size(S(340), S(360));

            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 5, Padding = new Padding(S(14)) };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));

            var title = new Label { Text = KleiKodesh.Helpers.AddinUiLanguage.T("בחר אפליקציה לפתיחה בחלונית", "Choose an app to open in the pane"), AutoSize = true, Font = new Font("Segoe UI Semibold", 12f), Margin = new Padding(0, 0, 0, S(10)) };
            _search = new TextBox { Dock = DockStyle.Fill, Margin = new Padding(0, 0, 0, S(8)) };
            _search.HandleCreated += (s, e) => SendMessage(_search.Handle, 0x1501 /*EM_SETCUEBANNER*/, (IntPtr)1, KleiKodesh.Helpers.AddinUiLanguage.T("חיפוש", "Search"));
            _search.TextChanged += (s, e) => Fill();
            _search.KeyDown += (s, e) =>
            {
                if (e.KeyCode == Keys.Down && _list.Items.Count > 0) { _list.Focus(); Select(0); e.Handled = true; }
                if (e.KeyCode == Keys.Enter) { Accept(); e.Handled = e.SuppressKeyPress = true; }
            };

            _icons = new ImageList { ImageSize = new Size(S(32), S(32)), ColorDepth = ColorDepth.Depth32Bit };
            _list = new ListView
            {
                Dock = DockStyle.Fill, View = View.Tile, MultiSelect = false, HideSelection = false,
                LargeImageList = _icons, FullRowSelect = true, Margin = new Padding(0),
            };
            _list.Columns.Add("Name");
            _list.Columns.Add("Kind");
            _list.Resize += (s, e) => FitTiles();
            _list.SelectedIndexChanged += (s, e) => _open.Enabled = _list.SelectedItems.Count > 0;
            _list.ItemActivate += (s, e) => Accept();

            var buttons = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 3, RowCount = 1, Margin = new Padding(0, S(12), 0, 0) };
            buttons.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            buttons.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            buttons.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            var browse = new LinkLabel { Text = KleiKodesh.Helpers.AddinUiLanguage.T("בחר תוכנה מהמחשב...", "Browse for a program..."), AutoSize = true, Anchor = AnchorStyles.Left, Margin = new Padding(0) };
            browse.LinkClicked += (s, e) => Browse();
            _open = new Button { Text = KleiKodesh.Helpers.AddinUiLanguage.T("פתח", "Open"), AutoSize = true, MinimumSize = new Size(S(84), 0), FlatStyle = FlatStyle.System, Enabled = false, Margin = new Padding(0, 0, S(8), 0) };
            _open.Click += (s, e) => Accept();
            var cancel = new Button { Text = KleiKodesh.Helpers.AddinUiLanguage.T("ביטול", "Cancel"), AutoSize = true, MinimumSize = new Size(S(84), 0), FlatStyle = FlatStyle.System, DialogResult = DialogResult.Cancel, Margin = new Padding(0) };
            buttons.Controls.Add(browse, 0, 0);
            buttons.Controls.Add(_open, 1, 0);
            buttons.Controls.Add(cancel, 2, 0);
            AcceptButton = _open; CancelButton = cancel;

            layout.Controls.Add(title, 0, 0);
            layout.Controls.Add(_search, 0, 1);
            // While the list loads: a moving bar for the names, then counting the icons; gone when all are in.
            _progress = new ProgressBar { Dock = DockStyle.Fill, Height = S(6), Style = ProgressBarStyle.Marquee, MarqueeAnimationSpeed = 30, Margin = new Padding(0, 0, 0, S(8)) };
            layout.Controls.Add(_progress, 0, 2);
            layout.Controls.Add(_list, 0, 3);
            layout.Controls.Add(buttons, 0, 4);
            Controls.Add(layout);

            Shown += (s, e) => { FitTiles(); _search.Focus(); LoadInBackground(); };
        }

        /// <summary>One tile per row, as wide as the list.</summary>
        void FitTiles()
        {
            int width = _list.ClientSize.Width - 4;
            if (width > 0) _list.TileSize = new Size(width, _icons.ImageSize.Height + 12);
        }

        void Select(int index)
        {
            if (index < 0 || index >= _list.Items.Count) return;
            _list.Items[index].Selected = _list.Items[index].Focused = true;
            _list.EnsureVisible(index);
        }

        /// <summary>
        /// The dialog shows at once; the list is read on a background thread (the shell wants one of its own kind):
        /// names first, then the icons, which are the slow part (~100 apps: seconds).
        /// </summary>
        void LoadInBackground()
        {
            var thread = new System.Threading.Thread(() =>
            {
              try
              {
                var apps = InstalledApps(withIcons: false);
                if (!Post(() => { _all = apps; Fill(); _progress.Style = ProgressBarStyle.Continuous; _progress.Maximum = Math.Max(1, apps.Count); _progress.Value = 0; })) return;
                foreach (var a in apps)
                {
                    var icon = IconOf(a.IconName);
                    if (!Post(() =>
                    {
                        if (icon != null) { _icons.Images.Add(a.IconName, icon); icon.Dispose(); foreach (ListViewItem item in _list.Items) if (item.Tag == a) item.ImageKey = a.IconName; }
                        _progress.Value = Math.Min(_progress.Maximum, _progress.Value + 1);
                    })) return;
                }
                Post(() => _progress.Visible = false);
              }
              catch (Exception ex)
              {
                  ProgramHost.Log("app list failed: " + ex);
                  Post(() => { _progress.Visible = false; MessageBox.Show(this, KleiKodesh.Helpers.AddinUiLanguage.T("לא ניתן לקרוא את רשימת התוכנות: ", "The list of programs could not be read: ") + ex.Message, Text); });
              }
            }) { IsBackground = true, Name = "App picker list" };
            thread.SetApartmentState(System.Threading.ApartmentState.STA);
            thread.Start();
        }

        bool Post(Action a)
        {
            if (IsDisposed || !IsHandleCreated) return false;
            try { BeginInvoke(a); return true; } catch (InvalidOperationException) { return false; }
        }

        void Fill()
        {
            string q = _search.Text.Trim();
            _list.BeginUpdate();
            _list.Items.Clear();
            foreach (var a in _all)
                if (q.Length == 0 || a.Name.IndexOf(q, StringComparison.CurrentCultureIgnoreCase) >= 0)
                    _list.Items.Add(new ListViewItem(new[] { a.Name, a.IsStoreApp ? KleiKodesh.Helpers.AddinUiLanguage.T("אפליקציה", "App") : KleiKodesh.Helpers.AddinUiLanguage.T("תוכנה", "Program") }) { Tag = a, ImageKey = _icons.Images.ContainsKey(a.IconName) ? a.IconName : null });
            _list.EndUpdate();
            if (q.Length > 0) Select(0);
            _open.Enabled = _list.SelectedItems.Count > 0;
        }

        protected override void OnFormClosed(FormClosedEventArgs e) { base.OnFormClosed(e); _icons.Dispose(); }

        void Accept()
        {
            if (_list.SelectedItems.Count == 0 || !(_list.SelectedItems[0].Tag is PickedApp a)) return;
            Choice = a; DialogResult = DialogResult.OK;
        }

        void Browse()
        {
            using (var dialog = new OpenFileDialog { Filter = KleiKodesh.Helpers.AddinUiLanguage.T("תוכנות", "Programs") + " (*.exe)|*.exe", Title = KleiKodesh.Helpers.AddinUiLanguage.T("בחר תוכנה לפתיחה בחלונית", "Choose a program to open in the pane") })
                if (dialog.ShowDialog(this) == DialogResult.OK) { BrowsedExe = dialog.FileName; DialogResult = DialogResult.OK; }
        }

        // ---------------------------------------------------------------- the list of apps

        /// <summary>
        /// Everything in the Start menu (Windows' Apps folder) that can be started here: Store apps by their app id, and
        /// programs whose entry leads to an existing .exe. Sorted by name, each with its icon.
        /// </summary>
        public static List<PickedApp> InstalledApps(bool withIcons = true)
        {
            var apps = new List<PickedApp>();
            var seen = new HashSet<string>(StringComparer.CurrentCultureIgnoreCase);
            object Call(object o, string member, params object[] args) =>
                o.GetType().InvokeMember(member, System.Reflection.BindingFlags.InvokeMethod | System.Reflection.BindingFlags.GetProperty, null, o, args);
            var shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
            try
            {
                var items = Call(Call(shell, "NameSpace", "shell:AppsFolder"), "Items");
                foreach (var item in (System.Collections.IEnumerable)items)
                {
                    string id = Call(item, "Path") as string, name = Call(item, "Name") as string;
                    Marshal.ReleaseComObject(item);
                    if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(name) || !seen.Add(name)) continue;
                    var app = new PickedApp { Name = name };
                    if (id.Contains("!")) app.AppId = id;
                    else
                    {
                        string exe = ResolveKnownFolder(id);
                        if (exe == null || !exe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) || !System.IO.File.Exists(exe)) continue;
                        app.ExePath = exe;
                    }
                    app.IconName = "shell:AppsFolder\\" + id;
                    if (withIcons) app.Icon = IconOf(app.IconName);
                    apps.Add(app);
                }
            }
            finally { Marshal.FinalReleaseComObject(shell); }
            return apps.OrderBy(a => a.Name, StringComparer.CurrentCultureIgnoreCase).ToList();
        }

        /// <summary>"{known-folder-guid}\sub\app.exe" (how the Apps folder names many programs) to a real path.</summary>
        static string ResolveKnownFolder(string id)
        {
            if (!id.StartsWith("{")) return id;
            int end = id.IndexOf('}');
            if (end < 0 || !Guid.TryParse(id.Substring(0, end + 1), out var folder)) return null;
            if (SHGetKnownFolderPath(folder, 0, IntPtr.Zero, out IntPtr p) != 0) return null;
            try { return Marshal.PtrToStringUni(p) + id.Substring(end + 1); }
            finally { Marshal.FreeCoTaskMem(p); }
        }

        /// <summary>Icons already read from the shell, as PNG files beside the add-in (the picker opens fast the next time).</summary>
        static readonly string IconCache = System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "cache", "app-icons");

        static string IconCacheFile(string parsingName)
        {
            using (var sha = System.Security.Cryptography.SHA1.Create())
                return System.IO.Path.Combine(IconCache, BitConverter.ToString(sha.ComputeHash(System.Text.Encoding.UTF8.GetBytes(parsingName))).Replace("-", "") + ".png");
        }

        /// <summary>The app's icon, 32 px, as Windows shows it in the Start menu: from the cache, else from the shell (then cached).</summary>
        internal static Image IconOf(string parsingName)
        {
            string file = null;
            try
            {
                file = IconCacheFile(parsingName);
                if (System.IO.File.Exists(file))
                    using (var stream = new System.IO.MemoryStream(System.IO.File.ReadAllBytes(file)))
                    using (var cached = Image.FromStream(stream))
                        return new Bitmap(cached);                         // no lock on the file
            }
            catch (Exception ex) { ProgramHost.Log("cached icon of " + parsingName + ": " + ex.Message); }
            var icon = ShellIconOf(parsingName);
            if (icon != null && file != null)
                try { System.IO.Directory.CreateDirectory(IconCache); icon.Save(file, System.Drawing.Imaging.ImageFormat.Png); }
                catch (Exception ex) { ProgramHost.Log("cache icon of " + parsingName + ": " + ex.Message); }
            return icon;
        }

        static Image ShellIconOf(string parsingName)
        {
            try
            {
                var iid = typeof(IShellItemImageFactory).GUID;
                if (SHCreateItemFromParsingName(parsingName, IntPtr.Zero, ref iid, out IShellItemImageFactory factory) != 0) return null;
                try
                {
                    if (factory.GetImage(new SIZE { cx = 32, cy = 32 }, 0x4 /*SIIGBF_ICONONLY*/, out IntPtr hbitmap) != 0) return null;
                    try { return BitmapWithAlpha(hbitmap); }
                    finally { DeleteObject(hbitmap); }
                }
                finally { Marshal.ReleaseComObject(factory); }
            }
            catch (Exception ex) { ProgramHost.Log("icon of " + parsingName + ": " + ex.Message); return null; }
        }

        /// <summary>A 32-bit shell bitmap with its transparency kept (Image.FromHbitmap drops it).</summary>
        static Bitmap BitmapWithAlpha(IntPtr hbitmap)
        {
            using (var source = Image.FromHbitmap(hbitmap))
            {
                var rect = new Rectangle(0, 0, source.Width, source.Height);
                var data = source.LockBits(rect, System.Drawing.Imaging.ImageLockMode.ReadOnly, source.PixelFormat);
                try
                {
                    using (var copy = new Bitmap(data.Width, data.Height, data.Stride, System.Drawing.Imaging.PixelFormat.Format32bppArgb, data.Scan0))
                        return new Bitmap(copy);
                }
                finally { source.UnlockBits(data); }
            }
        }

        [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellItemImageFactory { [PreserveSig] int GetImage(SIZE size, int flags, out IntPtr hbitmap); }
        [StructLayout(LayoutKind.Sequential)] struct SIZE { public int cx, cy; }
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        static extern int SHCreateItemFromParsingName(string path, IntPtr bindContext, ref Guid iid, out IShellItemImageFactory item);
        [DllImport("shell32.dll")] static extern int SHGetKnownFolderPath([MarshalAs(UnmanagedType.LPStruct)] Guid id, int flags, IntPtr token, out IntPtr path);
        [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, string l);
    }
}
