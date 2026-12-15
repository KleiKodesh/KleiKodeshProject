using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Threading;
using System.Windows.Forms;

namespace DockingCheck
{
    /// <summary>The hand on the mouse: runs beside the UI thread, which only runs the windows.</summary>
    internal sealed partial class Checks
    {
        private readonly Control _ui;
        private readonly string _mode;
        private readonly Host _host = new Host();
        private readonly List<Form> _open = new List<Form>(); // the scenario's windows that share edges
        private Rectangle _work, _screen;

        public Checks(Control ui, string mode) { _ui = ui; _mode = mode; }

        private bool Ours => _mode != "control" && _mode != "selfcheck";

        private void UI(Action action) => _ui.Invoke(action);
        private T UI<T>(Func<T> get) => (T)_ui.Invoke(get);
        private static void Wait(int ms) => Thread.Sleep(ms);

        public int Run()
        {
            UI(() => { _screen = Screen.PrimaryScreen.Bounds; _work = Screen.PrimaryScreen.WorkingArea; });
            if (_mode == "selfcheck") return SelfCheck();
            // Without Windows' own snap, as where the mimic is needed: Windows would snap the window itself.
            Win.SnapSetting = _mode != "mimic" && _mode != "snapoff";
            Report.Note("Windows snap setting for this run: " + Win.SnapSetting);
            if (_mode == "guide") Guide();
            else if (_mode == "snapoff") SnapOff();
            else if (_mode == "probe") Probe();
            else
            {
                Snapping();
                if (Ours) { Zones(); NextStart(2); NextStart(3); }
            }
            return 0;
        }

        // ── Scenarios ────────────────────────────────────────────────────────────

        private sealed class StepException : Exception { public StepException(string message) : base(message) { } }

        /// <summary>One scenario with windows of its own; an error ends only this one.</summary>
        private void Scenario(string name, Action body)
        {
            Console.WriteLine("-- " + name);
            try { body(); }
            catch (Exception ex)
            {
                Report.Check(name, false, "stopped: " + (ex is StepException ? ex.Message : ex.ToString()));
                SaveShot("stopped-" + name, _screen, print: false);
            }
            finally
            {
                Win.Release();
                Win.Key(Win.VK_SHIFT, false);
                CloseAll();
                _open.Clear();
                Win.MoveTo(new Point(_work.Left + _work.Width / 2, _work.Bottom - 5));
                Wait(500);
            }
        }

        private void CloseAll() => UI(() =>
        {
            foreach (Form form in Application.OpenForms.Cast<Form>().ToList())
                if (form is TabWindow || form.Tag as string == "plain") form.Close();
        });

        private Rectangle Share(double left, double top, double right, double bottom) => Rectangle.FromLTRB(
            _work.Left + (int)(_work.Width * left), _work.Top + (int)(_work.Height * top),
            _work.Left + (int)(_work.Width * right), _work.Top + (int)(_work.Height * bottom));

        private Form OpenPlain(Rectangle bounds) => UI<Form>(() =>
        {
            var form = new PlainWindow { Text = "plain", Tag = "plain", BackColor = Color.LightBlue, StartPosition = FormStartPosition.Manual, Bounds = bounds };
            form.Show();
            return form;
        });

        private TabWindow OpenTabs(Rectangle bounds, params string[] tabs) => UI(() => _host.Open(bounds, tabs));

        /// <summary>Windows 1..n, free, each lower and to the right of the one before.</summary>
        private List<Form> OpenSet(int count)
        {
            _open.Clear();
            for (int i = 0; i < count; i++)
            {
                Rectangle bounds = Share(0.10 + 0.06 * i, 0.10 + 0.05 * i, 0.57 + 0.06 * i, 0.69 + 0.05 * i);
                _open.Add(Ours ? OpenTabs(bounds, "tab " + (i + 1) + "a", "tab " + (i + 1) + "b") : OpenPlain(bounds));
            }
            Wait(700);
            return _open.ToList();
        }

        private static IntPtr H(Form form) => form.IsDisposed ? IntPtr.Zero : (IntPtr)form.Invoke(new Func<IntPtr>(() => form.Handle));
        private static Rectangle Frame(Form form) => Win.Frame(H(form));

