using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace KitveiHakodeshLib
{
    /// <summary>
    /// The splash's animated stage: a child window of the splash, created and pumped on its own
    /// STA thread. Windows delivers a window's paint and timer messages to the thread that created
    /// it, so the animation keeps running while the UI thread is busy starting the page.
    /// The parent (UI) thread only moves it with asynchronous SetWindowPos and posts SetBackColor / Close
    /// to it, so neither thread waits on the other. Everything that draws (the inner overlay, its fonts,
    /// timer and book) is built, run and disposed on the stage thread.
    /// </summary>
    internal sealed class SplashStageWindow : Control
    {
        [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hWnd);
        [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
        private const uint SWP_NOZORDER = 0x0004, SWP_NOACTIVATE = 0x0010, SWP_ASYNCWINDOWPOS = 0x4000;
        private const int WS_CHILD = 0x40000000, WS_VISIBLE = 0x10000000, WS_CLIPSIBLINGS = 0x04000000, WS_EX_NOPARENTNOTIFY = 0x4;

        private readonly IntPtr _parent;
        private SplashOverlay _overlay;   // built on the stage thread
        private readonly string _versionText;
        private Color _latestBack;           // the newest back colour, even if set before the window exists
        private volatile bool _closing;      // Close() came (maybe before the window existed)
        // The window is gone. Set on the stage thread: its window is destroyed only while that thread
        // handles messages (inside CreateControl or Application.Run), so checking it right before Run is safe.
        private volatile bool _ended;
        private volatile IntPtr _hwnd;

        private SplashStageWindow(IntPtr parent, Rectangle bounds, Color back, string versionText)
        {
            _parent = parent;
            // A plain Control, not a Form: a Form without a taskbar button is re-created under
            // WinForms' hidden owner window when shown, which drops the parent given here.
            Bounds = bounds;
            _latestBounds = bounds;
            _latestBack = back;
            _versionText = versionText;
        }

        /// <summary>On the stage thread, before the window is created: the inner overlay that draws.</summary>
        private void BuildOverlay()
        {
            lock (_boundsLock) BackColor = _latestBack;
            _overlay = SplashOverlay.CreateStage(_versionText);
            _overlay.BackColor = BackColor;
            _overlay.Dock = DockStyle.Fill;
            lock (_boundsLock) { _overlay.SetBackdrop(_latestBackdrop); _backdropDelivered = true; }
            Controls.Add(_overlay);
        }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.Style = WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS;
                cp.ExStyle = WS_EX_NOPARENTNOTIFY; // no synchronous WM_PARENTNOTIFY to the busy UI thread
                cp.Parent = _parent;
                return cp;
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            _hwnd = Handle;
            Rectangle r;
            Color back;
            lock (_boundsLock) { r = _latestBounds; back = _latestBack; }
            if (r != Bounds) Bounds = r;
            if (back != BackColor) { BackColor = back; if (_overlay != null) _overlay.BackColor = back; }
            DeliverBackdrop();   // one set before the window existed
        }

        private readonly object _boundsLock = new object();
        private Rectangle _latestBounds;

        // The parent's window can go first (it destroys this child too): end the stage thread then.
        protected override void OnHandleDestroyed(EventArgs e)
        {
            _hwnd = IntPtr.Zero;
            _ended = true;
            base.OnHandleDestroyed(e);
            if (!RecreatingHandle) Application.ExitThread();
        }

        /// <summary>
        /// Called on the UI thread. Makes only the bare stage object there; its drawing parts and its window
        /// are built on the stage thread without waiting for it: the window's creation talks to the parent's
        /// (UI) thread, so waiting here could stall the splash. A failure is logged, never shown.
        /// </summary>
        public static SplashStageWindow Start(IntPtr parent, Rectangle bounds, Color back, string versionText)
        {
            var win = new SplashStageWindow(parent, bounds, back, versionText);
            var t = new Thread(() =>
            {
                // an exception leaves Application.Run (caught below) instead of showing WinForms' error dialog
                Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException, true);
                try
                {
                    if (!win._closing)
                    {
                        win.BuildOverlay();
                        win.CreateControl();
                        // ends with ExitThread when the window goes (OnHandleDestroyed, which runs inside Run)
                        if (!win._closing && !win._ended && win.IsHandleCreated) Application.Run();
                    }
                }
                catch (Exception ex)
                {
                    // The splash closing fast (its window gone while ours was being made) is a normal end.
                    if (!win._closing && IsWindow(win._parent))
                        Bridge.HostErrorLog.Report("SplashStageWindow (stage thread)", ex);
                }
                finally
                {
                    // The stage, the overlay, its timer (and timer period) and the book go on the thread that
                    // made them - also when the host went first or closed before this window existed.
                    try { win.Dispose(); }
                    catch (Exception ex) { Bridge.HostErrorLog.Report("SplashStageWindow.Dispose", ex); }
                }
            }) { IsBackground = true, Name = "Splash stage", Priority = ThreadPriority.AboveNormal };
            t.SetApartmentState(ApartmentState.STA);
            t.Start();
            return win;
        }

        /// <summary>Called from the UI thread: moves/resizes the stage without waiting for it.</summary>
        public void SetBounds(Rectangle r)
        {
            lock (_boundsLock) _latestBounds = r;
            IntPtr h = _hwnd;
            if (h != IntPtr.Zero)
                SetWindowPos(h, IntPtr.Zero, r.X, r.Y, r.Width, r.Height, SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
        }

        /// <summary>Called from the UI thread.</summary>
        public void SetBackColor(Color c)
        {
            lock (_boundsLock) _latestBack = c;   // applied when the window is created, if it is not yet
            Post(() => { BackColor = c; if (_overlay != null) _overlay.BackColor = c; });
        }

        // The newest backdrop (the app's last look, cut to the stage). Once delivered the overlay owns and
        // disposes it; one replaced before delivery is disposed here (the stage thread never touched it).
        private Image _latestBackdrop;
        private bool _backdropDelivered = true;

        // Stage thread.
        private void DeliverBackdrop()
        {
            if (_overlay == null) return;
            lock (_boundsLock) { _overlay.SetBackdrop(_latestBackdrop); _backdropDelivered = true; }
        }

        /// <summary>
        /// Called from the UI thread: <paramref name="part"/> (null = none) is drawn behind the book. Its
        /// ownership passes to the stage, which uses it on its own thread only.
        /// </summary>
        public void SetBackdrop(Image part)
        {
            Image undelivered = null;
            lock (_boundsLock)
            {
                if (!_backdropDelivered) undelivered = _latestBackdrop;
                _latestBackdrop = part;
                _backdropDelivered = false;
            }
            undelivered?.Dispose();
            Post(DeliverBackdrop);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                Image undelivered = null;
                lock (_boundsLock)
                {
                    if (!_backdropDelivered) undelivered = _latestBackdrop;
                    _latestBackdrop = null;
                    _backdropDelivered = true;
                }
                undelivered?.Dispose();   // a delivered one goes with the overlay
            }
            base.Dispose(disposing);
        }

        /// <summary>Called from the UI thread: ends the stage thread.</summary>
        public void Close()
        {
            _closing = true;   // a stage thread that has not made its window yet ends without one
            Post(Dispose);
        }

        private void Post(Action a)
        {
            if (_hwnd == IntPtr.Zero || IsDisposed) return;
            try { BeginInvoke(a); }
            catch (InvalidOperationException) { /* already gone (ObjectDisposedException included) */ }
        }
    }
}
