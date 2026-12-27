using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Linq;

namespace KitveiHakodeshLib
{
    /// <summary>
    /// The startup splash's book: the Kitvei Hakodesh logo (an open book) with a saying of Chazal printed
    /// on its curved pages, and its source under it; the page turns over (the Hebrew way, left page onto
    /// the right) for the next saying.
    /// Ported from the approved HTML mockup. Shapes are in the logo's own 800x800 space; the book
    /// rectangle shows its 80..720 crop. Time-driven (ms since start), so frame rate does not
    /// change its speed. Created, laid out and drawn only on the splash stage's own thread (SplashStageWindow).
    /// The still book (pages + saying) is drawn once per saying into one bitmap; each frame copies it and
    /// draws only what moves on top (the sheen, the turning sheet and the text printed on it).
    /// </summary>
    internal sealed class SplashBookAnimation : IDisposable
    {
        // Sayings from Pirkei Avot, taken once from seforim.db into SplashSayings.txt (embedded), one per line as
        // "saying<TAB>source": with nikud, no cantillation, no modern punctuation, no line with a marked Divine
        // Name. Only the stage thread ever touches this class, so the file is read there and the UI thread never
        // waits for it. If the resource is missing, two built-in sayings stand in.
        private static readonly string[] Quotes = LoadQuotes();

        private static string[] LoadQuotes()
        {
            try
            {
                using (var s = typeof(SplashBookAnimation).Assembly.GetManifestResourceStream("SplashSayings.txt"))
                    if (s != null)
                        using (var r = new System.IO.StreamReader(s, System.Text.Encoding.UTF8))
                        {
                            var list = r.ReadToEnd().Split(new[] { '\n' }, StringSplitOptions.RemoveEmptyEntries)
                                        .Select(l => l.Trim()).Where(l => l.Length > 0).ToArray();
                            if (list.Length > 1) return list;
                        }
            }
            catch (Exception) { /* fall back below */ }
            return new[]   // "saying<TAB>source"
            {
                "\u05E2\u05E9\u05D4 \u05EA\u05D5\u05E8\u05EA\u05DA \u05E7\u05D1\u05E2\t\u05D0\u05D1\u05D5\u05EA \u05D0, \u05D8\u05D5",
                "\u05E2\u05E9\u05D4 \u05DC\u05DA \u05E8\u05D1 \u05D5\u05E7\u05E0\u05D4 \u05DC\u05DA \u05D7\u05D1\u05E8\t\u05D0\u05D1\u05D5\u05EA \u05D0, \u05D5",
            };
        }

        // timeline (ms) and page layout (logo units)
        private const double GlintRunMs = 1500, BreathMs = 250, HoldMs = GlintRunMs + BreathMs, TurnMs = 700;   // sheen, a short breath, then the page turns
        private const int Lines = 7;                    // lines per page
        private const float LineStep = 0.1f;            // line spacing (leading), as a share of the page height
        private const float SourceStep = 0.8f;          // the source line's step under the saying, in line steps
        private const float OpticalCentre = 0.46f;      // the text block's middle, a little above the page's
        private const float FontFrac = 0.066f;         // font size as a share of the book's width
        private const float SourceScale = 0.72f;        // the source line's size against the saying's
        // Margins on the flat paper (400 = spine, 700 = outer edge); the text block is centred between them.
        private const float InnerX = 430, OuterX = 670, TextWidth = OuterX - InnerX;
        private const string TextFamily = "David";

        private struct Glyph { public string Ch; public float X, W, F; public int Side; public bool Small; }

        /// <summary>One saying, laid out, with its drawing state: each letter's outline (bent onto the page for one
        /// book rectangle) and its still bitmap (pages + text). The current one, plus at most the next one once
        /// it is prepared ahead of the turn.</summary>
        private sealed class Saying : IDisposable
        {
            public readonly List<Glyph> Glyphs = new List<Glyph>();
            public bool HasLeftText;          // the saying runs on to the left page
            public GraphicsPath[] Shapes;
            public RectangleF ShapesRect;
            public Bitmap Still;
            public Rectangle StillBounds;
            public RectangleF StillRect;

            public void DropShapes()
            {
                if (Shapes != null) foreach (var s in Shapes) s?.Dispose();
                Shapes = null;
            }

