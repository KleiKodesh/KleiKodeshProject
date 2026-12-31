using Microsoft.Win32;
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Drawing;
using System.Management;
using System.Security.Principal;
using System.Windows.Forms;

public static class OfficeThemeWatcher
{
    /* ================= STATE ================= */
    private static readonly HashSet<Control> _roots = new HashSet<Control>();
    private static ManagementEventWatcher _watcher;
    private static System.Threading.Tasks.Task _starting;   // the watcher's Start, off Word's thread
    private static bool _watcherRunning;

    private static readonly OfficeTheme _theme = new OfficeTheme();

    /* ================= PUBLIC API ================= */
    /// <summary>The task panes' background and text colours now (empty until a pane is attached).</summary>
    public static Color BackColor => _theme.BackColor;
    public static Color ForeColor => _theme.ForeColor;
    /// <summary>The panes are dark in the Office theme on now (read fresh, also before a pane is attached).</summary>
    public static bool IsDark => OfficePaneChrome.Fluent.IsDark(ReadCurrentTheme().BackColor);
    /// <summary>Reads the colours again (Office repainted in another colour) and applies them to every pane.</summary>
    public static void Refresh()
    {
        if (_roots.Count == 0) return;
        var watch = System.Diagnostics.Stopwatch.StartNew();
        UpdateThemeSafe(ReadCurrentTheme());
        OfficePaneChrome.SidePanes.Log("theme refresh in " + watch.ElapsedMilliseconds + " ms (" + _roots.Count + " roots)");
    }

    /// <summary>Raised on the UI thread after the Office theme changed and the panes took the new colours.</summary>
    public static event Action Changed;

    public static void Attach(Control root)
    {
        if (root == null || root.IsDisposed)
            return;

        bool startWatcher = false;

        lock (_roots)
        {
            if (_roots.Add(root))
            {
                root.ControlAdded += OnControlAdded;
                root.Disposed += OnRootDisposed;

                if (_roots.Count == 1)
                    startWatcher = true;
            }
        }

        if (startWatcher)
            EnsureWatcher();

        AttachRecursive(root);
    }

    /* ================= CONTROL LIFECYCLE ================= */
    private static void OnRootDisposed(object sender, EventArgs e)
    {
        var root = sender as Control;
        if (root == null) return;

        bool stopWatcher = false;

        lock (_roots)
        {
            root.ControlAdded -= OnControlAdded;
            root.Disposed -= OnRootDisposed;
            _roots.Remove(root);

            if (_roots.Count == 0)
                stopWatcher = true;
        }

        if (stopWatcher)
            StopWatcher();
    }

    private static void OnControlAdded(object sender, ControlEventArgs e)
    {
        AttachRecursive(e.Control);
    }

    private static void AttachRecursive(Control control)
    {
        AttachControl(control);
        foreach (Control child in control.Controls)
            AttachRecursive(child);
    }

    private static void AttachControl(Control control)
    {
        // Bind BackColor / ForeColor for all controls
        if (control.DataBindings.Count == 0)
        {
            control.DataBindings.Add(nameof(Control.BackColor), _theme, nameof(OfficeTheme.BackColor), false, DataSourceUpdateMode.Never);
            control.DataBindings.Add(nameof(Control.ForeColor), _theme, nameof(OfficeTheme.ForeColor), false, DataSourceUpdateMode.Never);
        }

        // Special button styling
        if (control is Button btn)
            AttachButtonTheme(btn);
    }

    private static void AttachButtonTheme(Button btn)
    {
        btn.UseVisualStyleBackColor = false;
        btn.FlatStyle = FlatStyle.Flat;

        void Apply()
        {
            btn.FlatAppearance.BorderSize = 1;
            btn.FlatAppearance.BorderColor = _theme.ButtonBorder;
            btn.FlatAppearance.MouseOverBackColor = _theme.ButtonHover;
            btn.FlatAppearance.MouseDownBackColor = _theme.ButtonPressed;
        }

        Apply();

        PropertyChangedEventHandler handler = (s, e) =>
        {
            if (e.PropertyName == nameof(OfficeTheme.ButtonBorder) ||
                e.PropertyName == nameof(OfficeTheme.ButtonHover) ||
                e.PropertyName == nameof(OfficeTheme.ButtonPressed))
            {
                Apply();
            }
        };

        _theme.PropertyChanged += handler;

        btn.Disposed += (s, e) =>
        {
            _theme.PropertyChanged -= handler;
        };
    }

