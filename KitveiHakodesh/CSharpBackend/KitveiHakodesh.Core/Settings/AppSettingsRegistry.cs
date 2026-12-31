using System;
using System.Globalization;
using Microsoft.Win32;

namespace KitveiHakodesh.Core.Settings
{
    /// <summary>
    /// The app's own preferences, in the Windows registry.
    ///
    /// Layout is fixed by history: the net4.8 code wrote these through VB's
    /// <c>Interaction.GetSetting/SaveSetting</c>, which store under
    /// <c>HKCU\Software\VB and VBA Program Settings\{app}\{section}</c> with the key as the
    /// value name. This mirrors that byte for byte, so the hosted app, the add-in, the demo
    /// app and the service all read one source of truth. Raw <see cref="Registry"/> rather
    /// than VB Interaction, which is net48-only and would not compile on the modern leg.
    ///
    /// Do NOT change an (app, section, key) tuple: an old install keeps writing the old
    /// location and the setting silently forks.
    ///
    /// NOT here: the seforim database path — that belongs to SeforimDbPathResolver, which
    /// has to verify the file exists and fall back to probing, neither of which is a plain
    /// get/set. It uses Get/Set below for the storage half.
    /// </summary>
    public static class AppSettingsRegistry
    {
        private const string AppKitveiHakodesh = "KitveiHakodesh";

        /// <summary>
        /// The automatic-update toggle is shared with the KleiKodesh Word add-in, whose
        /// SettingsManager writes it under app name "KleiKodesh" — NOT "KitveiHakodesh".
        /// One toggle governs both, so this deliberate mismatch must stay.
        /// </summary>
        private const string AppKleiKodesh = "KleiKodesh";

        private static string SubKey(string app, string section) =>
            $@"Software\VB and VBA Program Settings\{app}\{section}";

        // ── Primitives ────────────────────────────────────────────────────────────────

        /// <summary>Reads a value, returning <paramref name="fallback"/> when the key is
        /// missing or unreadable. Never throws — a settings read must not take the app down.</summary>
        public static string Get(string app, string section, string key, string fallback)
        {
            // No registry off Windows (portable build): every setting reads as its fallback.
#if NET
            if (!OperatingSystem.IsWindows()) return fallback;
#endif
            try
            {
                using var registryKey = UserProfile.Hive.OpenSubKey(SubKey(app, section));
                return registryKey?.GetValue(key) as string ?? fallback;
            }
            catch
            {
                return fallback;
            }
        }

        /// <summary>Writes a value, creating the key path if needed.</summary>
        public static void Set(string app, string section, string key, string value)
        {
#if NET
            if (!OperatingSystem.IsWindows()) return; // no registry off Windows: not persisted
#endif
            using var registryKey = UserProfile.Hive.CreateSubKey(SubKey(app, section));
            registryKey?.SetValue(key, value ?? "");
        }

        // ── HebrewBooks ───────────────────────────────────────────────────────────────

        public static string GetHebrewBooksLocalFolder() =>
            Get(AppKitveiHakodesh, "HebrewBooks", "LocalFolder", "");

        public static void SetHebrewBooksLocalFolder(string path) =>
            Set(AppKitveiHakodesh, "HebrewBooks", "LocalFolder", path);

        // ── Automatic update check (shared with the Word add-in) ──────────────────────

        /// <summary>True when the user has turned the automatic update check OFF.</summary>
        public static bool GetTurnOffUpdates() => string.Equals(
            Get(AppKleiKodesh, "UpdateChecker", "TurnOffUpdates", "False"),
            "True",
            StringComparison.OrdinalIgnoreCase);

        /// <summary>
        /// Stores the exact "True"/"False" text bool.ToString() produces, because the add-in
        /// reads it back with bool.TryParse. Any other casing or wording breaks that.
        /// </summary>
        public static void SetTurnOffUpdates(bool turnedOff) =>
            Set(AppKleiKodesh, "UpdateChecker", "TurnOffUpdates", turnedOff ? "True" : "False");

        // ── Automatic update of the library this app downloaded ───────────────────────

        /// <summary>True when the user has turned OFF automatic updates of the downloaded library.</summary>
        public static bool GetTurnOffLibraryUpdates() => string.Equals(
            Get(AppKitveiHakodesh, "Database", "TurnOffLibraryUpdates", "False"),
            "True",
            StringComparison.OrdinalIgnoreCase);

        public static void SetTurnOffLibraryUpdates(bool turnedOff) =>
            Set(AppKitveiHakodesh, "Database", "TurnOffLibraryUpdates", turnedOff ? "True" : "False");

        // ── Window state ──────────────────────────────────────────────────────────────

        public static bool GetMainWindowMaximized() =>
            Get(AppKitveiHakodesh, "MainWindow", "Maximized", "0") == "1";