        private static bool Snapped(Form form)
        {
            try { return Win.IsWindowArranged(H(form)); }
            catch (EntryPointNotFoundException) { return Win.HasOtherNormalPlace(H(form)); } // before Windows 10
        }

        private static string Text(Rectangle r) => r.Left + "," + r.Top + "-" + r.Right + "," + r.Bottom;

        private static string Place(Form form)
        {
            if (form.IsDisposed) return "closed";
            IntPtr h = H(form);
            string at = Win.IsIconic(h) ? "minimized" : (Win.IsZoomed(h) ? "MAX " : "") + Text(Win.Frame(h));
            return at + (Snapped(form) ? " A" : "");
        }

        // `free`: a window let go by hand - its size counts, where exactly it was let go does not.
        private static void Row(string step, List<Form> windows, Form free = null)
            => Report.Row(step, string.Join(" ; ", windows.Select(w =>
                w == free ? "size " + Frame(w).Width + "x" + Frame(w).Height + (Snapped(w) ? " A" : "") : Place(w))));

        // ── Hands ────────────────────────────────────────────────────────────────

        private static void Raise(Form form) { Win.Raise(H(form)); Wait(250); }

        /// <summary>A point of the window's title bar that moves it, seen on the screen.</summary>
        private Point Caption(Form form)
        {
            IntPtr h = H(form);
            Rectangle f = Win.Frame(h);
            int y = Math.Max(f.Top, _work.Top) + 16;
            for (int step = 0; step < f.Width / 2 - 20; step += 10)
                foreach (int x in new[] { f.Left + f.Width / 2 + step, f.Left + f.Width / 2 - step })
                {
                    var p = new Point(x, y);
                    if (_screen.Contains(p) && Win.RootAt(p) == h && Win.HitTest(h, p) == Win.HTCAPTION) return p;
                }
            var middle = new Point(f.Left + f.Width / 2, y);
            IntPtr over = Win.RootAt(middle);
            throw new StepException("no place on the title bar to take hold of, frame " + f + "; at " + middle + " is "
                + (over == h ? "the window itself" : Win.Describe(over)) + ", its own hit test there " + Win.HitTest(h, middle));
        }

        private void Grab(Form form)
        {
            Desktop.Clear();
            Raise(form);
            Win.Glide(Caption(form), 8);
            Wait(150);
            Win.Press();
        }

        private static void Drop(Point at)
        {
            Win.Glide(at, 35);
            Wait(500);
            Win.Release();
            Wait(1500);
        }

        // Windows offers the other windows for the place left over: closed, as Escape does.
        private static void CloseSnapAssist()
        {
            for (int i = 0; i < 2; i++)
            {
                string cls = Win.ClassOf(Win.GetForegroundWindow());
                if (cls.IndexOf("Xaml", StringComparison.OrdinalIgnoreCase) < 0 && cls.IndexOf("MultitaskingView", StringComparison.OrdinalIgnoreCase) < 0) return;
                Win.Tap(Win.VK_ESCAPE);
                Wait(700);
            }
        }

        private void Drag(Form form, Point to)
        {
            Grab(form);
            Drop(to);
            CloseSnapAssist();
        }

        // Where a drop snaps. Windows' own: the screen's last pixel. Ours: the band before it, where
        // Windows does nothing yet - so it is our zone that answers.
        private Point SnapPoint(string cell)
        {
            int x = Ours ? (int)(_work.Width * 0.006) : 0, y = _work.Top + _work.Height / 2;
            int cornerX = Ours ? (int)(_work.Width * 0.02) : 0, cornerY = Ours ? (int)(_work.Height * 0.02) : 3;
            switch (cell)
            {
                case "left": return new Point(_work.Left + x, y);
                case "right": return new Point(_work.Right - 1 - x, y);
                case "topright": return new Point(_work.Right - 1 - cornerX, _work.Top + cornerY);
                default: return new Point(_work.Right - 1 - cornerX, _work.Bottom - 1 - cornerY);
            }
        }

