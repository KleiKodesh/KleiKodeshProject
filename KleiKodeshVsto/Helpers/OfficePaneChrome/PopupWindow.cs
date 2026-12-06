using System;
using System.Drawing;
using System.Windows.Forms;

namespace OfficePaneChrome
{
    /// <summary>
    /// A window.open popup of a side pane's page (e.g. Hameshiv): the add-in's own title bar - the window text and
    /// the caption buttons - in the task pane's colours, following the Office theme as the pane does. It needs no
    /// dark-mode library: the title bar is drawn here, and the frame follows <see cref="ChromeWindow.TitleBack"/>.
    /// The page's view goes in <see cref="ChromeWindow.Content"/>.
    /// </summary>
    public sealed class PopupWindow : ChromeWindow
    {
        public PopupWindow()
        {
            Text = "";
            ShowInTaskbar = false;                       // owned by Word's window, as the pop-out
            TitleRightToLeft = SidePanes.OfficeRightToLeft();
            if (SidePanes.PopOutIcon != null) { Icon = SidePanes.PopOutIcon; ShowIcon = true; }
            ApplyTheme();
            OfficeThemeWatcher.Changed += ApplyTheme;
            Disposed += (s, e) => OfficeThemeWatcher.Changed -= ApplyTheme;
        }

        void ApplyTheme()
        {
            if (IsDisposed || OfficeThemeWatcher.BackColor.IsEmpty) return;
            SetTitleColors(OfficeThemeWatcher.BackColor, OfficeThemeWatcher.ForeColor);
        }

        /// <summary>The page's title changes the window text: the title bar shows it.</summary>
        protected override void OnTextChanged(EventArgs e) { base.OnTextChanged(e); InvalidateTitle(); }
    }
}
