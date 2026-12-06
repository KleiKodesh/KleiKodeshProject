using System;
using System.Drawing;
using System.Windows.Forms;
using OfficePaneChrome;

namespace KitveiHakodeshLib.TitleBar
{
    /// <summary>
    /// A window.open popup of the desktop app (e.g. Hameshiv): its own title bar - the window text and the caption
    /// buttons - in the app's chrome colour (the tab strip's), so it matches the Kitvei Hakodesh theme. The frame
    /// follows dark / light from that colour (DWM), no dark-mode library. The page's view goes in
    /// <see cref="ChromeWindow.Content"/>.
    /// </summary>
    public sealed class ThemedPopupWindow : ChromeWindow
    {
        public ThemedPopupWindow(bool rightToLeft)
        {
            Text = "";
            TitleRightToLeft = rightToLeft;
        }

        /// <summary>The app's theme now: <paramref name="chromeColor"/> is the strip colour ("#rrggbb"), null = a default.</summary>
        public void ApplyTheme(bool isDark, string chromeColor)
        {
            Color back = isDark ? Color.FromArgb(32, 32, 32) : Color.FromArgb(243, 243, 243);
            if (!string.IsNullOrEmpty(chromeColor))
            {
                try { back = ColorTranslator.FromHtml(chromeColor); }
                catch (Exception) { /* not a colour: keep the default */ }
            }
            Color ink = Fluent.IsDark(back) ? Color.FromArgb(0xF0, 0xF0, 0xF0) : Color.FromArgb(0x20, 0x20, 0x20);
            SetTitleColors(back, ink);
        }

        /// <summary>The page's title changes the window text: the title bar shows it.</summary>
        protected override void OnTextChanged(EventArgs e) { base.OnTextChanged(e); InvalidateTitle(); }
    }
}
