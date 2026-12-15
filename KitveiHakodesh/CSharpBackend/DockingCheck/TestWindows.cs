using System;
using System.Drawing;
using System.Threading.Tasks;
using System.Windows.Forms;
using KitveiHakodeshLib.AppWindow;

namespace DockingCheck
{
    /// <summary>
    /// The app's window with a stand-in for its page: the page's strip is the title bar's right part
    /// (two tabs, 110 px each); the rest of the title bar moves the window, as the page's drag region
    /// does. A tab pressed and dragged off the strip is reported step by step, as the page reports it.
    /// </summary>
    internal sealed class TabWindow : FluentChromeTabsForm
    {
        private const int TabWidth = 110;

        private FluentTab _pressed;
        private bool _outside;

        public TabWindow()
        {
            RightToLeftLayout = true;
            RightToLeft = RightToLeft.Yes;
            StartPosition = FormStartPosition.Manual;
            KeyPreview = true;
        }

        // Screen coordinates, so a mirrored window needs no thought.
        private Rectangle StripOnScreen
        {
            get
            {
                Rectangle frame = ScreenDocking.VisibleBoundsOf(this);
                return new Rectangle(frame.Left, frame.Top, frame.Width, PageStripHeightPx);
            }
        }

        public Rectangle TabOnScreen(int index)
        {
            Rectangle strip = StripOnScreen;
            return new Rectangle(strip.Right - 8 - (index + 1) * TabWidth, strip.Top + 6, TabWidth, strip.Height - 8);
        }

        private int TabAt(Point screen)
        {
            for (int i = 0; i < Tabs.Count; i++) if (TabOnScreen(i).Contains(screen)) return i;
            return -1;
        }

        protected override void WndProc(ref Message m)
        {
            base.WndProc(ref m);
            if (m.Msg != 0x84 || (int)m.Result != Win.HTCLIENT) return;
            int l = unchecked((int)(long)m.LParam);
            var p = new Point((short)(l & 0xFFFF), (short)(l >> 16));
            if (StripOnScreen.Contains(p) && TabAt(p) < 0) m.Result = (IntPtr)Win.HTCAPTION;
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            int index = e.Button == MouseButtons.Left ? TabAt(Cursor.Position) : -1;
            if (index < 0) return;
            _pressed = Tabs[index];
            _outside = false;
            Capture = true;
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            if (_pressed == null) return;
            bool onStrip = StripOnScreen.Contains(Cursor.Position);
            if (!_outside && onStrip) return;
            FluentTabDragPhase phase = onStrip ? FluentTabDragPhase.Returned : _outside ? FluentTabDragPhase.Moved : FluentTabDragPhase.Started;
            _outside = !onStrip;
            RaisePageTabDrag(_pressed, phase);
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            EndDrag(FluentTabDragPhase.Dropped);
        }

        protected override void OnMouseCaptureChanged(EventArgs e)
        {
            base.OnMouseCaptureChanged(e);
            if (_pressed != null && !Capture && (MouseButtons & MouseButtons.Left) != 0) EndDrag(FluentTabDragPhase.Cancelled);
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            base.OnKeyDown(e);
            if (e.KeyCode == Keys.Escape) EndDrag(FluentTabDragPhase.Cancelled);
        }

        private void EndDrag(FluentTabDragPhase phase)
        {
            FluentTab tab = _pressed;
            bool outside = _outside;
            _pressed = null;
            _outside = false;
            if (tab != null && outside) RaisePageTabDrag(tab, phase);
        }
    }

    /// <summary>
    /// The comparison: what Windows does with a window nobody interferes with. WinForms would place it
    /// again after a restore, which takes it out of its snap.
    /// </summary>
    internal sealed class PlainWindow : Form
    {
        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x47) DefWndProc(ref m); // WM_WINDOWPOSCHANGED
            else base.WndProc(ref m);
        }
    }

    /// <summary>The least a host does: moves tabs, opens a window for one.</summary>
    internal sealed class Host : IScreenDockingHost
    {
        public TabWindow Open(Rectangle bounds, params string[] tabs)
        {
            var window = new TabWindow { Text = "docking " + (tabs.Length > 0 ? tabs[0] : "tab") };
            foreach (string title in tabs) window.AddTab(title);
            window.Bounds = bounds;
            ScreenDocking.Attach(window, this);
            window.Show();
            // As WinForms leaves them: the client size of the new frame, not the bounds asked for.
            window.Bounds = bounds;
            return window;
        }

        public Task<bool> MoveTabAsync(FluentChromeTabsForm source, FluentTab tab, FluentChromeTabsForm target, int position)
        {
            if (source.IsDisposed || target.IsDisposed || tab.Owner != source) return Task.FromResult(false);
            source.CloseTab(tab); // the last one closes the window
            target.InsertTab(position < 0 ? target.Tabs.Count : position, tab);
            return Task.FromResult(true);
        }

        public void OpenWindowForTab(FluentChromeTabsForm source, FluentTab tab, Action<Form> place)
        {
            TabWindow window = Open(source.WindowState == FormWindowState.Normal ? source.Bounds : source.RestoreBounds);
            source.CloseTab(tab);
            window.InsertTab(0, tab);
            window.BeginInvoke(new Action(() => { if (!window.IsDisposed) place(window); }));
        }

        public bool AcceptsDrops(Form window) => !window.IsDisposed;
        public void MergeIntoTabs(Form window, FluentChromeTabsForm target) => throw new NotSupportedException("no tool windows here");
        public int TabCount(FluentChromeTabsForm window) => window.Tabs.Count;
        public Task<Image> CaptureTabPicture(FluentChromeTabsForm window) => Task.FromResult<Image>(null);
    }
}