    /* ================= WATCHER ================= */
    private static void EnsureWatcher()
    {
        if (_watcherRunning)
            return;

        UpdateThemeSafe(ReadCurrentTheme());
        SystemEvents.UserPreferenceChanged -= OnWindowsSettingsChanged;
        SystemEvents.UserPreferenceChanged += OnWindowsSettingsChanged;

        string version = GetOfficeVersionKey();
        if (version == null) return;

        string sid = WindowsIdentity.GetCurrent().User?.Value;
        if (string.IsNullOrEmpty(sid)) return;

        string query =
            "SELECT * FROM RegistryValueChangeEvent " +
            "WHERE Hive='HKEY_USERS' " +
            "AND KeyPath='" + sid + "\\\\Software\\\\Microsoft\\\\Office\\\\" + version + "\\\\Common' " +
            "AND ValueName='UI Theme'";

        var watcher = new ManagementEventWatcher(new WqlEventQuery(query));
        watcher.EventArrived += (s, e) =>
        {
            UpdateThemeSafe(ReadCurrentTheme());
        };
        _watcher = watcher;
        _watcherRunning = true;
        // Starting the WMI subscription takes hundreds of ms: not on Word's thread (it froze Word on pane open).
        _starting = System.Threading.Tasks.Task.Run(() =>
        {
            try { watcher.Start(); }
            catch (Exception ex) { OfficePaneChrome.SidePanes.Log("theme watcher not started: " + ex); }
        });
    }

    // Office on "Use system setting": a Windows light/dark switch changes Office's theme, not its registry value.
    private static void OnWindowsSettingsChanged(object sender, UserPreferenceChangedEventArgs e)
    {
        if (e.Category == UserPreferenceCategory.General && ReadSavedThemeCode() == OfficeThemeCode.System) UpdateThemeSafe(ReadCurrentTheme());
    }

    private static void StopWatcher()
    {
        SystemEvents.UserPreferenceChanged -= OnWindowsSettingsChanged;
        if (!_watcherRunning)
            return;

        var watcher = _watcher;
        var starting = _starting;
        _watcher = null;
        _starting = null;
        _watcherRunning = false;
        if (watcher == null) return;

        // Stop / Dispose only after Start has finished on its thread: a Stop that overtook Start would leave a live
        // WMI subscription nobody owns.
        void StopNow() { try { watcher.Stop(); watcher.Dispose(); } catch { } }
        if (starting == null) StopNow();
        else starting.ContinueWith(_ => StopNow());
    }

    /* ================= THEME UPDATE ================= */
    private static void UpdateThemeSafe(OfficeTheme newTheme)
    {
        foreach (var root in _roots)
        {
            if (root.IsHandleCreated)
            {
                root.BeginInvoke((Action)(() =>
                {
                    UpdateTheme(newTheme);
                }));
                break;
            }
        }
    }

    private static void UpdateTheme(OfficeTheme newTheme)
    {
        _theme.BackColor = newTheme.BackColor;
        _theme.ForeColor = newTheme.ForeColor;
        _theme.ButtonHover = newTheme.ButtonHover;
        _theme.ButtonPressed = newTheme.ButtonPressed;
        _theme.ButtonBorder = newTheme.ButtonBorder;
        Changed?.Invoke();
    }

    /* ================= THEME READ ================= */
    /// <summary>
    /// Word's own menu colours in the current Office theme, read fresh (measured from Word's Share / Paste menus,
    /// one theme at a time). Dark Gray's menus are light; only Black's are dark.
    /// </summary>
    public static OfficePaneChrome.PaneMenu.MenuPalette MenuColors
    {
        get
        {
            switch (ReadThemeCode())
            {
                case OfficeThemeCode.Black: return OfficePaneChrome.PaneMenu.MenuPalette.Dark;
                case OfficeThemeCode.DarkGray: return new OfficePaneChrome.PaneMenu.MenuPalette(0xF0F0F0, 0x262626, 0xD2D2D2, 0x808080, 0xD2D2D2, 0xE0E0E0, 0x606060);
                case OfficeThemeCode.White: return new OfficePaneChrome.PaneMenu.MenuPalette(0xFFFFFF, 0x262626, 0xE3ECFA, 0x949494, 0xE6E6E6, 0xEBEBEB, 0x6A6A6A);
                default: return OfficePaneChrome.PaneMenu.MenuPalette.Light;   // Colorful
            }
        }
    }

    /// <summary>The colours Office painted (a pane title strip's frame); only when none can be read, the table per theme.</summary>
    private static OfficeTheme ReadCurrentTheme()
    {
        var code = ReadThemeCode();
        Color back;
        bool found;
        lock (_painted) found = _painted.TryGetValue(code, out back);
        if (found)
        {
            bool dark = OfficePaneChrome.Fluent.IsDark(back);
            return new OfficeTheme(
                back,
                dark ? Color.FromArgb(240, 240, 240) : Color.FromArgb(38, 38, 38),
                dark ? ControlPaint.Light(back, 0.3f) : ControlPaint.Dark(back, 0.05f),
                dark ? ControlPaint.Light(back, 0.5f) : ControlPaint.Dark(back, 0.1f),
                dark ? ControlPaint.Light(back, 0.8f) : ControlPaint.Dark(back, 0.2f));
        }
        return ReadThemeTable();
    }

    // The title strip's colour as Office painted it (read before our title bar covers it), per Office theme: the
    // registry says which theme is on, this says its real colour.
    private static readonly Dictionary<OfficeThemeCode, Color> _painted = new Dictionary<OfficeThemeCode, Color>();