            public void Dispose() { DropShapes(); Still?.Dispose(); Still = null; }
        }

        private Saying _cur, _next;
        private static readonly Random Rng = new Random();
        private int _quoteIx = Rng.Next(Quotes.Length);
        // On launch the first saying is already on the page; the first page turn comes after the usual hold.
        private double _roundStart = 0;   // ms since the animation began
        private readonly StringFormat _sf = StringFormat.GenericTypographic;   // a new copy on each read: read once

        // letters are shaped in logo units, then bent onto the page
        private readonly Font _font = new Font(TextFamily, 640 * FontFrac, FontStyle.Regular, GraphicsUnit.Pixel);
        private Region _clip;   // both pages, for the current book rectangle
        private RectangleF _clipRect;

        public SplashBookAnimation() => _cur = Layout(Quotes[_quoteIx]);

        // ── geometry ─────────────────────────────────────────────────────────

        private static float Qb(float p0, float c, float p2, float t) => (1 - t) * (1 - t) * p0 + 2 * (1 - t) * t * c + t * t * p2;

        /// <summary>y of the right page's top or bottom edge at x (400..700), as in the logo.</summary>
        private static float EdgeY(float x, bool top)
        {
            if (top && x >= 630) return 95;
            if (!top && x <= 450) return 700 - (x - 400) / 50f * 7;
            float a0 = top ? 400 : 450, ac = top ? 520 : 570, a2 = top ? 630 : 700;
            float b0 = top ? 165 : 693, bc = top ? 100 : 630, b2 = top ? 95 : 615;
            float lo = 0, hi = 1;
            for (int k = 0; k < 20; k++) { float m = (lo + hi) / 2; if (Qb(a0, ac, a2, m) < x) lo = m; else hi = m; }
            return Qb(b0, bc, b2, lo);
        }

        private static PointF ToScreen(RectangleF r, float x, float y, int side)
        {
            float xx = side > 0 ? x : 800 - x, s = r.Width / 640f;
            return new PointF(r.X + (xx - 80) * s, r.Y + (y - 80) * s);
        }

        /// <summary>A page outline; mirror = the left page.</summary>
        /// <summary>Both pages' outline (for the shadow under the book).</summary>
        internal static GraphicsPath BookOutline(RectangleF r)
        {
            var path = PagePath(r, false);
            using (var other = PagePath(r, true)) path.AddPath(other, false);
            return path;
        }

        private static GraphicsPath PagePath(RectangleF r, bool mirror)
        {
            Func<float, float, PointF> P = (x, y) => ToScreen(r, x, y, mirror ? -1 : 1);
            var path = new GraphicsPath();
            PointF cur = P(400, 165);
            void Q(float qx, float qy, float x, float y)
            {
                PointF c = P(qx, qy), e = P(x, y);
                path.AddBezier(cur,
                    new PointF(cur.X + 2f / 3f * (c.X - cur.X), cur.Y + 2f / 3f * (c.Y - cur.Y)),
                    new PointF(e.X + 2f / 3f * (c.X - e.X), e.Y + 2f / 3f * (c.Y - e.Y)), e);
                cur = e;
            }
            void L(float x, float y) { PointF e = P(x, y); path.AddLine(cur, e); cur = e; }
            Q(520, 100, 630, 95); Q(700, 95, 700, 165); L(700, 615);
            Q(570, 630, 450, 693); Q(425, 700, 400, 700);
            path.CloseFigure();
            return path;
        }

        // ── layout of one quote (in logo units) ──────────────────────────────

        /// <summary>A word split into letters, each with the vowel marks that follow it.</summary>
        private static IEnumerable<string> Letters(string word)
        {
            int i = 0;
            while (i < word.Length)
            {
                int j = i + 1;
                while (j < word.Length && word[j] >= '\u0591' && word[j] <= '\u05C7' && word[j] != '\u05BE' && word[j] != '\u05C0' && word[j] != '\u05C3' && word[j] != '\u05C6') j++;
                yield return word.Substring(i, j - i);
                i = j;
            }
        }

