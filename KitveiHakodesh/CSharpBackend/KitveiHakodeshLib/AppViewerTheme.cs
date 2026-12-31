using KitveiHakodesh.Core.Settings;
using Microsoft.Web.WebView2.Core;
using System;
using System.Windows.Forms;
using KitveiHakodeshLib.Bridge;

namespace KitveiHakodeshLib
{
    /// <summary>
    /// Theme details sent by Vue via the 'setTheme' bridge action.
    /// ChromeColor is the Vue theme's title-bar background (hex), used to derive
    /// the native chrome-tab-strip palette; null when Vue sent no color.
    /// </summary>
    public class ChromeThemeChangedEventArgs : EventArgs
    {
        public ChromeThemeChangedEventArgs(bool isDark, string chromeColor, string uiLanguage = null)
        {
            UiLanguage = uiLanguage;
            IsDark = isDark;
            ChromeColor = chromeColor;
        }

        public bool IsDark { get; }
        public string ChromeColor { get; }

        /// <summary>Vue's UI language ("he" | "en") for the native chrome's direction and texts; null when not sent.</summary>
        public string UiLanguage { get; }
    }

    // Title-bar theme wiring for AppViewer.
    // Owns: OnParentChanged, OnHostFormHandleCreated, ApplyTitleBarTheme,
    //       HandleSetTheme, NotifyHostThemeChanged.
    public partial class AppViewer
    {
        /// <summary>Raised when Vue reports a theme change, carrying the chrome-strip color.</summary>
        public event EventHandler<ChromeThemeChangedEventArgs> ChromeThemeChanged;

        /// <summary>
        /// Windows' theme (or Word's, told by the add-in) may have changed: the page hears what it is now. When the user
        /// chose to match it, the page repaints and answers with 'setTheme', which paints the window.
        /// </summary>
        public void NotifyHostThemeChanged() =>
            _bridge?.PushEvent(new { @event = "hostTheme", isDark = AppSettingsRegistry.HostIsDark() });

        // Windows announces a light/dark switch as a general settings change.
        private void OnWindowsSettingsChanged(object sender, Microsoft.Win32.UserPreferenceChangedEventArgs e)
        {
            if (e.Category == Microsoft.Win32.UserPreferenceCategory.General) NotifyHostThemeChanged();
        }

        private void OnParentChanged(object sender, EventArgs e)
        {
            Form hostForm = FindForm();
            if (hostForm == null) return;
            bool isDark = AppSettingsRegistry.GetDarkMode();
            ApplySplashTheme(isDark);
            // In Word the window (the side pane's pop-out) follows the Office theme and is themed by its
            // owner, not by this app's dark-mode setting.
            if (!IsVstoHost)
            {
                // Subscribe to the host Form's HandleCreated to apply the per-window theme
                // before the form is shown — the required moment for SetWindowThemeForms.
                // OnHandleCreated on the UserControl fires too late (form already visible).
                hostForm.HandleCreated -= OnHostFormHandleCreated;
                hostForm.HandleCreated += OnHostFormHandleCreated;
                // If the form already has a handle (re-parenting into an already-shown window),
                // HandleCreated won't fire again — apply directly.
                if (hostForm.IsHandleCreated)
                    OnHostFormHandleCreated(hostForm, EventArgs.Empty);
            }

            // When the window gains activation (launch, alt-tab back), put OS focus on the
            // web content rather than the native tab strip so wheel/keyboard gestures work
            // immediately without a click. See AppViewerFocus.
            hostForm.Activated -= OnHostFormActivated;
            hostForm.Activated += OnHostFormActivated;
        }

        private void OnHostFormHandleCreated(object sender, EventArgs e)
        {
            var hostForm = (Form)sender;
            hostForm.HandleCreated -= OnHostFormHandleCreated;
            bool isDark = AppSettingsRegistry.GetDarkMode();
            try
            {
                // Form has an HWND but WS_VISIBLE is not yet set — the correct moment
                // for the frame's first theme.
                SetFrameDarkMode(hostForm, isDark);
            }
            catch { /* best-effort — VSTO or other hosts may not support this */ }
        }

