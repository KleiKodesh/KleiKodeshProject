using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace KitveiHakodeshLib.AppWindow
{
    /// <summary>One row in the window menu (<see cref="TabListDropDown" />).</summary>
    public class TabListItem
    {
        public TabListItem(string text, bool active, Action activate)
        {
            Text = text ?? string.Empty;
            Active = active;
            Activate = activate;
        }

        /// <summary>Display text.</summary>
        public string Text { get; }

        /// <summary>Whether this row represents the currently selected tab (gets the accent indicator).</summary>
        public bool Active { get; }

        /// <summary>Invoked when the row is clicked, right after the dropdown closes.</summary>
        public Action Activate { get; }
    }

    /// <summary>A headed group of rows in the window menu.</summary>
    public class TabListSection
    {
        public TabListSection(string header)
        {
            Header = header ?? string.Empty;
        }

        public string Header { get; }

        public List<TabListItem> Items { get; } = new List<TabListItem>();
    }

    /// <summary>
    /// The window's own popup menu (the compact caption's "more" menu): rows in headed sections,
    /// owner-drawn from the window palette with manual RTL layout. Keyboard: Up/Down/Home/End
    /// move the focus row, Enter activates, Esc closes. An owned borderless form, so a click or
    /// tap outside dismisses it (via Deactivate); a finger drag pans an overflowing list.
    /// </summary>
    internal sealed class TabListDropDown : Form
    {
        private const int RowKindHeader = 0;
        private const int RowKindItem = 1;
        private const int RowKindSeparator = 2;

        private const int CS_DROPSHADOW = 0x00020000;

        private struct Row
        {
            public int Kind;
            public string Text;
            public TabListItem Item;
        }

        private readonly FluentChromeTabsForm _ownerForm;
        private readonly List<Row> _rows = new List<Row>();
        private readonly Palette _palette;
        private readonly bool _rtl;
        private readonly float _scale;
        private ThemedToolTip _toolTip;
        private Timer _toolTipDelay;
        private Action _pendingTip;
        private Font _headerFont;
        private int _hoverRow = -1;
        private int _focusRow = -1;
        private int _scrollY;
        private string _toolTipShownFor;

        // Touch panning: a finger press on an overflowing list arms a pan; once it moves
        // past the jitter threshold the list follows the finger and the release is not a tap.
        private bool _panEligible;
        private bool _panning;
        private int _panStartY;
        private int _panStartScroll;

        public TabListDropDown(FluentChromeTabsForm owner, List<TabListSection> sections)
        {
            _ownerForm = owner;
            _palette = owner.CurrentPalette;
            _rtl = owner.RightToLeft == RightToLeft.Yes;
            _scale = owner.EffectiveDpi / 96f;

            SetStyle(
                ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.ResizeRedraw,
                true);

            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            Font = owner.Font;
            _headerFont = new Font(owner.Font.FontFamily, owner.Font.Size * 0.85f);
            BackColor = _palette.TabActive;

            bool first = true;

            foreach (TabListSection section in sections)
            {
                if (section.Items.Count == 0)
                {
                    continue;
                }

                if (!first)
                {
                    _rows.Add(new Row { Kind = RowKindSeparator });
                }

                first = false;

                if (!string.IsNullOrEmpty(section.Header))
                {
                    _rows.Add(new Row { Kind = RowKindHeader, Text = section.Header });
                }

                foreach (TabListItem item in section.Items)
                {
                    _rows.Add(new Row { Kind = RowKindItem, Text = item.Text, Item = item });

                    if (item.Active && _focusRow < 0)
                    {
                        _focusRow = _rows.Count - 1;
                    }
                }
            }

            ClientSize = MeasureContent();

            if (_focusRow >= 0)
            {
                EnsureRowVisible(_focusRow);
            }
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ClassStyle |= CS_DROPSHADOW;
                return cp;
            }
        }

        protected override void WndProc(ref Message m)
        {
            // Touch presses must arrive immediately as promoted mouse messages so a finger
            // can pan the list live and taps land without the press-and-hold delay; nothing
            // in the popup uses the press-and-hold right-click gesture.
            if (m.Msg == NativeMethods.WM_TABLET_QUERYSYSTEMGESTURESTATUS)
            {
                m.Result = new IntPtr(NativeMethods.TABLET_DISABLE_PRESSANDHOLD | NativeMethods.TABLET_DISABLE_FLICKS);
                return;
            }

            base.WndProc(ref m);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);

            // Windows 11 rounded popup corners; harmless no-op on Windows 10
            int preference = NativeMethods.DWMWCP_ROUNDSMALL;
            NativeMethods.DwmSetWindowAttribute(Handle, NativeMethods.DWMWA_WINDOW_CORNER_PREFERENCE, ref preference, sizeof(int));
        }

        // Click/tap-outside dismissal: interacting with anything else (including the owner
        // window) deactivates the popup, which closes it.
        protected override void OnDeactivate(EventArgs e)
        {
            base.OnDeactivate(e);
            Close();
        }

        // ── Keyboard navigation ─────────────────────────────────────────────────────

        protected override bool ProcessDialogKey(Keys keyData)
        {
            switch (keyData)
            {
                case Keys.Escape:
                    Close();
                    return true;

                case Keys.Down:
                    MoveFocus(1);
                    return true;

                case Keys.Up:
                    MoveFocus(-1);
                    return true;

                case Keys.Home:
                    FocusEdge(first: true);
                    return true;

                case Keys.End:
                    FocusEdge(first: false);
                    return true;

                case Keys.Enter:
                case Keys.Space:
                    if (IsFocusRowActivatable)
                    {
                        ActivateRow(_focusRow);
                    }

                    return true;
            }

            return base.ProcessDialogKey(keyData);
        }

        /// <summary>Moves the focus row to the next/previous item row, wrapping around.</summary>
        private void MoveFocus(int direction)
        {
            if (_rows.Count == 0)
            {
                return;
            }

            int start = _focusRow >= 0 ? _focusRow : (direction > 0 ? -1 : _rows.Count);

            for (int step = 1; step <= _rows.Count; step++)
            {
                int i = ((start + direction * step) % _rows.Count + _rows.Count) % _rows.Count;

                if (_rows[i].Kind == RowKindItem)
                {
                    SetFocusRow(i);
                    return;
                }
            }
        }

        private void FocusEdge(bool first)
        {
            for (int step = 0; step < _rows.Count; step++)
            {
                int i = first ? step : _rows.Count - 1 - step;

                if (_rows[i].Kind == RowKindItem)
                {
                    SetFocusRow(i);
                    return;
                }
            }
        }

        private void SetFocusRow(int index)
        {
            _focusRow = index;
            EnsureRowVisible(index);
            Invalidate();
        }

        // ── Layout ──────────────────────────────────────────────────────────────────

        private int S(int logical)
        {
            return (int) Math.Round(logical * _scale);
        }

        private int PadX
        {
            get { return S(6); }
        }

        private int PadY
        {
            get { return S(6); }
        }

        private int RowHeight(int kind)
        {
            // Item rows are as tall as the page's tabs (28 px), so touch targets feel the same.
            return kind == RowKindHeader ? S(24) : kind == RowKindSeparator ? S(9) : S(28);
        }

        private int ContentHeight
        {
            get
            {
                int height = PadY * 2;

                foreach (Row row in _rows)
                {
                    height += RowHeight(row.Kind);
                }

                return height;
            }
        }

        private Size MeasureContent()
        {
            int width = S(230);

            foreach (Row row in _rows)
            {
                if (row.Text != null)
                {
                    Font font = row.Kind == RowKindHeader ? _headerFont : Font;
                    width = Math.Max(width, TextRenderer.MeasureText(row.Text, font).Width + S(56));
                }
            }

            // Wide enough for breadcrumb-style list titles (title · path segments);
            // anything longer truncates with the ellipsis + hover tooltip.
            width = Math.Min(width, S(500));
            int height = Math.Min(ContentHeight, Screen.FromControl(_ownerForm).WorkingArea.Height * 3 / 4);

            return new Size(width, height);
        }

        // Row tops (without scroll) computed once, reused by paint and hit-testing. Rows are only
        // ever added while building and removed one at a time, so the row count plus the scale
        // tell when it is stale.
        private int[] _rowTops = new int[0];
        private int _rowTopsCount = -1;
        private int _rowTopsScale;

        private int RowTopUnscrolled(int index)
        {
            int scale = S(1000);
            if (_rowTopsCount != _rows.Count || _rowTopsScale != scale)
            {
                _rowTops = new int[_rows.Count + 1];
                int y = PadY;
                for (int i = 0; i < _rows.Count; i++)
                {
                    _rowTops[i] = y;
                    y += RowHeight(_rows[i].Kind);
                }

                _rowTops[_rows.Count] = y;
                _rowTopsCount = _rows.Count;
                _rowTopsScale = scale;
            }

            return _rowTops[index];
        }

        private Rectangle RowRect(int index)
        {
            int y = RowTopUnscrolled(index) - _scrollY;

            return new Rectangle(PadX, y, ClientSize.Width - PadX * 2, RowHeight(_rows[index].Kind));
        }

        private int HitRow(Point p)
        {
            for (int i = 0; i < _rows.Count; i++)
            {
                if (_rows[i].Kind == RowKindItem && RowRect(i).Contains(p))
                {
                    return i;
                }
            }

            return -1;
        }

        // ── Scrolling ───────────────────────────────────────────────────────────────

        private int MaxScroll
        {
            get { return Math.Max(0, ContentHeight - ClientSize.Height); }
        }

        private void ScrollTo(int y)
        {
            int clamped = Math.Max(0, Math.Min(y, MaxScroll));

            if (clamped != _scrollY)
            {
                _scrollY = clamped;
                Invalidate();
            }
        }

        private void EnsureRowVisible(int index)
        {
            Rectangle rect = RowRect(index);

            if (rect.Top < PadY)
            {
                ScrollTo(_scrollY + rect.Top - PadY);
            }
            else if (rect.Bottom > ClientSize.Height - PadY)
            {
                ScrollTo(_scrollY + rect.Bottom - (ClientSize.Height - PadY));
            }
        }

        protected override void OnMouseWheel(MouseEventArgs e)
        {
            base.OnMouseWheel(e);
            ScrollTo(_scrollY - Math.Sign(e.Delta) * RowHeight(RowKindItem) * 2);
            OnMouseMove(e);
        }

        // ── Painting ────────────────────────────────────────────────────────────────

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);

            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;

            using (SolidBrush bg = new SolidBrush(_palette.TabActive))
            {
                g.FillRectangle(bg, ClientRectangle);
            }

            TextFormatFlags flags =
                TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix |
                (_rtl ? TextFormatFlags.Right | TextFormatFlags.RightToLeft : TextFormatFlags.Left);

            for (int i = 0; i < _rows.Count; i++)
            {
                Row row = _rows[i];
                Rectangle rect = RowRect(i);

                if (rect.Bottom < 0 || rect.Top > ClientSize.Height)
                {
                    continue;
                }

                if (row.Kind == RowKindSeparator)
                {
                    using (Pen pen = new Pen(_palette.Separator))
                    {
                        int y = rect.Top + rect.Height / 2;
                        g.DrawLine(pen, rect.Left + S(4), y, rect.Right - S(4), y);
                    }

                    continue;
                }

                if (row.Kind == RowKindHeader)
                {
                    Rectangle headerRect = InsetInline(rect, S(10), S(10));
                    TextRenderer.DrawText(g, row.Text, _headerFont, headerRect, _palette.TextInactive, flags);
                    continue;
                }

                bool hover = i == _hoverRow;
                bool focused = i == _focusRow;
                bool active = row.Item != null && row.Item.Active;

                if (hover || focused || active)
                {
                    double amount = hover || focused ? 0.08 : 0.05;

                    using (SolidBrush brush = new SolidBrush(Palette.Blend(_palette.TabActive, _palette.TextActive, amount)))
                    using (GraphicsPath path = RoundedRect(rect, S(4)))
                    {
                        g.FillPath(brush, path);
                    }
                }

                if (active)
                {
                    // Fluent selection indicator: a small rounded accent pill on the inline-start edge
                    Color accent = _ownerForm.AccentColor ?? _palette.TextActive;
                    int pillH = S(16);
                    int pillW = S(3);
                    int pillX = _rtl ? rect.Right - S(5) - pillW : rect.Left + S(5);
                    Rectangle pill = new Rectangle(pillX, rect.Top + (rect.Height - pillH) / 2, pillW, pillH);

                    using (SolidBrush brush = new SolidBrush(accent))
                    using (GraphicsPath path = RoundedRect(pill, pillW / 2 + 1))
                    {
                        g.FillPath(brush, path);
                    }
                }

                TextRenderer.DrawText(g, row.Text, Font, TextRectFor(i), _palette.TextActive, flags);
            }

            // Hairline border so the popup reads as a surface over same-colored content
            using (Pen pen = new Pen(_palette.TabBorder))
            {
                g.DrawRectangle(pen, 0, 0, ClientSize.Width - 1, ClientSize.Height - 1);
            }
        }

        private Rectangle TextRectFor(Rectangle rowRect)
        {
            return InsetInline(rowRect, S(16), S(12));
        }

        private Rectangle TextRectFor(int row)
        {
            return TextRectFor(RowRect(row));
        }

        /// <summary>Whether <see cref="_focusRow" /> still names an activatable row.</summary>
        private bool IsFocusRowActivatable
        {
            get { return _focusRow >= 0 && _focusRow < _rows.Count && _rows[_focusRow].Kind == RowKindItem; }
        }

        /// <summary>Insets a rectangle by start/end amounts along the reading direction.</summary>
        private Rectangle InsetInline(Rectangle rect, int start, int end)
        {
            return _rtl
                ? Rectangle.FromLTRB(rect.Left + end, rect.Top, rect.Right - start, rect.Bottom)
                : Rectangle.FromLTRB(rect.Left + start, rect.Top, rect.Right - end, rect.Bottom);
        }

        private static GraphicsPath RoundedRect(Rectangle r, int radius)
        {
            GraphicsPath path = new GraphicsPath();
            path.AddArc(r.Left, r.Top, radius * 2, radius * 2, 180, 90);
            path.AddArc(r.Right - radius * 2, r.Top, radius * 2, radius * 2, 270, 90);
            path.AddArc(r.Right - radius * 2, r.Bottom - radius * 2, radius * 2, radius * 2, 0, 90);
            path.AddArc(r.Left, r.Bottom - radius * 2, radius * 2, radius * 2, 90, 90);
            path.CloseFigure();
            return path;
        }

        // ── Mouse / touch ───────────────────────────────────────────────────────────

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);

            if (e.Button == MouseButtons.Left)
            {
                // Mouse users keep the wheel; only a finger press arms panning, so a sloppy
                // mouse click can never scroll the list out from under its own release
                _panEligible = NativeMethods.IsPromotedTouchMessage() && MaxScroll > 0;
                _panStartY = e.Y;
                _panStartScroll = _scrollY;
            }
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);

            if (_panEligible && (_panning || Math.Abs(e.Y - _panStartY) > S(8)))
            {
                if (!_panning)
                {
                    // The finger is panning, not aiming — hover highlight and tooltip come off
                    _panning = true;
                    _hoverRow = -1;
                    UpdateToolTip(-1);
                    Invalidate();
                }

                ScrollTo(_panStartScroll - (e.Y - _panStartY));
                return;
            }

            int row = HitRow(e.Location);

            if (row != _hoverRow)
            {
                _hoverRow = row;
                Cursor = row >= 0 ? Cursors.Hand : Cursors.Default;
                Invalidate();
                UpdateToolTip(row);
            }
        }

        /// <summary>Shows the full title as a tooltip when it is truncated in its row.</summary>
        private void UpdateToolTip(int row)
        {
            string tip = null;

            if (row >= 0)
            {
                string text = _rows[row].Text;

                if (TextRenderer.MeasureText(text, Font).Width > TextRectFor(row).Width)
                {
                    tip = text;
                }
            }

            if (tip != _toolTipShownFor)
            {
                _toolTipShownFor = tip;
                _toolTipDelay?.Stop();

                if (tip != null)
                {
                    if (_toolTip == null || _toolTip.IsDisposed)
                    {
                        _toolTip = new ThemedToolTip(Font, _scale);
                    }

                    Rectangle textRect = TextRectFor(row);
                    Point start = PointToScreen(new Point(_rtl ? textRect.Right : textRect.Left, RowRect(row).Bottom + S(2)));

                    // Natural feel: wait before the first tip; once one is up, switch at once.
                    if (_toolTip.Visible)
                    {
                        _toolTip.ShowText(tip, _palette, _rtl, start.X, start.Y);
                    }
                    else
                    {
                        if (_toolTipDelay == null)
                        {
                            _toolTipDelay = new Timer { Interval = 400 };
                            _toolTipDelay.Tick += (s, e) =>
                            {
                                _toolTipDelay.Stop();
                                _pendingTip?.Invoke();
                            };
                        }

                        _pendingTip = () => _toolTip.ShowText(tip, _palette, _rtl, start.X, start.Y);
                        _toolTipDelay.Start();
                    }
                }
                else
                {
                    _toolTip?.HideTip();
                }
            }
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);

            if (_hoverRow != -1)
            {
                _hoverRow = -1;
                Invalidate();
                UpdateToolTip(-1);
            }
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);

            // Only the left-button up ends the pan — a synthesized non-left up mid-pan
            // must not hand the eventual left-up back to row activation
            if (e.Button != MouseButtons.Left)
            {
                return;
            }

            bool panned = _panning;
            _panning = false;
            _panEligible = false;

            if (panned)
            {
                return;
            }

            int row = HitRow(e.Location);

            if (row >= 0)
            {
                ActivateRow(row);
            }
        }

        private void ActivateRow(int row)
        {
            TabListItem item = _rows[row].Item;

            Close();
            item.Activate?.Invoke();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _toolTip?.Dispose();
                _headerFont?.Dispose();
                _headerFont = null;
            }

            base.Dispose(disposing);
        }
    }
}