        private Saying Layout(string quote)
        {
            var say = new Saying();

            using (var bmp = new Bitmap(1, 1))
            using (var g = Graphics.FromImage(bmp))
            using (var f = new Font(TextFamily, 640 * FontFrac, FontStyle.Regular, GraphicsUnit.Pixel))
            using (var fs = new Font(TextFamily, 640 * FontFrac * SourceScale, FontStyle.Regular, GraphicsUnit.Pixel))
            {
                g.TextRenderingHint = TextRenderingHint.AntiAlias;
                var sf = _sf;
                Func<string, float> W = t => t == " "
                    ? g.MeasureString("א א", f, 10000, sf).Width - 2 * g.MeasureString("א", f, 10000, sf).Width
                    : g.MeasureString(t, f, 10000, sf).Width;
                Func<string, float> Ws = t => t == " "
                    ? g.MeasureString("א א", fs, 10000, sf).Width - 2 * g.MeasureString("א", fs, 10000, sf).Width
                    : g.MeasureString(t, fs, 10000, sf).Width;

                // "saying<TAB>source": the saying, then its source as a citation line of its own
                string[] parts = quote.Split('\t');
                string saying = parts[0].Trim(), source = parts.Length > 1 ? parts[1].Trim() : "";
                float sp = W(" "), spSmall = Ws(" ");

                // break into lines (normal word spacing, no justification)
                var lines = new List<KeyValuePair<List<string>, bool>>();   // words, is the citation
                var line = new List<string>(); float used = 0;
                foreach (string word in saying.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries))
                {
                    float ww = W(word);
                    if (line.Count > 0 && used + sp + ww > TextWidth) { lines.Add(new KeyValuePair<List<string>, bool>(line, false)); line = new List<string>(); used = 0; }
                    used += (line.Count > 0 ? sp : 0) + ww; line.Add(word);
                }
                if (line.Count > 0) lines.Add(new KeyValuePair<List<string>, bool>(line, false));
                if (source.Length > 0)
                    lines.Add(new KeyValuePair<List<string>, bool>(source.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries).ToList(), true));