        private void SnapTo(Form form, string cell) => Drag(form, SnapPoint(cell));

        /// <summary>Drags an edge of a window (l, r, t, b), held at that share of the screen along it.</summary>
        private void DragEdge(Form form, char side, int by, double along)
        {
            Desktop.Clear();
            foreach (Form other in _open)
                if (other != form && !other.IsDisposed && !Win.IsIconic(H(other))) Raise(other);
            Raise(form);
            IntPtr h = H(form);
            Rectangle f = Win.Frame(h);
            bool vertical = side == 'l' || side == 'r';
            int at = side == 'l' ? f.Left : side == 'r' ? f.Right : side == 't' ? f.Top : f.Bottom;
            int want = side == 'l' ? Win.HTLEFT : side == 'r' ? Win.HTRIGHT : side == 't' ? Win.HTTOP : Win.HTBOTTOM;
            int outward = side == 'l' || side == 't' ? -1 : 1;
            int held = vertical ? _work.Top + (int)(_work.Height * along) : _work.Left + (int)(_work.Width * along);
            Point P(int v) => vertical ? new Point(v, held) : new Point(held, v);
            foreach (int off in new[] { 4, 3, 5, 2, 6, 1, 0, -1, -2, -3 })
            {
                int v = at + outward * off;
                if (Win.RootAt(P(v)) != h || Win.HitTest(h, P(v)) != want) continue;
                Win.Glide(P(v - outward * 60), 6);
                Win.Glide(P(v), 12);
                Wait(900); // Windows shows its own handle between two snapped windows
                Win.Press();
                Win.Glide(P(v + by), 30);
                Wait(300);
                Win.Release();
                Wait(1300);
                return;
            }
            throw new StepException("no grip on edge '" + side + "', frame " + f);
        }

        private static void Command(Form form, int command)
        {
            Win.PostMessage(H(form), 0x112, (IntPtr)command, IntPtr.Zero);
            Wait(1300);
        }

        private void Close(Form form) { UI(form.Close); Wait(1000); }

        // ── Can it run here at all ───────────────────────────────────────────────

        private int SelfCheck()
        {
            try
            {
                string why = WhyNot();
                if (why == null) return 0;
                Report.Skip("CANNOT-RUN", why);
                Console.WriteLine("CANNOT-RUN: " + why);
                SaveShot("cannot-run", _screen, print: true);
                return 2;
            }
            finally
            {
                Win.Release();
                CloseAll();
            }
        }

        private string WhyNot()
        {
            if (Win.FindWindow("Shell_TrayWnd", null) == IntPtr.Zero) return "no taskbar: explorer is not running in this session";
            try
            {
                foreach (Point p in new[] { new Point(200, 200), new Point(_screen.Width - 50, _screen.Height / 2), new Point(321, 123) })
                {
                    Win.MoveTo(p);
                    Wait(50);
                    if (Win.Cursor != p) return "the mouse did not go to " + p + " but to " + Win.Cursor;
                }
            }
            catch (System.ComponentModel.Win32Exception ex) { return ex.Message + " (" + ex.NativeErrorCode + ")"; }
            Report.Check("mouse moves", true, "SendInput");

            Form form = OpenPlain(Share(0.3, 0.2, 0.7, 0.7));
            Wait(700);
            Rectangle before = Frame(form);
            Point from;
            try { from = Caption(form); }
            catch (StepException ex) { return ex.Message; }
            Grab(form);
            Drop(new Point(from.X + 90, from.Y + 70));
            Rectangle after = Frame(form);
            if (after.Left - before.Left != 90 || after.Top - before.Top != 70) return "a title-bar drag by 90,70 took a window from " + before + " to " + after;
            Report.Check("title-bar drag", true, "moved by 90,70");

            Report.Note("Windows snap setting: " + Win.SnapSetting);
            Win.SnapSetting = true; // put back at the end of the run
            Drag(form, new Point(_work.Left, _work.Top + _work.Height / 2));
            if (!Snapped(form)) return "a drag to the screen's left edge did not snap: window at " + Frame(form);
            Report.Check("native edge snap", true, Place(form));
            return null;
        }
    }
}
