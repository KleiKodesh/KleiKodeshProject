using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace KitveiHakodeshLib
{
    internal class SplashOverlay : Control
    {
        private Image _logo;
        private float _alpha  = 1f;   // always fully opaque — no fade-in
        private readonly Timer _timer;        // the stage's (inner) only
        private readonly string _versionText;
        private readonly Font _versionFont;   // the stage's (inner) only: it draws the version line
        private Image _otzariaLogo;           // the stage's (inner) only: bottom right corner

        // Host mode (the logo splash on the UI thread): paints only the background and the
        // title-bar band; the animated stage is a child window on its own thread (SplashStageWindow),
        // so a busy UI thread or a busy PC slows it no more than any other app.
        private readonly bool _isHost;
        private SplashStageWindow _stage;

        public SplashOverlay(Image logo, string versionText = null)
            : this(logo, versionText, inner: false) { }

        private SplashOverlay(Image logo, string versionText, bool inner)
        {
            _isHost = !inner;
            _logo = logo;
            _versionText = versionText;
            if (inner)
            {
                _versionFont = new Font("Segoe UI", 12f);
                _otzariaLogo = LoadOtzariaLogo();
            }

            SetStyle(
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer, true);

            _isInner = inner;
            if (inner)
            {
                _timer = new Timer { Interval = 16 };   // started on the stage thread (OnHandleCreated)
                _timer.Tick += OnTick;
            }
        }

        private readonly bool _isInner;

        private static Image LoadOtzariaLogo()
        {
            using (var s = typeof(SplashOverlay).Assembly.GetManifestResourceStream("OtzariaLogo.png"))
            {
                if (s == null) return null;
                using (var img = Image.FromStream(s)) return new Bitmap(img);   // a copy: it outlives the stream
            }
        }

        private bool _timerPeriod;
        [System.Runtime.InteropServices.DllImport("winmm.dll")] private static extern uint timeBeginPeriod(uint ms);
        [System.Runtime.InteropServices.DllImport("winmm.dll")] private static extern uint timeEndPeriod(uint ms);

        /// <summary>The animated stage, created on the stage thread inside its child window.</summary>
        internal static SplashOverlay CreateStage(string versionText) => new SplashOverlay(null, versionText, inner: true);

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            if (_isInner && !_timer.Enabled)
            {
                // On the stage thread (it creates this handle), so the ticks come there, never to the UI thread.
                // Even frame pacing: the default 15.6 ms system tick makes a 16 ms timer stutter (16/31 ms).
                if (_book == null) _book = new SplashBookAnimation();
                if (!HostTestMode.SplashStill)
                {
                    if (!_timerPeriod) _timerPeriod = timeBeginPeriod(1) == 0;
                    _timer.Start();
                }
            }
            SyncStage();
        }

        // ── The app as it last looked (Program.StartupSnapshots) ─────────────────
        // Already blended over the background (one blend, off the UI thread), so a paint is a plain copy.
        // Shown only when it fits the control exactly (same window size as at capture): a stretched
        // picture would not look like the app. While it shows, the opaque book stage is not created
        // (it would cover it); a size that no longer fits brings the stage back.
        private Image _snapshot;
        private bool _snapshotPending;

        internal void ExpectSnapshot() { _snapshotPending = true; }

        internal void SetSnapshot(Image faded)
        {
            _snapshot?.Dispose();
            _snapshot = faded;
            _snapshotPending = false;
            SyncStage();
            Invalidate();
        }

        private bool ShowsSnapshot => _snapshot != null && _snapshot.Size == Size;

        private void SyncStage()
        {
            if (!_isHost || !IsHandleCreated || IsDisposed) return;
            if (ShowsSnapshot) { _stage?.Close(); _stage = null; return; }
            if (_stage == null && !_snapshotPending)
                _stage = SplashStageWindow.Start(Handle, StageBounds(), BackColor, _versionText);
        }

        private Rectangle StageBounds() => new Rectangle(0, _topInset, Width, Math.Max(0, Height - _topInset));

        protected override void OnSizeChanged(EventArgs e)
        {
            base.OnSizeChanged(e);
            _stage?.SetBounds(StageBounds());
            SyncStage();
            if (_isInner) { _stillShown = false; Invalidate(); }
        }

        private int _topInset;
        private Color _topInsetColor;

        /// <summary>
        /// Keeps the window's title-bar row: the top <paramref name="pixels"/> are painted
        /// <paramref name="color"/> and the picture centers in the space below (a window whose
        /// page draws its own tab strip there).
        /// </summary>
        [System.Runtime.InteropServices.DllImport("user32.dll")] private static extern bool ReleaseCapture();
        [System.Runtime.InteropServices.DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr hwnd, int msg, IntPtr w, IntPtr l);

        // Until the page draws the title bar, the splash's top band is it: drag moves the window,
        // double-click maximizes / restores (the caption corner is cut out, so buttons still work).
        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            Form form = FindForm();
            if (form == null || e.Button != MouseButtons.Left || e.Y >= _topInset) return;
            if (e.Clicks == 2)
            {
                form.WindowState = form.WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
                return;
            }
            ReleaseCapture();
            SendMessage(form.Handle, 0xA1 /* WM_NCLBUTTONDOWN */, (IntPtr)2 /* HTCAPTION */, IntPtr.Zero);
        }

        public void SetTopInset(int pixels, Color color)
        {
            _topInset = Math.Max(0, pixels);
            _topInsetColor = color;
            _stage?.SetBounds(StageBounds());
            Invalidate();
        }

        public void FadeOut()
        {
            // Instant hide — remove from parent immediately instead of fading out.
            _timer?.Stop();
            var p = Parent;
            if (p != null) { p.Controls.Remove(this); p.Invalidate(); }
            Dispose();

            // ── Fade-out animation (commented out) ───────────────────────────────
            // _fading = true;
        }

        // Repaints only when something moves: during the still part of the hold a frame would look exactly
        // like the last one, so after painting that once the tick does nothing (a weak or busy PC gets the
        // time back). A resize or a new back colour paints again.
        private bool _stillShown;

        private void OnTick(object sender, EventArgs e)
        {
            // The next saying is made ready once, early in the round (a few ms, within one frame's time),
            // so the turn itself only draws.
            _book?.PrepareNext(BookRect());
            bool still = _book != null && _book.IsStill(_clock.Elapsed.TotalMilliseconds);
            if (still && _stillShown) return;
            _stillShown = still;
            Invalidate(BookBounds());   // only the book repaints (the animation lives there)
        }

        // ── Animated book (SplashBookAnimation) ─────────────────────────────────
        private readonly System.Diagnostics.Stopwatch _clock = System.Diagnostics.Stopwatch.StartNew();
        private SplashBookAnimation _book;

        private RectangleF BookRect()
        {
            int w = Width, h = Height - _topInset;
            float sz = Math.Min(w, h) * 0.28f;   // scales with the window
            return new RectangleF(w / 2f - sz / 2f, _topInset + (h - sz) / 2f, sz, sz);
        }

        private Rectangle BookBounds() => SplashBookAnimation.Bounds(BookRect());

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;

            int a = (int)(_alpha * 255);
            if (a <= 0) return;

            int w = Width, h = Height, cx = w / 2, cy = _topInset + (h - _topInset) / 2;

            // ── Background ───────────────────────────────────────────────────────
            Color bg = BackColor;
            using (var b = new SolidBrush(Color.FromArgb(a, bg)))
                g.FillRectangle(b, e.ClipRectangle);
            if (_topInset > 0)
                using (var b = new SolidBrush(Color.FromArgb(a, _topInsetColor)))
                    g.FillRectangle(b, 0, 0, w, _topInset);
            // The capture is the whole page, its own tab strip included, so it covers the strip row
            // too and lines up 1:1 with what the page draws next (the row's drag still works).
            if (ShowsSnapshot) g.DrawImage(_snapshot, new Rectangle(0, 0, w, h));   // same size: a 1:1 copy (no DPI scaling of the file)
            if (_isHost) return; // the stage window draws the rest

            // ── Animated book ────────────────────────────────────────────────────
            // A tick repaint (see OnTick) only covers the book.
            bool bookOnly = BookBounds().Contains(e.ClipRectangle);
            if (_book == null) _book = new SplashBookAnimation();
            double ms = _clock.Elapsed.TotalMilliseconds;
            _book.Draw(g, BookRect(), ms);

            // ── Version stamp ─────────────────────────────────────────────────────
            // Unobtrusive current-version line at the bottom edge — updates install
            // silently, so this is where the user can passively see what they're on.
            // Muted 55%-alpha text, white on dark backgrounds / black on light.
            if (!string.IsNullOrEmpty(_versionText) && !bookOnly)
            {
                bool darkBg = bg.GetBrightness() < 0.5f;
                var baseCol = darkBg ? Color.White : Color.Black;
                var textCol = Color.FromArgb((int)(_alpha * 255 * 0.55f), baseCol);

                var size = g.MeasureString(_versionText, _versionFont);
                using (var brush = new SolidBrush(textCol))
                    g.DrawString(_versionText, _versionFont, brush,
                        cx - size.Width / 2f, h - size.Height - 14f);
            }

            // ── Otzaria's logo ───────────────────────────────────────────────────
            // Bottom right corner; about the version line's height (follows the screen's scaling),
            // shrunk further in a narrow window such as the Word pane: never over 8% of the shorter side.
            if (_otzariaLogo != null && !bookOnly)
            {
                int side = Math.Min((int)(_versionFont.Height * 1.25f), Math.Min(w, h) * 8 / 100);
                int margin = Math.Min(14, Math.Max(4, side / 3));
                if (side >= 8)
                {
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.DrawImage(_otzariaLogo, new Rectangle(w - side - margin, h - side - margin, side, side));
                }
            }
        }

        protected override void OnBackColorChanged(EventArgs e)
        {
            base.OnBackColorChanged(e);
            _stage?.SetBackColor(BackColor);
            _stillShown = false;
            Invalidate();
        }

        protected override void Dispose(bool disposing)
        {
            if (_timerPeriod) { _timerPeriod = false; timeEndPeriod(1); }
            if (disposing)
            {
                _timer?.Dispose();
                _stage?.Close();
                _book?.Dispose();
                _stage = null;
                _snapshot?.Dispose();
                _snapshot = null;
                _logo?.Dispose();
                _logo = null;
                _versionFont?.Dispose();
                _otzariaLogo?.Dispose();
                _otzariaLogo = null;
            }
            base.Dispose(disposing);
        }
    }
}