    /// <summary>True when the colour Office really paints under the theme on now has been read (not just the table).</summary>
    public static bool KnowsPainted
    {
        get { var code = ReadThemeCode(); lock (_painted) return _painted.ContainsKey(code); }
    }

    /// <summary>A strip Office just painted, under the theme on now. True when that colour is new (panes to refresh).</summary>
    public static bool Painted(Color back)
    {
        if (back.IsEmpty) return false;
        // Windows just switched and Office has not repainted yet: the old theme's colour must not be kept as the new one's.
        if (ReadSavedThemeCode() == OfficeThemeCode.System
            && OfficePaneChrome.Fluent.IsDark(back) != KitveiHakodesh.Core.Settings.AppSettingsRegistry.WindowsIsDark()) return false;
        var code = ReadThemeCode();
        lock (_painted)
        {
            if (_painted.TryGetValue(code, out var known) && known.ToArgb() == back.ToArgb()) return false;
            _painted[code] = back;
        }
        return true;
    }

    private static OfficeTheme ReadThemeTable()
    {
        switch (ReadThemeCode())
        {
            case OfficeThemeCode.Black:
                return new OfficeTheme(
                    Color.FromArgb(38, 38, 38),
                    Color.FromArgb(212, 212, 212),
                    Color.FromArgb(70, 70, 70),
                    Color.FromArgb(90, 90, 90),
                    Color.FromArgb(120, 120, 120));

            case OfficeThemeCode.DarkGray:
                return new OfficeTheme(
                    Color.FromArgb(102, 102, 102),
                    Color.White,
                    Color.FromArgb(160, 160, 160),
                    Color.FromArgb(180, 180, 180),
                    Color.FromArgb(200, 200, 200));

            default:
                return new OfficeTheme(
                    Color.White,
                    Color.FromArgb(38, 38, 38),
                    Color.FromArgb(229, 241, 251),
                    Color.FromArgb(204, 228, 247),
                    Color.FromArgb(200, 200, 200));
        }
    }

    /// <summary>The theme Office shows: with "Use system setting", Black on a dark Windows and Colorful on a light one.</summary>
    private static OfficeThemeCode ReadThemeCode()
    {
        var code = ReadSavedThemeCode();
        if (code != OfficeThemeCode.System) return code;
        return KitveiHakodesh.Core.Settings.AppSettingsRegistry.WindowsIsDark() ? OfficeThemeCode.Black : OfficeThemeCode.Colorful;
    }

    // No value in the registry: the user never chose a theme. Word 2024 (build 17932) then shows "Use system setting"; Word
    // 2016 and 2019 (builds up to 10,xxx) have no such choice and show Colorful. The line between is Word 2021's (14,332).
    private static readonly OfficeThemeCode NeverChosen = WordBuild() >= 14000 ? OfficeThemeCode.System : OfficeThemeCode.Colorful;

    private static int WordBuild()
    {
        try { using (var word = System.Diagnostics.Process.GetCurrentProcess()) return word.MainModule.FileVersionInfo.FileBuildPart; }
        catch (Exception) { return 0; }
    }

    private static OfficeThemeCode ReadSavedThemeCode()
    {
        string version = GetOfficeVersionKey();
        if (version == null) return NeverChosen;

        using (var key = Registry.CurrentUser.OpenSubKey(
            @"Software\Microsoft\Office\" + version + @"\Common"))
        {
            object value = key?.GetValue("UI Theme");
            return value is int ? (OfficeThemeCode)value : NeverChosen;
        }
    }

    private static string GetOfficeVersionKey()
    {
        foreach (string v in new[] { "16.0", "15.0", "14.0" })
        {
            using (var key = Registry.CurrentUser.OpenSubKey(
                @"Software\Microsoft\Office\" + v + @"\Common"))
            {
                if (key != null) return v;
            }
        }
        return null;
    }

    /* ================= SUPPORT TYPES ================= */
    private enum OfficeThemeCode { Colorful = 0, DarkGray = 3, Black = 4, White = 5, System = 6 }

    private sealed class OfficeTheme : INotifyPropertyChanged
    {
        public event PropertyChangedEventHandler PropertyChanged;

        private Color _back, _fore, _hover, _pressed, _border;

        public Color BackColor { get => _back; set { _back = value; OnChanged(nameof(BackColor)); } }
        public Color ForeColor { get => _fore; set { _fore = value; OnChanged(nameof(ForeColor)); } }
        public Color ButtonHover { get => _hover; set { _hover = value; OnChanged(nameof(ButtonHover)); } }
        public Color ButtonPressed { get => _pressed; set { _pressed = value; OnChanged(nameof(ButtonPressed)); } }
        public Color ButtonBorder { get => _border; set { _border = value; OnChanged(nameof(ButtonBorder)); } }

        public OfficeTheme() { }

        public OfficeTheme(Color back, Color fore, Color hover, Color pressed, Color border)
        {
            _back = back;
            _fore = fore;
            _hover = hover;
            _pressed = pressed;
            _border = border;
        }

        private void OnChanged(string name) => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
    }
}