        /// <summary>
        /// Points the browser-drawn UI (context menus, permission dialogs, and the
        /// autofill/datalist popups) at the app theme. Those surfaces follow the
        /// WebView2 PROFILE color scheme, never the page's CSS color-scheme, and the
        /// profile default is the Windows app-mode setting — so without this a light
        /// app on a dark Windows shows dark datalist popups. Must run on the UI
        /// thread (CoreWebView2 objects are thread-affine).
        /// </summary>
        private void ApplyBrowserUiColorScheme(bool isDark)
        {
            try
            {
                if (_webView?.CoreWebView2 == null) return;
                _webView.CoreWebView2.Profile.PreferredColorScheme =
                    isDark ? CoreWebView2PreferredColorScheme.Dark : CoreWebView2PreferredColorScheme.Light;
            }
            catch { /* best-effort — older runtimes may lack the profile API */ }
        }

        private void ApplyTitleBarTheme(bool isDark)
        {
            try
            {
                Form hostForm = FindForm();
                if (hostForm == null || IsVstoHost) return;   // in Word the window follows the Office theme
                // SetWindowThemeForms is safe to call multiple times after the window
                // is shown — a live toggle.
                SetFrameDarkMode(hostForm, isDark);
            }
            catch { /* best-effort — no-op if the frame can't take the theme */ }
        }

        /// <summary>The window frame dark or light (Windows' own attribute; no dark-mode library).</summary>
        internal static void SetFrameDarkMode(Form form, bool isDark)
        {
            int dark = isDark ? 1 : 0;
            if (OfficePaneChrome.Native.DwmSetWindowAttribute(form.Handle, 20 /*DWMWA_USE_IMMERSIVE_DARK_MODE*/, ref dark, 4) != 0)
                OfficePaneChrome.Native.DwmSetWindowAttribute(form.Handle, 19 /*pre-20H1 Windows 10*/, ref dark, 4);
        }

        /// <summary>
        /// Handles the "setTheme" bridge action sent by Vue whenever the user toggles
        /// dark/light mode. Persists the preference and updates the host Form's title bar.
        /// </summary>
        private void HandleSetTheme(System.Text.Json.JsonElement root, string id)
        {
            _bridge.Reply(id, new { });

            bool isDark = root.TryGetProperty("isDark", out var v) && v.GetBoolean();
            string chromeColor = root.TryGetProperty("chromeColor", out var c) &&
                                 c.ValueKind == System.Text.Json.JsonValueKind.String
                ? c.GetString()
                : null;
            string accentColor = root.TryGetProperty("accentColor", out var ac) &&
                                 ac.ValueKind == System.Text.Json.JsonValueKind.String
                ? ac.GetString()
                : null;
            string borderColor = root.TryGetProperty("borderColor", out var bc) &&
                                 bc.ValueKind == System.Text.Json.JsonValueKind.String
                ? bc.GetString()
                : null;
            string uiLanguage = root.TryGetProperty("uiLanguage", out var ul) &&
                                ul.ValueKind == System.Text.Json.JsonValueKind.String
                ? ul.GetString()
                : null;

            string backgroundColor = root.TryGetProperty("backgroundColor", out var bgc) &&
                                     bgc.ValueKind == System.Text.Json.JsonValueKind.String
                ? bgc.GetString()
                : null;

            AppSettingsRegistry.SetDarkMode(isDark);
            AppSettingsRegistry.SetFollowHostTheme(root.TryGetProperty("followHost", out var fh) && fh.GetBoolean());
            // A reloaded page starts from the fact injected when the window opened (HostFactsScript): tell it the theme of now.
            NotifyHostThemeChanged();
            if (backgroundColor != null) AppSettingsRegistry.SetBackgroundColor(backgroundColor);
            if (chromeColor != null) AppSettingsRegistry.SetChromeColor(chromeColor);
            if (accentColor != null) AppSettingsRegistry.SetAccentColor(accentColor);
            if (borderColor != null) AppSettingsRegistry.SetBorderColor(borderColor);
            if (uiLanguage != null) AppSettingsRegistry.SetUiLanguage(uiLanguage);

            // The chrome tab strip first: it is the most visible surface, so it must not wait for
            // the title bar, popups, splash or Kiwix work below.
            ChromeThemeChanged?.Invoke(this, new ChromeThemeChangedEventArgs(isDark, chromeColor, uiLanguage));

            _ = RegisterKiwixFactsAsync();

            if (InvokeRequired)
                Invoke(new Action(() =>
                {
                    ApplyTitleBarTheme(isDark);
                    ApplyBrowserUiColorScheme(isDark);
                }));
            else
            {
                ApplyTitleBarTheme(isDark);
                ApplyBrowserUiColorScheme(isDark);
            }

            ApplyThemeToPopups(isDark, chromeColor ?? AppSettingsRegistry.GetChromeColor());
            ApplySplashTheme(isDark);
        }
    }
}
