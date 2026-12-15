using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace KitveiHakodeshLib.AppWindow
{
    /// <summary>Painting of the window's own parts: the caption buttons, the top band, and their tooltips.</summary>
    public partial class FluentChromeTabsForm
    {
        // Identity of whatever the tooltip currently describes (a boxed caption hit-code) so
        // repeated same-target mouse moves don't re-show/flicker, while moving to a different
        // button repositions it.
        private object _toolTipKey;

        /// <summary>Scale of the caption glyphs, as their buttons' (1.0 at 96 DPI and no page zoom).</summary>
        private float GlyphScale
        {
            get { return (float) (EffectiveDpi / 96.0 * _pageZoom); }
        }

        /// <summary>
        /// Thin round-capped pen matching the stroke weight of Segoe Fluent Icons. Glyphs are drawn as
        /// vector paths rather than font glyphs so the Fluent look works on any Windows version.
        /// </summary>
        private Pen GlyphPen(Color color)
        {
            Pen pen = new Pen(color, Math.Max(1f, 1.1f * GlyphScale));
            pen.StartCap = LineCap.Round;
            pen.EndCap = LineCap.Round;
            pen.LineJoin = LineJoin.Round;
            return pen;
        }

        private static GraphicsPath RoundedRectPathF(float x, float y, float w, float h, float r)
        {
            GraphicsPath path = new GraphicsPath();
            path.AddArc(x, y, r * 2, r * 2, 180, 90);
            path.AddArc(x + w - r * 2, y, r * 2, r * 2, 270, 90);
            path.AddArc(x + w - r * 2, y + h - r * 2, r * 2, r * 2, 0, 90);
            path.AddArc(x, y + h - r * 2, r * 2, r * 2, 90, 90);
            path.CloseFigure();
            return path;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);

            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;

            if (!StripVisible)
            {
                // Fullscreen/kiosk: no title bar — any uncovered client area shows the content surface
                using (SolidBrush content = new SolidBrush(_palette.TabActive))
                {
                    g.FillRectangle(content, 0, 0, ClientSize.Width, ClientSize.Height);
                }

                return;
            }

            PaintPageStrip(g);
        }

        private Color StripTextColor(bool activeTab)
        {
            Color color = activeTab ? _palette.TextActive : _palette.TextInactive;
            return _windowActive ? color : Palette.Blend(color, _palette.Strip, 0.4);
        }

        private void DrawCaptionButton(Graphics g, int htCode)
        {
            Rectangle rect = CaptionButtonRect(htCode);
            if (rect.IsEmpty) return; // moved into the compact caption's menu
            bool hot = _hotCaptionButton == htCode;
            bool pressed = _pressedCaptionButton == htCode;
            bool isClose = htCode == NativeMethods.HTCLOSE;

            Color background = _palette.Strip;

            if (hot || pressed)
            {
                background = isClose
                    ? (pressed ? Palette.Blend(_palette.CloseButtonHover, _palette.Strip, 0.25) : _palette.CloseButtonHover)
                    : (pressed ? _palette.ButtonPressed : _palette.ButtonHover);

                using (SolidBrush brush = new SolidBrush(background))
                {
                    g.FillRectangle(brush, rect);
                }
            }

            // Fluent-style glyphs (Segoe Fluent Icons look) drawn as vector paths: thin anti-aliased
            // strokes with rounded corners, so they render on any Windows version without icon fonts
            Color glyphColor = isClose && (hot || pressed) ? Color.White : StripTextColor(true);
            float s = GlyphScale;
            float cx = rect.Left + rect.Width / 2f;
            float cy = rect.Top + rect.Height / 2f;

            g.SmoothingMode = SmoothingMode.AntiAlias;

            using (Pen pen = GlyphPen(glyphColor))
            {
                switch (htCode)
                {
                    case NativeMethods.HTMINBUTTON:
                        g.DrawLine(pen, cx - 5f * s, cy, cx + 5f * s, cy);
                        break;

                    case NativeMethods.HTHELP when _compactCaption:
                    {
                        // More: three dots
                        float r = 1.1f * s;
                        using (SolidBrush dot = new SolidBrush(glyphColor))
                            for (int i = -1; i <= 1; i++)
                                g.FillEllipse(dot, cx + i * 4.5f * s - r, cy - r, 2 * r, 2 * r);
                        break;
                    }

                    case NativeMethods.HTHELP:
                    {
                        // Full screen: four corner brackets
                        float e = 5f * s;
                        float a = 2.5f * s;
                        g.DrawLines(pen, new[] { new PointF(cx - e, cy - e + a), new PointF(cx - e, cy - e), new PointF(cx - e + a, cy - e) });
                        g.DrawLines(pen, new[] { new PointF(cx + e - a, cy - e), new PointF(cx + e, cy - e), new PointF(cx + e, cy - e + a) });
                        g.DrawLines(pen, new[] { new PointF(cx - e, cy + e - a), new PointF(cx - e, cy + e), new PointF(cx - e + a, cy + e) });
                        g.DrawLines(pen, new[] { new PointF(cx + e - a, cy + e), new PointF(cx + e, cy + e), new PointF(cx + e, cy + e - a) });
                        break;
                    }

                    case NativeMethods.HTMAXBUTTON:
                        if (NativeMethods.IsZoomed(Handle))
                        {
                            // ChromeRestore: front rounded square plus the visible top-right edge of the back sheet
                            float gx = cx - 5f * s;
                            float gy = cy - 5f * s;
                            float front = 8f * s;
                            float corner = 1.6f * s;

                            using (GraphicsPath back = new GraphicsPath())
                            {
                                back.AddLine(gx + 3.5f * s, gy, gx + 10f * s - corner, gy);
                                back.AddArc(gx + 10f * s - 2f * corner, gy, 2f * corner, 2f * corner, 270, 90);
                                back.AddLine(gx + 10f * s, gy + corner, gx + 10f * s, gy + 6.5f * s);
                                g.DrawPath(pen, back);
                            }

                            using (GraphicsPath frontPath = RoundedRectPathF(gx, gy + 2f * s, front, front, corner))
                            {
                                g.DrawPath(pen, frontPath);
                            }
                        }
                        else
                        {
                            // ChromeMaximize: rounded-corner square
                            using (GraphicsPath box = RoundedRectPathF(cx - 4.5f * s, cy - 4.5f * s, 9f * s, 9f * s, 1.8f * s))
                            {
                                g.DrawPath(pen, box);
                            }
                        }

                        break;

                    case NativeMethods.HTCLOSE:
                        g.DrawLine(pen, cx - 4.5f * s, cy - 4.5f * s, cx + 4.5f * s, cy + 4.5f * s);
                        g.DrawLine(pen, cx - 4.5f * s, cy + 4.5f * s, cx + 4.5f * s, cy - 4.5f * s);
                        break;
                }
            }
        }

        /// <summary>
        /// Shows <paramref name="text" /> just below the strip, aligned to the inline-start edge of
        /// <paramref name="anchorClientRect" /> (given in logical client coordinates). <paramref name="key" />
        /// identifies the described item so repeated moves over it don't re-show, while a different
        /// item — even with the same text — repositions. Passing a null key/text hides the tooltip.
        /// Screen positioning via RectangleToScreen is RTL-correct. Used for the caption buttons.
        /// </summary>
        private void ShowStripToolTip(object key, string text, Rectangle anchorClientRect)
        {
            // The window menu owns the screen there; a tooltip would sit on top of it.
            if (IsCaptionMenuOpen)
            {
                HideStripToolTip();
                return;
            }

            if (Equals(key, _toolTipKey))
            {
                return;
            }

            _toolTipKey = key;

            _toolTipDelay?.Stop();

            if (key == null || string.IsNullOrEmpty(text))
            {
                if (_toolTip != null && _toolTip.Visible)
                {
                    _toolTipHiddenAt = Environment.TickCount;
                }

                _toolTip?.HideTip();
                return;
            }

            // Natural feel, like Windows tooltips: wait before the first tip; once one is up
            // (or was just up), moving to the next item switches it at once.
            bool warm = (_toolTip != null && _toolTip.Visible)
                || unchecked(Environment.TickCount - _toolTipHiddenAt) < ToolTipWarmMs;
            if (!warm)
            {
                _toolTip?.HideTip();
                if (_toolTipDelay == null)
                {
                    _toolTipDelay = new Timer { Interval = ToolTipInitialDelayMs };
                }

                _toolTipDelay.Tick -= _toolTipDelayTick;
                _toolTipDelayTick = (s, e) =>
                {
                    _toolTipDelay.Stop();
                    PlaceStripToolTip(text, anchorClientRect);
                };
                _toolTipDelay.Tick += _toolTipDelayTick;
                _toolTipDelay.Start();
                return;
            }

            PlaceStripToolTip(text, anchorClientRect);
        }

        private const int ToolTipInitialDelayMs = 400;
        private const int ToolTipWarmMs = 400;
        private Timer _toolTipDelay;
        private EventHandler _toolTipDelayTick;
        private int _toolTipHiddenAt = Environment.TickCount - 100000;

        private void PlaceStripToolTip(string text, Rectangle anchorClientRect)
        {
            // The window may have closed while the tip waited for its delay.
            if (IsDisposed || Disposing || !IsHandleCreated) return;
            if (IsCaptionMenuOpen)
            {
                return;
            }

            if (_toolTip == null || _toolTip.IsDisposed)
            {
                _toolTip = new ThemedToolTip(Font, EffectiveDpi / 96f);
            }

            // RectangleToScreen maps the item's logical client rect to its true physical
            // position, so the tip anchors under the visible item in both LTR and RTL.
            Rectangle itemScreen = RectangleToScreen(anchorClientRect);
            int stripBottomScreen = RectangleToScreen(new Rectangle(0, 0, 1, PageStripHeightPx)).Bottom;
            int startX = IsMirrored ? itemScreen.Right : itemScreen.Left;
            _toolTip.ShowText(text, _palette, IsMirrored, startX, stripBottomScreen + Dpi(4));
        }

        /// <summary>Takes the strip tooltip down and forgets what it described, so the next
        /// hover over the same item shows it again rather than being deduped away.</summary>
        private void HideStripToolTip()
        {
            _toolTipKey = null;
            _toolTipDelay?.Stop();
            _toolTip?.HideTip();
        }
    }
}
