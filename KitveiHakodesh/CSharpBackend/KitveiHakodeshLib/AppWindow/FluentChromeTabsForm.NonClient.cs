using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace KitveiHakodeshLib.AppWindow
{
    /// <summary>Non-client handling: reclaiming the caption area, hit testing, and the drawn caption buttons.</summary>
    public partial class FluentChromeTabsForm
    {
        private int _hotCaptionButton;
        private int _pressedCaptionButton;

        // Per-window DPI, not GetSystemMetrics: that answers for the thread's DPI context
        // (system DPI for a system-aware or mixed-mode host such as Word), so on a monitor
        // with another scale the maximized inset and top resize band came out wrong.
        // Asked live rather than via EffectiveDpi: WM_NCCALCSIZE runs mid DPI change,
        // before the cached value is reset.
        private int ResizeBorderHeight()
        {
            if (IsHandleCreated)
            {
                try
                {
                    uint dpi = NativeMethods.GetDpiForWindow(Handle);
                    if (dpi > 0)
                    {
                        return NativeMethods.GetSystemMetricsForDpi(NativeMethods.SM_CYSIZEFRAME, dpi)
                            + NativeMethods.GetSystemMetricsForDpi(NativeMethods.SM_CXPADDEDBORDER, dpi);
                    }
                }
                catch (EntryPointNotFoundException)
                {
                    // Pre-1607 Windows 10 - fall through to the thread-DPI metrics
                }
            }

            return NativeMethods.GetSystemMetrics(NativeMethods.SM_CYSIZEFRAME) + NativeMethods.GetSystemMetrics(NativeMethods.SM_CXPADDEDBORDER);
        }

        protected override void WndProc(ref Message m)
        {
            // Screen docking (optional, ScreenDocking.Attach) sees the move, size and order messages.
            if (ScreenDockingAttached) ScreenDocking.BeforeWindowMessage(this, ref m);
            WndProcCore(ref m);
            if (ScreenDockingAttached) ScreenDocking.AfterWindowMessage(this, ref m);
        }

        /// <summary>Set by ScreenDocking.Attach: this window takes part in screen docking.</summary>
        internal bool ScreenDockingAttached { get; set; }

        private const int WM_WINDOWPOSCHANGED = 0x0047;

        // Handling WM_WINDOWPOSCHANGED: Windows has just placed the window.
        private bool _placedByWindows;
        // The client size when last neither minimized nor maximized: what WinForms remembers too.
        private Size _normalClientSize;

        /// <summary>
        /// A window back from minimized or maximized is where Windows put it. WinForms then places it again
        /// from the client size it remembers, adding a standard title bar this window does not have: a title
        /// bar taller, and no longer snapped. That one call is left out; bounds our own code set meanwhile
        /// are another size and go through.
        /// </summary>
        protected override void SetBoundsCore(int x, int y, int width, int height, BoundsSpecified specified)
        {
            if (_placedByWindows && !_normalClientSize.IsEmpty && new Size(width, height) == SizeFromClientSize(_normalClientSize)) return;
            base.SetBoundsCore(x, y, width, height, specified);
        }

        private void WndProcCore(ref Message m)
        {
            if (m.Msg == NativeMethods.WM_SIZE) BeginInvoke(new Action(UpdateContentRegions));

            if (m.Msg == WM_WINDOWPOSCHANGED)
            {
                bool outer = _placedByWindows;
                _placedByWindows = true;
                try { base.WndProc(ref m); }
                finally { _placedByWindows = outer; }
                if (IsHandleCreated && !NativeMethods.IsIconic(Handle) && !NativeMethods.IsZoomed(Handle)
                    && NativeMethods.GetClientRect(Handle, out NativeMethods.RECT client))
                    _normalClientSize = new Size(client.right, client.bottom);
                return;
            }

            switch (m.Msg)
            {
                case NativeMethods.WM_DPICHANGED:
                {
                    // WinForms on .NET Framework raises OnDpiChanged only in its PerMonitorV2
                    // app.config mode. A host without it (Word's add-in thread, the main app)
                    // still gets WM_DPICHANGED when the window is per-monitor aware, so the
                    // window kept the old monitor's metrics after a drag. Handle it here.
                    base.WndProc(ref m);

                    NativeMethods.RECT suggested = (NativeMethods.RECT) Marshal.PtrToStructure(m.LParam, typeof(NativeMethods.RECT));
                    Rectangle target = Rectangle.FromLTRB(suggested.left, suggested.top, suggested.right, suggested.bottom);
                    if (Bounds != target && WindowState == FormWindowState.Normal)
                    {
                        NativeMethods.SetWindowPos(Handle, IntPtr.Zero, target.X, target.Y, target.Width, target.Height,
                            NativeMethods.SWP_NOZORDER | NativeMethods.SWP_NOACTIVATE);
                    }

                    _effectiveDpi = 0;
                    Invalidate();
                    return;
                }

                case NativeMethods.WM_NCCALCSIZE:
                    if (m.WParam != IntPtr.Zero)
                    {
                        // Let the default handler compute the standard frame, then push the top edge
                        // back up so the caption becomes client space. Left/right/bottom resize borders
                        // stay untouched. When maximized the frame hangs off the monitor edge, so the
                        // resize border height goes back on top.
                        NativeMethods.NCCALCSIZE_PARAMS parameters =
                            (NativeMethods.NCCALCSIZE_PARAMS) Marshal.PtrToStructure(m.LParam, typeof(NativeMethods.NCCALCSIZE_PARAMS));
                        int originalTop = parameters.rgrc0.top;

                        base.WndProc(ref m);

                        // The maximized top inset compensates for the resize frame hanging off the
                        // monitor edge — a borderless window (fullscreen mode) has no frame and sits
                        // flush with the screen, so adding it there leaves a dead black band on top.
                        bool maximizedWithFrame = NativeMethods.IsZoomed(Handle) && FormBorderStyle != FormBorderStyle.None;

                        parameters = (NativeMethods.NCCALCSIZE_PARAMS) Marshal.PtrToStructure(m.LParam, typeof(NativeMethods.NCCALCSIZE_PARAMS));
                        parameters.rgrc0.top = originalTop + (maximizedWithFrame ? ResizeBorderHeight() : 0);
                        Marshal.StructureToPtr(parameters, m.LParam, false);

                        m.Result = IntPtr.Zero;
                        return;
                    }

                    break;

                case NativeMethods.WM_NCHITTEST:
                {
                    base.WndProc(ref m);

                    if ((int) m.Result == NativeMethods.HTCLIENT)
                    {
                        Point p = PointToClient(ScreenPointFromLParam(m.LParam));

                        if (!NativeMethods.IsZoomed(Handle) && p.Y < (StripVisible ? TopResizeBandPx : ResizeBorderHeight()))
                        {
                            m.Result = new IntPtr(NativeMethods.HTTOP);
                        }
                        else if (StripVisible && p.Y < CaptionButtonHeightPx)
                        {
                            if (CaptionButtonRect(NativeMethods.HTCLOSE).Contains(p))
                            {
                                m.Result = new IntPtr(NativeMethods.HTCLOSE);
                            }
                            else if (CaptionButtonRect(NativeMethods.HTMAXBUTTON).Contains(p))
                            {
                                // Returning HTMAXBUTTON is what makes the Windows 11 snap-layouts flyout appear
                                m.Result = new IntPtr(NativeMethods.HTMAXBUTTON);
                            }
                            else if (CaptionButtonRect(NativeMethods.HTMINBUTTON).Contains(p))
                            {
                                m.Result = new IntPtr(NativeMethods.HTMINBUTTON);
                            }
                            else if (CaptionButtonRect(NativeMethods.HTHELP).Contains(p))
                            {
                                // Docked: the "more" toggle stands where maximize was, so Windows 11 must see it as
                                // the maximize button (Snap Layouts flyout on hover, Win+Z). WM_NC* messages map it back.
                                m.Result = new IntPtr(_compactCaption ? NativeMethods.HTMAXBUTTON : NativeMethods.HTHELP);
                            }
                        }
                    }

                    return;
                }

                case NativeMethods.WM_NCMOUSEMOVE:
                {
                    int hit = CaptionButtonFromNcHit((int) m.WParam);
                    bool overButton = hit == NativeMethods.HTMINBUTTON || hit == NativeMethods.HTMAXBUTTON || hit == NativeMethods.HTCLOSE || hit == NativeMethods.HTHELP;

                    SetHotCaptionButton(overButton ? hit : 0);

                    if (overButton)
                    {
                        // Our own (localizable) tooltip in place of Windows' OS-language one.
                        // Key by hit-code so moving within one button doesn't re-show.
                        ShowStripToolTip(hit, CaptionButtonToolTip(hit), CaptionButtonRect(hit));

                        // Ask for WM_NCMOUSELEAVE so hover state clears when the cursor leaves the window
                        NativeMethods.TRACKMOUSEEVENT tme = new NativeMethods.TRACKMOUSEEVENT
                        {
                            cbSize = (uint) Marshal.SizeOf(typeof(NativeMethods.TRACKMOUSEEVENT)),
                            dwFlags = NativeMethods.TME_LEAVE | NativeMethods.TME_NONCLIENT,
                            hwndTrack = Handle
                        };
                        NativeMethods.TrackMouseEvent(ref tme);
                    }
                    else
                    {
                        ShowStripToolTip(null, null, Rectangle.Empty);
                    }

                    break;
                }

                case NativeMethods.WM_NCMOUSELEAVE:
                    SetHotCaptionButton(0);
                    ShowStripToolTip(null, null, Rectangle.Empty);

                    if (_pressedCaptionButton != 0)
                    {
                        _pressedCaptionButton = 0;
                        InvalidateCaptionRow();
                    }

                    break;

                case NativeMethods.WM_NCLBUTTONDOWN:
                case NativeMethods.WM_NCLBUTTONDBLCLK:   // the second click of a quick double click: a press too, never DefWindowProc's maximize
                {
                    int hit = CaptionButtonFromNcHit((int) m.WParam);

                    if (hit == NativeMethods.HTMINBUTTON || hit == NativeMethods.HTMAXBUTTON || hit == NativeMethods.HTCLOSE || hit == NativeMethods.HTHELP)
                    {
                        // Handled here so DefWindowProc doesn't paint classic-theme buttons over the strip
                        _pressedCaptionButton = hit;
                        InvalidateCaptionRow();
                        m.Result = IntPtr.Zero;
                        return;
                    }

                    break;
                }

                case NativeMethods.WM_NCLBUTTONUP:
                {
                    int hit = CaptionButtonFromNcHit((int) m.WParam);

                    if (_pressedCaptionButton != 0)
                    {
                        bool clicked = hit == _pressedCaptionButton;
                        _pressedCaptionButton = 0;
                        InvalidateCaptionRow();

                        if (clicked)
                        {
                            switch (hit)
                            {
                                case NativeMethods.HTCLOSE:
                                    Close();
                                    break;

                                case NativeMethods.HTMINBUTTON:
                                    WindowState = FormWindowState.Minimized;
                                    break;

                                case NativeMethods.HTHELP:
                                    if (_compactCaption) ShowCaptionMenu();
                                    else RequestFullscreenToggle();
                                    break;

                                case NativeMethods.HTMAXBUTTON:
                                    WindowState = NativeMethods.IsZoomed(Handle) ? FormWindowState.Normal : FormWindowState.Maximized;
                                    break;
                            }
                        }

                        m.Result = IntPtr.Zero;
                        return;
                    }

                    break;
                }

                case NativeMethods.WM_NCRBUTTONUP:
                    if ((int) m.WParam == NativeMethods.HTCAPTION)
                    {
                        ShowSystemMenu(ScreenPointFromLParam(m.LParam));
                        m.Result = IntPtr.Zero;
                        return;
                    }

                    break;

            }

            base.WndProc(ref m);
        }

        /// <summary>
        /// The caption button a WM_NC* hit code means: when docked, HTMAXBUTTON is the "more" toggle
        /// (HTHELP internally), reported as maximize only so Windows shows its Snap Layouts flyout.
        /// </summary>
        private int CaptionButtonFromNcHit(int hit)
        {
            return _compactCaption && hit == NativeMethods.HTMAXBUTTON ? NativeMethods.HTHELP : hit;
        }

        private static Point ScreenPointFromLParam(IntPtr lParam)
        {
            long value = lParam.ToInt64();
            return new Point((short) (value & 0xFFFF), (short) ((value >> 16) & 0xFFFF));
        }

        private void ShowSystemMenu(Point screen)
        {
            IntPtr menu = NativeMethods.GetSystemMenu(Handle, false);
            int command = NativeMethods.TrackPopupMenuEx(menu, NativeMethods.TPM_RETURNCMD, screen.X, screen.Y, Handle, IntPtr.Zero);

            if (command != 0)
            {
                NativeMethods.SendMessage(Handle, NativeMethods.WM_SYSCOMMAND, new IntPtr(command), IntPtr.Zero);
            }
        }

        private void SetHotCaptionButton(int htCode)
        {
            if (_hotCaptionButton != htCode)
            {
                _hotCaptionButton = htCode;
                InvalidateCaptionRow();
            }
        }
    }
}