        public static void SetMainWindowMaximized(bool maximized) =>
            Set(AppKitveiHakodesh, "MainWindow", "Maximized", maximized ? "1" : "0");

        // ── Desktop app windows ───────────────────────────────────────────────────────
        // The desktop app can show several windows; each has an id ("" = the first window,
        // which keeps the single-window keys above). The list is the windows that were open
        // when the app last quit, so the next start brings all of them back.

        /// <summary>Ids of the windows to open at startup, in order. Never empty: a missing
        /// value is the single first window.</summary>
        public static string[] GetOpenWindowIds()
        {
            string stored = Get(AppKitveiHakodesh, "MainWindow", "OpenWindows", "");
            if (stored.Length == 0) return new[] { "" };
            // Each id is stored with a leading "w" so the first window's "" survives the join.
            string[] ids = stored.Split('|');
            for (int i = 0; i < ids.Length; i++) ids[i] = ids[i].Length > 0 ? ids[i].Substring(1) : "";
            return ids;
        }

        public static void SetOpenWindowIds(System.Collections.Generic.IEnumerable<string> ids) =>
            Set(AppKitveiHakodesh, "MainWindow", "OpenWindows", string.Join("|", System.Linq.Enumerable.Select(ids, id => "w" + id)));

        /// <summary>
        /// The windows a page host had on screen when the app last quit ("name@x,y,w,h,state" joined
        /// by '|'; state 1 maximized, 2 snapped, with the snapped place after it: ",x,y,w,h"): shown at once
        /// with the startup picture on the next start, until the page opens them.
        /// </summary>
        public static string GetStartupWindows(string windowId) =>
            Get(AppKitveiHakodesh, "MainWindow", "StartupWindows-w" + (windowId ?? ""), "");

        public static void SetStartupWindows(string windowId, string windows) =>
            Set(AppKitveiHakodesh, "MainWindow", "StartupWindows-w" + (windowId ?? ""), windows ?? "");

        public static bool GetWindowMaximized(string windowId) =>
            string.IsNullOrEmpty(windowId)
                ? GetMainWindowMaximized()
                : Get(AppKitveiHakodesh, "MainWindow", "Maximized-" + windowId, "0") == "1";

        public static void SetWindowMaximized(string windowId, bool maximized)
        {
            if (string.IsNullOrEmpty(windowId)) SetMainWindowMaximized(maximized);
            else Set(AppKitveiHakodesh, "MainWindow", "Maximized-" + windowId, maximized ? "1" : "0");
        }


        /// <summary>
        /// Last bounds of a window.open popup, keyed by its window name (e.g. "hameshiv").
        /// The size falls back to what the page requested; X/Y -1 means "not positioned
        /// yet" (the host centres it).
        /// </summary>
        public static (int X, int Y, int Width, int Height) GetPopupBounds(string name, int width, int height) => (
            ReadInt("Popup_" + name, "X", -1),
            ReadInt("Popup_" + name, "Y", -1),
            ReadInt("Popup_" + name, "W", width),
            ReadInt("Popup_" + name, "H", height));

        public static void SetPopupBounds(string name, int x, int y, int width, int height)
        {
            WriteInt("Popup_" + name, "X", x);
            WriteInt("Popup_" + name, "Y", y);
            WriteInt("Popup_" + name, "W", width);
            WriteInt("Popup_" + name, "H", height);
        }

        /// <summary>A popup left snapped: its free place and its snapped one ("x,y,w,h,x,y,w,h"), else empty.</summary>
        public static string GetPopupSnap(string name) => Get(AppKitveiHakodesh, "Popup_" + name, "Snap", "");

        public static void SetPopupSnap(string name, string snap) => Set(AppKitveiHakodesh, "Popup_" + name, "Snap", snap ?? "");

        // ── Appearance ────────────────────────────────────────────────────────────────
        //
        // These mirror the Vue theme so the NATIVE chrome (title bar, tab strip) can be
        // painted correctly at startup, before the frontend has loaded and sent its first
        // setTheme message. Core only stores and returns them; it never interprets a colour.

        /// <summary>Dark or light now: the host's own theme when the user chose to follow it, else the user's choice.</summary>
        public static bool GetDarkMode() => GetFollowHostTheme() ? HostIsDark() : SavedDarkMode();

        /// <summary>What the page last showed; the colours below were saved under it.</summary>
        private static bool SavedDarkMode() =>
            Get(AppKitveiHakodesh, "Appearance", "DarkMode", "0") == "1";

        /// <summary>The user chose to match the host's theme: Windows' in the desktop app, Word's in its side pane.</summary>
        public static bool GetFollowHostTheme() => Get(AppKitveiHakodesh, "Appearance", "FollowHostTheme", "0") == "1";
        public static void SetFollowHostTheme(bool follow) => Set(AppKitveiHakodesh, "Appearance", "FollowHostTheme", follow ? "1" : "0");

