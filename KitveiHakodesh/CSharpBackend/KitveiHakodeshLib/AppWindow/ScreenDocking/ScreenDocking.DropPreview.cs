using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace KitveiHakodeshLib.AppWindow
{
    public static partial class ScreenDocking
    {
        // ── The preview ───────────────────────────────────────────────────────────

        private static void ShowDropPreview(Rectangle bounds)
        {
            if (_dropPreview == null || _dropPreview.IsDisposed) _dropPreview = new DropZonePreview();
            Color sheet = DropZonePreview.SheetColor;
            if (_dropPreview.BackColor != sheet) _dropPreview.BackColor = sheet;
            if (_dropPreview.Bounds != bounds) _dropPreview.Bounds = bounds;
            if (!_dropPreview.Visible) _dropPreview.Show();
            RaiseDockGuide();
        }

        private static void HideDropPreview()
        {
            if (_dropPreview != null && !_dropPreview.IsDisposed && _dropPreview.Visible) _dropPreview.Hide();
        }

        /// <summary>
        /// The see-through sheet that marks where a dropped window will land, as Windows 11 Snap draws
        /// it: neutral gray, rounded corners (users, 2026-12-21). Never takes focus or clicks.
        /// </summary>
        private sealed class DropZonePreview : Form
        {
            public DropZonePreview()
            {
                FormBorderStyle = FormBorderStyle.None;
                ShowInTaskbar = false;
                StartPosition = FormStartPosition.Manual;
                BackColor = SheetColor;
                Opacity = 0.5;
            }

            public static Color SheetColor => DarkMode ? Color.FromArgb(60, 60, 60) : Color.FromArgb(200, 200, 200);

            protected override void OnHandleCreated(EventArgs e)
            {
                base.OnHandleCreated(e);
                int round = DWMWCP_ROUND;
                DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref round, sizeof(int));
            }

            protected override bool ShowWithoutActivation => true;

            protected override CreateParams CreateParams
            {
                get
                {
                    CreateParams cp = base.CreateParams;
                    cp.ExStyle |= WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST;
                    return cp;
                }
            }
        }
    }
}
