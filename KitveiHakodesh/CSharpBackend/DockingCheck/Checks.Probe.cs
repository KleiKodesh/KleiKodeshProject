using System;
using System.Drawing;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using WinSnap;

namespace DockingCheck
{
    // Windows 10's shell call SnapToLocation(view, location, flags, RECT*): WinSnap uses location 0 and 1
    // (left, right). What the other locations, flags and a given rectangle do is undocumented: tried here,
    // each on a window of its own, and only reported.
    internal sealed partial class Checks
    {
        private void Probe()
        {
            for (int location = -1; location <= 12; location++) Try(location, 2, Rectangle.Empty);
            var uneven = Rectangle.FromLTRB(_work.Left + _work.Width * 2 / 5, _work.Top, _work.Right, _work.Bottom);
            var quarter = new Rectangle(_work.Left + _work.Width / 2, _work.Top, _work.Width / 2, _work.Height / 2);
            foreach (int flags in new[] { 0, 1, 2, 3, 4, 6, 8, 16 })
            {
                Try(1, flags, uneven);
                Try(1, flags, quarter);
            }
            // Snapped right, then given another size by code: does it stay snapped?
            Form moved = OpenPlain(Share(0.2, 0.2, 0.6, 0.7));
            Wait(500);
            UI(() => Call(moved.Handle, 1, 2, Rectangle.Empty, out _));
            Wait(1000);
            string before = Place(moved);
            Rectangle outer = UI(() => moved.Bounds);
            int cut = _work.Width / 10;
            Win.SetWindowPos(H(moved), IntPtr.Zero, outer.Left - cut, outer.Top, outer.Width + cut, outer.Height, 0x14);
            Wait(700);
            Report.Note("probe resized by code: " + before + " -> " + Place(moved));
            CloseAll();
        }

        private void Try(int location, int flags, Rectangle given)
        {
            Form form = OpenPlain(Share(0.2, 0.2, 0.6, 0.7));
            Wait(400);
            string result;
            Rectangle back = given;
            try { result = UI(() => Call(form.Handle, location, flags, given, out back)); }
            catch (Exception ex) { result = (ex.InnerException ?? ex).Message; }
            Wait(900);
            Report.Note("probe location " + location + " flags " + flags + " given " + (given.IsEmpty ? "-" : Text(given))
                + ": " + result + ", rect " + Text(back) + ", window " + Place(form));
            CloseSnapAssist();
            CloseAll();
            Wait(200);
        }

        private static unsafe string Call(IntPtr hwnd, int location, int flags, Rectangle given, out Rectangle back)
        {
            back = given;
            var proxies = new object[] { IntPtr.Zero, IntPtr.Zero };
            int ready = (int)typeof(Shell).GetMethod("HalvesProxies", BindingFlags.NonPublic | BindingFlags.Static).Invoke(null, proxies);
            if (ready <= 0) return "no route (" + ready + ")";
            IntPtr service = (IntPtr)proxies[0], views = (IntPtr)proxies[1], view;
            int hr = ((delegate* unmanaged[Stdcall]<IntPtr, IntPtr, IntPtr*, int>)Native.Slot(views, 6))(views, hwnd, &view);
            if (hr < 0 || view == IntPtr.Zero) return "no view 0x" + hr.ToString("X8");
            var rect = new WsRect(given.Left, given.Top, given.Right, given.Bottom);
            hr = ((delegate* unmanaged[Stdcall]<IntPtr, IntPtr, int, int, WsRect*, int>)Native.Slot(service, 3))(service, view, location, flags, &rect);
            Native.Release(view);
            back = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
            return "0x" + hr.ToString("X8");
        }
    }
}