        /// <summary>Whether this process's host is dark now. Windows' app theme, unless the Word add-in sets its own.</summary>
        public static Func<bool> HostIsDark { get; set; } = WindowsIsDark;

        /// <summary>Windows' "app mode" is dark (Settings, Personalization, Colors).</summary>
        public static bool WindowsIsDark()
        {
#if NET
            if (!OperatingSystem.IsWindows()) return false;
#endif
            try
            {
                using var key = UserProfile.Hive.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
                return key?.GetValue("AppsUseLightTheme") is int light && light == 0;
            }
            catch (Exception) { return false; }   // no such value or no access: Windows' own default, light
        }

        /// <summary>
        /// A saved colour, or "" when it was saved under the other mode (the host's theme changed while the app was closed,
        /// or Word and Windows differ): the callers then use their plain light or dark colour until the page sends its own.
        /// </summary>
        private static string ColorOfThisMode(string key) =>
            SavedDarkMode() == GetDarkMode() ? Get(AppKitveiHakodesh, "Appearance", key, "") : "";

        public static void SetDarkMode(bool isDark) =>
            Set(AppKitveiHakodesh, "Appearance", "DarkMode", isDark ? "1" : "0");

        public static string GetChromeColor() => ColorOfThisMode("ChromeColor");
        public static void SetChromeColor(string hex) => Set(AppKitveiHakodesh, "Appearance", "ChromeColor", hex);

        public static string GetAccentColor() => Get(AppKitveiHakodesh, "Appearance", "AccentColor", "");
        public static void SetAccentColor(string hex) => Set(AppKitveiHakodesh, "Appearance", "AccentColor", hex);

        public static string GetBorderColor() => ColorOfThisMode("BorderColor");
        public static void SetBorderColor(string hex) => Set(AppKitveiHakodesh, "Appearance", "BorderColor", hex);

        // The page's own background (hex): the loading overlay paints it before the page is up.
        public static string GetBackgroundColor() => ColorOfThisMode("BackgroundColor");
        public static void SetBackgroundColor(string hex) => Set(AppKitveiHakodesh, "Appearance", "BackgroundColor", hex);

        // Vue's UI language ("he" | "en"), so the native chrome starts in the right direction/texts.
        public static string GetUiLanguage() => Get(AppKitveiHakodesh, "Appearance", "UiLanguage", "he");
        public static void SetUiLanguage(string lang) => Set(AppKitveiHakodesh, "Appearance", "UiLanguage", lang);

        // ── App reset ─────────────────────────────────────────────────────────────────

        /// <summary>
        /// The app reset: deletes every KitveiHakodesh settings section EXCEPT those that say
        /// where data on disk is, which a reset must not forget:
        /// "FtsIndex" - the chosen full-text index folder (and its pending move). Forgetting it
        ///   left the index orphaned in the chosen folder, out of the uninstaller's reach.
        /// "Library" - the added libraries and their slot counter. Slots are never reused
        ///   (ids built from them live in the user's notes and bookmarks), so the counter must
        ///   survive, and the service still has the listed libraries attached.
        /// "UserSpaceIndex", "HebrewBooksIndex" - the chosen folders of the folder indexes, as "FtsIndex".
        /// </summary>
        public static void ResetAllExceptDataLocations()
        {
#if NET
            if (!OperatingSystem.IsWindows()) return;
#endif
            string appKey = $@"Software\VB and VBA Program Settings\{AppKitveiHakodesh}";
            using var app = UserProfile.Hive.OpenSubKey(appKey, writable: true);
            if (app == null) return;
            foreach (string section in app.GetSubKeyNames())
            {
                if (section.Equals("FtsIndex", StringComparison.OrdinalIgnoreCase)) continue;
                if (section.Equals("Library", StringComparison.OrdinalIgnoreCase)) continue;
                // where the folder indexes are kept (UserSpaceFolderIndexLocations): without it a kept index is never found again
                if (section.Equals("UserSpaceIndex", StringComparison.OrdinalIgnoreCase)) continue;
                if (section.Equals("HebrewBooksIndex", StringComparison.OrdinalIgnoreCase)) continue;
                app.DeleteSubKeyTree(section, throwOnMissingSubKey: false);
            }
        }

        // ── Helpers ───────────────────────────────────────────────────────────────────

        private static int ReadInt(string section, string key, int fallback) =>
            int.TryParse(Get(AppKitveiHakodesh, section, key, ""),
                         NumberStyles.Integer, CultureInfo.InvariantCulture, out int parsed)
                ? parsed
                : fallback;

        private static void WriteInt(string section, string key, int value) =>
            Set(AppKitveiHakodesh, section, key, value.ToString(CultureInfo.InvariantCulture));
    }
}