                // the right page first (as Hebrew reads), then the left one; the block sits a little above the
                // page's centre, and a continuation on the left page starts level with the right page's first line
                Func<KeyValuePair<List<string>, bool>, float> LineWidth = l =>
                    l.Key.Sum(l.Value ? Ws : W) + (l.Value ? spSmall : sp) * (l.Key.Count - 1);
                // each line's distance below the page's first line, in line steps: even leading, and the source a
                // fixed short step under the last line of the saying
                Func<int, int, float[]> Offsets = (from, n) =>
                {
                    var o = new float[n];
                    for (int k = 1; k < n; k++) o[k] = o[k - 1] + (lines[from + k].Value ? SourceStep : 1);
                    return o;
                };
                // a saying too long for one page is shared out evenly over both, so the left page never gets a stray line
                int onRight = lines.Count <= Lines ? lines.Count : Math.Min(Lines, (lines.Count + 1) / 2);
                var first = Offsets(0, onRight);
                float top = OpticalCentre - first[first.Length - 1] / 2f * LineStep;   // the block a little above centre
                for (int pageNo = 0; pageNo < 2; pageNo++)
                {
                    int side = pageNo == 0 ? 1 : -1, from = pageNo * onRight, n = pageNo == 0 ? onRight : Math.Min(Lines, lines.Count - onRight);
                    if (n <= 0) break;
                    var offs = Offsets(from, n);
                    // the block (its longest line) sits centred between the margins; lines are right-aligned in it.
                    // A line starts at its right end: toward the outer edge on the right page, the spine on the left.
                    float blockW = 0;
                    for (int k = 0; k < n; k++) blockW = Math.Max(blockW, LineWidth(lines[from + k]));
                    float dir = side > 0 ? -1 : 1, start = (side > 0 ? OuterX : InnerX) + dir * (TextWidth - blockW) / 2;
                    for (int k = 0; k < n; k++)
                    {
                        var ln = lines[from + k];
                        bool small = ln.Value;
                        Func<string, float> M = small ? Ws : W;
                        float gap = small ? spSmall : sp;
                        float cur = small ? start + dir * (blockW - LineWidth(ln)) : start;   // the citation sits at the block's left edge
                        float fr = top + offs[k] * LineStep;   // continuation on the left page starts level with the right page
                        foreach (string word in ln.Key)
                        {
                            foreach (string ch in Letters(word))   // a letter with its nikud stays one glyph
                            {
                                float cw = M(ch);
                                say.Glyphs.Add(new Glyph
                                {
                                    Ch = ch, X = cur + dir * cw / 2, W = cw, F = fr, Side = side, Small = small,
                                });
                                cur += dir * cw;
                            }
                            cur += dir * gap;
                        }
                    }
                }
            }
            say.HasLeftText = say.Glyphs.Any(x => x.Side < 0);
            return say;
        }

        // ── drawing ──────────────────────────────────────────────────────────

        private static readonly Color LeftA = Color.FromArgb(0xE6, 0xE0, 0xFC), LeftB = Color.FromArgb(0xDC, 0xD2, 0xF7);
        private static readonly Color RightA = Color.FromArgb(0x9B, 0x76, 0xF5), RightB = Color.FromArgb(0x7A, 0x3D, 0xE3);
        private static readonly Color TurnFrontA = Color.FromArgb(0xF4, 0xF0, 0xFF), TurnFrontB = Color.FromArgb(0xD6, 0xCA, 0xF7);
        private static readonly Color TurnBackA = Color.FromArgb(0xB5, 0x9A, 0xF8), TurnBackB = Color.FromArgb(0x8A, 0x5C, 0xEA);

        private static void Fill(Graphics g, GraphicsPath p, Color a, Color b, float angle, int alpha)
        {
            var bounds = p.GetBounds();
            if (bounds.Width < 1) bounds.Width = 1;
            using (var br = new LinearGradientBrush(bounds, Color.FromArgb(alpha, a), Color.FromArgb(alpha, b), angle))
                g.FillPath(br, p);
        }


        /// <summary>The book's on-screen box, plus room for the turning page's shadow.</summary>
        public static Rectangle Bounds(RectangleF book) => Rectangle.Inflate(Rectangle.Round(book), 6, 10);

        /// <summary>True while nothing on the book moves at <paramref name="ms"/> (the hold after the sheen):
        /// a frame then looks exactly like the one before it, so the stage need not repaint.</summary>
        public bool IsStill(double ms)
        {
            double t = ms - _roundStart;
            return t >= GlintRunMs && t < HoldMs;   // after the sheen, until the page turns
        }

        private double _lastMs;   // the time of the last frame drawn

        /// <summary>Draws the book at <paramref name="ms"/> milliseconds since the splash started.</summary>

        public void Draw(Graphics g, RectangleF r, double ms)
        {
            _lastMs = ms;
            g.SmoothingMode = SmoothingMode.AntiAlias;

            // rounds of hold -> page turn; the next saying (laid out early in the round) takes over as the turning sheet passes the spine
            double t = ms - _roundStart;
            while (t >= HoldMs + TurnMs)   // the round is over: the landed sheet is now simply the right page
            {
                if (!_nextLaid) NextSaying();
                _nextLaid = false;
                _roundStart += HoldMs + TurnMs; t = ms - _roundStart;
            }
            double turnT = t - HoldMs;
            if (turnT < 0)
            {
                DrawStill(g, r, _cur);
                DrawGlint(g, r, ms);
                return;
            }

            float p = (float)Math.Min(1, turnT / TurnMs);
            float e = TurnEase(p);
            float sx = 1 - 2 * e;   // the sheet's width: 1 = lying on the left page, -1 = landed on the right
            if (sx >= 0)
            {
                // first half: the old saying's right page lies under the rising sheet; its left page's text lifts
                // away (bare paper laid over it, ever more opaque)
                DrawStill(g, r, _cur);
                if (_cur.HasLeftText) using (var left = PagePath(r, true)) Fill(g, left, LeftA, LeftB, 45f, (int)(255 * (1 - sx * sx)));
                DrawTurn(g, r, sx, 0);
            }
            else
            {
                if (!_nextLaid) { NextSaying(); _nextLaid = true; }
                // second half: the new saying's left page shows on the uncovered page (fading in); the right
                // page is bare paper under the sheet, and its text is printed on the sheet and arrives with it
                DrawStill(g, r, _cur);
                using (var right = PagePath(r, false)) Fill(g, right, RightA, RightB, 45f, 255);
                if (_cur.HasLeftText && sx > -1) using (var left = PagePath(r, true)) Fill(g, left, LeftA, LeftB, 45f, (int)(255 * (1 + sx)));
                float land = Math.Max(0, Math.Min(1, (p - 0.55f) / 0.45f));
                land = land * land * (3 - 2 * land);
                DrawTurn(g, r, sx, land);
                var state = g.Save();
                float spine = r.X + r.Width / 2;
                g.TranslateTransform(spine, 0);
                g.ScaleTransform(Math.Max(0.001f, -sx), 1);
                g.TranslateTransform(-spine, 0);
                DrawText(g, r, _cur, 0, 1);
                g.Restore(state);
            }
        }

        /// <summary>Copies a saying's still book (pages + text), drawing it first if it is stale.</summary>
        private void DrawStill(Graphics g, RectangleF r, Saying say)
        {
            EnsureStill(r, say);
            // an explicit pixel rectangle: DrawImageUnscaled would rescale by the bitmap's DPI
            var state = g.Save();
            g.PixelOffsetMode = PixelOffsetMode.Half;
            g.InterpolationMode = InterpolationMode.NearestNeighbor;
            g.DrawImage(say.Still, say.StillBounds, 0, 0, say.StillBounds.Width, say.StillBounds.Height, GraphicsUnit.Pixel);
            g.Restore(state);
        }

        private void EnsureStill(RectangleF r, Saying say)
        {
            if (say.Still != null && say.StillRect == r) return;
            say.Still?.Dispose();
            var b = Bounds(r);
            say.Still = new Bitmap(Math.Max(1, b.Width), Math.Max(1, b.Height), System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
            using (var bg = Graphics.FromImage(say.Still))
            {
                bg.Clear(Color.Transparent);
                bg.TranslateTransform(-b.X, -b.Y);
                bg.SmoothingMode = SmoothingMode.AntiAlias;
                using (var left = PagePath(r, true)) Fill(bg, left, LeftA, LeftB, 45f, 255);
                using (var right = PagePath(r, false)) Fill(bg, right, RightA, RightB, 45f, 255);
                DrawText(bg, r, say, 1, 1);
            }
            say.StillBounds = b; say.StillRect = r;
        }

        /// <summary>Lays out the next saying and draws its still book ahead of the turn (~8 ms), so the frame where
        /// the turning sheet passes the spine has no such work. Called on every tick; it works
        /// once per round, early in the sheen, never during the turn. Until the turn there are then two still
        /// bitmaps (the current and the next).</summary>
        public void PrepareNext(RectangleF r)
        {
            if (_lastMs - _roundStart >= HoldMs) return;   // never during the turn: the sheen part of the round only
            LayOutNext();
            EnsureStill(r, _next);
        }

        /// <summary>Lays out another random saying as the next one, never the same twice in a row.</summary>
        private void LayOutNext()
        {
            if (_next != null) return;
            int next = Rng.Next(Quotes.Length - 1);
            _quoteIx = next >= _quoteIx ? next + 1 : next;
            _next = Layout(Quotes[_quoteIx]);
        }

        private bool _nextLaid;

        private void NextSaying()
        {
            LayOutNext();
            _cur.Dispose();   // the previous saying's bitmap and outlines go as the next one takes over
            _cur = _next; _next = null;
        }

        /// <summary>A page turn's pace: starts slowly, lands softly (no speed at either end).</summary>
        private static float TurnEase(float p) => p * p * p * (p * (6 * p - 15) + 10);

        /// <summary>The left page turns over onto the right (the way a Hebrew book is read on). <paramref name="sx"/>
        /// is its width (1 on the left .. -1 on the right); <paramref name="land"/> 0..1 settles it into the right page.</summary>
        private static void DrawTurn(Graphics g, RectangleF r, float sx, float land)
        {
            float spine = r.X + r.Width / 2, s = r.Width / 640f;
            var state = g.Save();
            g.TranslateTransform(spine, 0);
            g.ScaleTransform(Math.Abs(sx) < 0.001f ? 0.001f : sx, 1);
            g.TranslateTransform(-spine, 0);
            using (var sheet = PagePath(r, true))
            {
                float sh = 1 - land;
                if (sh > 0)
                    using (var shadow = (GraphicsPath)sheet.Clone())
                    using (var m = new Matrix())
                    {
                        m.Translate(0, 8 * s * sh);
                        shadow.Transform(m);
                        using (var sb = new SolidBrush(Color.FromArgb((int)(0.25 * 255 * sh), 50, 20, 120))) g.FillPath(sb, shadow);
                    }
                if (sx > 0) Fill(g, sheet, TurnFrontA, TurnFrontB, 135f, 255);
                // the back, mirrored: 135 degrees here is the right page's own 45 once flipped over
                else Fill(g, sheet, Mix(TurnBackA, RightA, land), Mix(TurnBackB, RightB, land), 135f, 255);
                if (sh > 0)
                    using (var pen = new Pen(Color.FromArgb((int)(0.35 * 255 * sh), 60, 20, 140), Math.Max(1f, 4 * s))) g.DrawPath(pen, sheet);
            }
            g.Restore(state);
        }

        private static Color Mix(Color a, Color b, float k) => Color.FromArgb(
            (int)Math.Round(a.R + (b.R - a.R) * k), (int)Math.Round(a.G + (b.G - a.G) * k), (int)Math.Round(a.B + (b.B - a.B) * k));

        /// <summary>Both pages as one clip region (rebuilt only when the book's rectangle changes).</summary>
        private Region PageClip(RectangleF r)
        {
            if (_clip == null || _clipRect != r)
            {
                _clip?.Dispose();
                using (var lp = PagePath(r, true))
                using (var rp = PagePath(r, false))
                {
                    _clip = new Region(lp); _clip.Union(rp);
                }
                _clipRect = r;
            }
            return _clip;
        }

        // A faint sheen runs once across the pages, right to left, after the splash opens and after each page turn.

        private void DrawGlint(Graphics g, RectangleF r, double ms)
        {
            double p = (ms - _roundStart) / GlintRunMs;   // the sheen opens each round: at launch and as each turn lands
            if (p <= 0 || p >= 1) return;
            float e = (float)(p * p * (3 - 2 * p));
            float bw = r.Width * 0.28f;
            float cx = r.Right + bw - (r.Width + 2 * bw) * e;   // centre of the band, moving right to left
            var band = new RectangleF(cx - bw / 2, r.Y, bw, r.Height);
            var state = g.Save();
            g.SetClip(PageClip(r), CombineMode.Intersect);
            using (var br = new LinearGradientBrush(band, Color.Transparent, Color.Transparent, 0f))
            {
                var blend = new ColorBlend
                {
                    Colors = new[] { Color.FromArgb(0, 255, 255, 255), Color.FromArgb(38, 255, 255, 255), Color.FromArgb(0, 255, 255, 255) },
                    Positions = new[] { 0f, 0.5f, 1f }
                };
                br.InterpolationColors = blend;
                g.FillRectangle(br, band);
            }
            g.Restore(state);
        }

        private void DrawText(Graphics g, RectangleF r, Saying say, float fadeL, float fadeR)
        {
            var ff = _font.FontFamily;
            float ascent = _font.Size * ff.GetCellAscent(_font.Style) / ff.GetEmHeight(_font.Style);
            g.TextRenderingHint = TextRenderingHint.AntiAlias;
            var sf = _sf;

            var outer = g.Save();
            g.SetClip(PageClip(r), CombineMode.Intersect);   // ink stays on the paper
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            if (say.ShapesRect != r) { say.DropShapes(); say.ShapesRect = r; }
            if (say.Shapes == null) say.Shapes = new GraphicsPath[say.Glyphs.Count];
            var brushes = new SolidBrush[4];   // one per ink: right/left page, saying/source
            int ix = -1;
            foreach (var gl in say.Glyphs)
            {
                ix++;
                float fade = gl.Side > 0 ? fadeR : fadeL;
                if (fade <= 0) continue;
                int bi = (gl.Side > 0 ? 0 : 2) + (gl.Small ? 1 : 0);
                if (brushes[bi] == null)
                {
                    // printed-looking ink: dark violet on the light page, pale on the purple page, part transparent
                    float ink = gl.Small ? .75f : 1f;   // the source is a little fainter
                    brushes[bi] = new SolidBrush(gl.Side > 0 ? Color.FromArgb((int)(255 * .75f * ink * fade), 248, 245, 255)
                                                             : Color.FromArgb((int)(255 * .8f * ink * fade), 55, 30, 130));
                }
                if (say.Shapes[ix] == null)   // built once per saying: the letter laid flat on the page, then bent with it
                {
                    var shape = new GraphicsPath();
                    float cx = gl.Side > 0 ? gl.X : 800 - gl.X;   // the letter's centre, unmirrored
                    float size = gl.Small ? _font.Size * SourceScale : _font.Size;
                    shape.AddString(gl.Ch, _font.FontFamily, (int)_font.Style, size,
                                    new PointF(cx - gl.W / 2, gl.F * PageH - ascent * size / _font.Size), sf);
                    shape.Flatten(null, 0.05f);
                    var pts = shape.PathPoints;
                    for (int i = 0; i < pts.Length; i++)
                    {
                        PointF q = gl.Side > 0 ? OnPage(pts[i].X, pts[i].Y) : OnPage(800 - pts[i].X, pts[i].Y);
                        pts[i] = ToScreen(r, gl.Side > 0 ? q.X : 800 - q.X, q.Y, 1);
                    }
                    var bent = new GraphicsPath(pts, shape.PathTypes, shape.FillMode);
                    shape.Dispose();
                    say.Shapes[ix] = bent;
                }
                g.FillPath(brushes[bi], say.Shapes[ix]);   // a path fill is anti-aliased (a region fill never is)
            }
            foreach (var br in brushes) br?.Dispose();
            g.Restore(outer);
        }

        // The page as printed paper: a flat sheet (x 400 spine .. 700 edge, y 0..PageH) laid onto the
        // curved page. Across the page, x follows the top and bottom edges by their length along the
        // curve, so equal spacing on paper stays equal along the bend; down the page it runs straight
        // from the top edge to the bottom edge. Lines then run with the edges and letters lean with them.
        private const float PageH = 520;
        private static readonly PointF[] TopEdge = SampleEdge(true), BottomEdge = SampleEdge(false);
        private static readonly float[] TopLen = EdgeLengths(TopEdge), BottomLen = EdgeLengths(BottomEdge);

        private static PointF[] SampleEdge(bool top)
        {
            var p = new PointF[301];
            for (int i = 0; i <= 300; i++) p[i] = new PointF(400 + i, EdgeY(400 + i, top));
            return p;
        }

        private static float[] EdgeLengths(PointF[] p)
        {
            var l = new float[p.Length];
            for (int i = 1; i < p.Length; i++)
                l[i] = l[i - 1] + (float)Math.Sqrt((p[i].X - p[i - 1].X) * (p[i].X - p[i - 1].X) + (p[i].Y - p[i - 1].Y) * (p[i].Y - p[i - 1].Y));
            return l;
        }

        private static PointF AlongEdge(PointF[] p, float[] l, float s)
        {
            float d = Math.Max(0, Math.Min(1, s)) * l[l.Length - 1];
            int i = Array.BinarySearch(l, d);
            if (i < 0) i = ~i;
            i = Math.Max(1, Math.Min(l.Length - 1, i));
            float t = (d - l[i - 1]) / Math.Max(1e-4f, l[i] - l[i - 1]);
            return new PointF(p[i - 1].X + (p[i].X - p[i - 1].X) * t, p[i - 1].Y + (p[i].Y - p[i - 1].Y) * t);
        }

        private static PointF OnPage(float x, float y)
        {
            float s = (x - 400) / 300f, v = y / PageH;
            PointF a = AlongEdge(TopEdge, TopLen, s), b = AlongEdge(BottomEdge, BottomLen, s);
            // How far each edge bows away from the straight line between its own ends. A straight fade from
            // the top bow to the bottom one leaves the middle lines nearly flat; a real page keeps its bend
            // through every line, so the top edge's bow gives way to the bottom's only near the bottom.
            float ca = TopEdge[0].Y + (TopEdge[TopEdge.Length - 1].Y - TopEdge[0].Y) * s;
            float cb = BottomEdge[0].Y + (BottomEdge[BottomEdge.Length - 1].Y - BottomEdge[0].Y) * s;
            float w = v * v;
            float py = ca + (cb - ca) * v + (a.Y - ca) * (1 - w) + (b.Y - cb) * w;
            return new PointF(a.X + (b.X - a.X) * v, py);
        }

        public void Dispose() { _font.Dispose(); _cur?.Dispose(); _next?.Dispose(); _clip?.Dispose(); _sf.Dispose(); }
    }
}
