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
        // The book stage (an opaque window on its own thread) gets
        // its part of the picture as its backdrop, so the book, version and Otzaria's logo draw over it.
        private Image _snapshot;
        private bool _snapshotPending;

        internal void ExpectSnapshot() { _snapshotPending = true; }

        internal void SetSnapshot(Image faded)
        {
            _snapshot?.Dispose();
            _snapshot = faded;
            _snapshotPending = false;
            // Where the picture and the window differ, the log says by how much (a size change between quit and start).
            PdfOpenLog.Log("startup", faded == null ? "startup picture: no snapshot fits (DPI or theme changed, or unreadable)"
                : "startup picture: snapshot " + faded.Width + "x" + faded.Height + ", window area " + Width + "x" + Height
                  + (IsHandleCreated ? "" : " (window not created yet)"));
            SyncStage();
            Invalidate();
        }

        // Shown at any window size, 1:1 from the top right, where the (right-to-left) page anchors its layout:
        // a restored or snapped window is often a few pixels off its old size, and scaling would blur it.
        // What it lacks stays the background, what is over is cut.
        private bool ShowsSnapshot => _snapshot != null;

        private void SyncStage()
        {
            if (!_isHost || !IsHandleCreated || IsDisposed) return;
            if (_stage == null && !_snapshotPending)
                _stage = SplashStageWindow.Start(Handle, StageBounds(), BackColor, _versionText);
            if (_stage == null) return;
            // The stage's part of the picture, cut once per change of size or strip row (a copy the stage thread owns).
            Rectangle area = ShowsSnapshot ? StageBounds() : Rectangle.Empty;
            if (area == _backdropSent) return;
            _backdropSent = area;
            Image part = null;
            if (area.Width > 0 && area.Height > 0)
            {
                // The stage's own area of the picture as placed on the overlay (transparent where it has none).
                part = new Bitmap(area.Width, area.Height, System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
                using (var pg = Graphics.FromImage(part))
                    pg.DrawImage(_snapshot, new Rectangle(SnapshotLeft - area.X, -area.Y, _snapshot.Width, _snapshot.Height));
            }
            _stage.SetBackdrop(part);
        }

        private Rectangle _backdropSent;

        private int SnapshotLeft => Width - _snapshot.Width;

        // ── The stage's backdrop (inner only, stage thread) ─────────────────────
        private Image _backdrop;

        // A soft shadow under the book, made once per book size (a frame only copies it).
        private Bitmap _shadow;
        private RectangleF _shadowFor;

        private void DrawBookShadow(Graphics g, RectangleF book)
        {
            int blur = Math.Max(6, (int)(book.Height * 0.08f));
            if (_shadow == null || _shadowFor != book)
            {
                _shadow?.Dispose();
                _shadowFor = book;
                int w = (int)book.Width + blur * 2, h = (int)book.Height + blur * 2;
                _shadow = new Bitmap(Math.Max(1, w), Math.Max(1, h), System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
                using (var sg = Graphics.FromImage(_shadow))
                using (var outline = SplashBookAnimation.BookOutline(new RectangleF(blur, blur, book.Width, book.Height)))
                using (var black = new SolidBrush(Color.Black))
                {
                    sg.SmoothingMode = SmoothingMode.AntiAlias;
                    sg.FillPath(black, outline);
                }
                BlurShadow(_shadow, Math.Max(2, blur / 2), ShadowOpacity);
            }
            // A little down from the book, as if lit from above.
            g.DrawImage(_shadow, book.X - blur, book.Y - blur + blur * 0.6f, _shadow.Width, _shadow.Height);
        }

        // How dark the shadow is where it is deepest.
        private const float ShadowOpacity = 0.45f;

        /// <summary>
        /// A soft shadow from a black shape: three box blurs of its alpha (close to a Gaussian), scaled to
        /// <paramref name="opacity"/>. Once per book size, so its cost (a few ms) never lands on a frame.
        /// </summary>
        private static void BlurShadow(Bitmap bmp, int radius, float opacity)
        {
            int w = bmp.Width, h = bmp.Height;
            var rect = new Rectangle(0, 0, w, h);
            var data = bmp.LockBits(rect, System.Drawing.Imaging.ImageLockMode.ReadWrite, System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
            try
            {
                var px = new int[w * h];
                System.Runtime.InteropServices.Marshal.Copy(data.Scan0, px, 0, px.Length);
                var a = new float[w * h];
                for (int i = 0; i < a.Length; i++) a[i] = (px[i] >> 24) & 0xFF;
                var tmp = new float[w * h];
                for (int pass = 0; pass < 3; pass++)
                {
                    BoxBlur(a, tmp, w, h, radius, true);
                    BoxBlur(tmp, a, w, h, radius, false);
                }
                for (int i = 0; i < px.Length; i++)
                {
                    int alpha = Math.Min(255, Math.Max(0, (int)(a[i] * opacity + 0.5f)));
                    px[i] = alpha << 24;   // premultiplied black: colour 0, only alpha
                }
                System.Runtime.InteropServices.Marshal.Copy(px, 0, data.Scan0, px.Length);
            }
            finally { bmp.UnlockBits(data); }
        }

        // One box-blur pass along rows (horizontal) or columns, with a running sum; edges clamp.
        private static void BoxBlur(float[] src, float[] dst, int w, int h, int r, bool horizontal)
        {
            int lines = horizontal ? h : w, len = horizontal ? w : h;
            float scale = 1f / (2 * r + 1);
            for (int line = 0; line < lines; line++)
            {
                Func<int, int> at = horizontal ? (Func<int, int>)(k => line * w + k) : (k => k * w + line);
                float sum = 0;
                for (int k = -r; k <= r; k++) sum += src[at(Math.Min(len - 1, Math.Max(0, k)))];
                for (int k = 0; k < len; k++)
                {
                    dst[at(k)] = sum * scale;
                    sum += src[at(Math.Min(len - 1, k + r + 1))] - src[at(Math.Max(0, k - r))];
                }
            }
        }


        internal void SetBackdrop(Image part)
        {
            if (ReferenceEquals(part, _backdrop)) return;
            _backdrop?.Dispose();
            _backdrop = part;
            _stillShown = false;
            Invalidate();
        }

        private Rectangle StageBounds() => new Rectangle(0, _topInset, Width, Math.Max(0, Height - _topInset));

        protected override void OnSizeChanged(EventArgs e)
        {
            base.OnSizeChanged(e);
            _stage?.SetBounds(StageBounds());
            if (_isHost && _snapshot != null) PdfOpenLog.Log("startup", "startup picture: window area now " + Width + "x" + Height);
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
            SyncStage();   // the stage's part of the picture moves with its top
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
            if (ShowsSnapshot) g.DrawImage(_snapshot, new Rectangle(SnapshotLeft, 0, _snapshot.Width, _snapshot.Height));   // 1:1 (no DPI scaling of the file)
            if (_backdrop != null) g.DrawImage(_backdrop, new Rectangle(0, 0, _backdrop.Width, _backdrop.Height));   // the stage: its part of the picture
            if (_isHost) return; // the stage window draws the rest

            // ── Animated book ────────────────────────────────────────────────────
            // A tick repaint (see OnTick) only covers the book.
            bool bookOnly = BookBounds().Contains(e.ClipRectangle);
            if (_book == null) _book = new SplashBookAnimation();
            double ms = _clock.Elapsed.TotalMilliseconds;
            if (_backdrop != null) DrawBookShadow(g, BookRect());   // lifts the book off the app's picture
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
                if (_backdrop != null)
                {
                    // Over the app's picture: a solid plate in the splash colour, so the line stays readable.
                    float padX = size.Height * 0.6f, padY = size.Height * 0.15f;
                    var plate = new RectangleF(cx - size.Width / 2f - padX, h - size.Height - 14f - padY, size.Width + 2 * padX, size.Height + 2 * padY);
                    float d = plate.Height;
                    using (var path = new GraphicsPath())
                    using (var fill = new SolidBrush(bg))
                    {
                        path.AddArc(plate.X, plate.Y, d, d, 90, 180);
                        path.AddArc(plate.Right - d, plate.Y, d, d, 270, 180);
                        path.CloseFigure();
                        g.FillPath(fill, path);
                    }
                }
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
                _backdrop?.Dispose();
                _backdrop = null;
                _shadow?.Dispose();
                _shadow = null;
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
