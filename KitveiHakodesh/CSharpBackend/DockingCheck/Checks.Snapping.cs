using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;
using KitveiHakodeshLib.AppWindow;

namespace DockingCheck
{
    // A: a pair, and a half with two quarters - the same steps for plain windows and for ours.
    // B: which place a drop means. D: the same with Windows' snap switched off.
    internal sealed partial class Checks
    {
        private void Snapping()
        {
            foreach (int count in new[] { 2, 3 })
            {
                string set = count == 2 ? "pair" : "three", second = count == 2 ? "right" : "topright";
                int tenth = _work.Width / 10;

                List<Form> Snap()
                {
                    List<Form> windows = OpenSet(count);
                    SnapTo(windows[0], "left");
                    SnapTo(windows[1], second);
                    if (count == 3) SnapTo(windows[2], "bottomright");
                    return windows;
                }

                Scenario("A " + set + " edges", () =>
                {
                    List<Form> w = OpenSet(count);
                    Row(set + ": free", w);
                    SnapTo(w[0], "left"); Row(set + ": 1 snapped", w);
                    SnapTo(w[1], second); Row(set + ": 2 snapped", w);
                    if (count == 3) { SnapTo(w[2], "bottomright"); Row(set + ": 3 snapped", w); }
                    DragEdge(w[0], 'r', -tenth, 0.25); Row(set + ": 1's edge -10%", w);
                    DragEdge(w[1], 'l', tenth / 2, 0.25); Row(set + ": 2's edge +5%", w);
                    if (count == 3) { DragEdge(w[1], 'b', _work.Height / 10, 0.8); Row(set + ": quarters' line +10%", w); }
                });
                Scenario("A " + set + " minimize", () =>
                {
                    List<Form> w = Snap();
                    Command(w[1], Win.SC_MINIMIZE); Row(set + ": 2 minimized", w);
                    Command(w[1], Win.SC_RESTORE); Row(set + ": 2 back from minimized", w);
                    Command(w[0], Win.SC_MINIMIZE); Row(set + ": 1 minimized", w);
                    Command(w[0], Win.SC_RESTORE); Row(set + ": 1 back from minimized", w);
                    DragEdge(w[0], 'r', -tenth / 2, 0.25); Row(set + ": edge -5% after minimize", w);
                });
                Scenario("A " + set + " maximize", () =>
                {
                    List<Form> w = Snap();
                    Command(w[1], Win.SC_MAXIMIZE); Row(set + ": 2 maximized", w);
                    Command(w[1], Win.SC_RESTORE); Row(set + ": 2 back from maximized", w);
                    DragEdge(w[0], 'r', -tenth / 2, 0.25); Row(set + ": edge -5% after maximize", w);
                    Drag(w[1], FreePoint); Row(set + ": 2 dragged away after maximize", w, free: w[1]);
                });
                Scenario("A " + set + " close", () =>
                {
                    List<Form> w = Snap();
                    Close(w[1]); Row(set + ": 2 closed", w);
                    if (count == 3) { Close(w[0]); Row(set + ": 1 closed too", w); }
                });
                Scenario("A " + set + " drag away", () =>
                {
                    List<Form> w = Snap();
                    DragEdge(w[0], 'r', -tenth, 0.25);
                    Drag(w[1], FreePoint); Row(set + ": 2 dragged away", w, free: w[1]);
                    SnapTo(w[1], second); Row(set + ": 2 snapped again", w);
                });
            }
        }

        // Low on the left: over window 1, but on no button, edge zone or strip of it.
        private Point FreePoint => new Point(_work.Left + _work.Width / 10, _work.Top + (int)(_work.Height * 0.7));

        // The mark counts only where Windows does the snapping.
        private bool MarkCounts => _mode != "mimic" && _mode != "snapoff" && Win.SnapsByRequest;

        private void CheckPlace(string name, Form form, Rectangle want)
            => Report.Check(name, Frame(form) == want && (!MarkCounts || Snapped(form)), "at " + Place(form) + ", wanted " + Text(want) + (MarkCounts ? " A" : ""));

        private static void CheckUnmoved(string name, Form form, Rectangle before)
            => Report.Check(name, !form.IsDisposed && Frame(form) == before, "at " + Place(form) + ", was " + Text(before));

        private TabWindow OpenTarget() => OpenTabs(Share(0.45, 0.12, 0.97, 0.92), "T1", "T2");
        private TabWindow OpenSource() => OpenTabs(Share(0.03, 0.06, 0.41, 0.6), "S1", "S2");

        // The app quits with its windows snapped, one of them minimized, and starts again.
        private void NextStart(int count)
        {
            string set = count == 2 ? "E pair: " : "E three: ";
            Scenario(set + "next start", () =>
            {
                List<Form> w = OpenSet(count);
                List<Size> sizes = w.ConvertAll(form => UI(() => form.Size));
                SnapTo(w[0], "left");
                SnapTo(w[1], count == 2 ? "right" : "topright");
                if (count == 3) SnapTo(w[2], "bottomright");
                List<Rectangle> frames = w.ConvertAll(Frame);
                Command(w[1], Win.SC_MINIMIZE);
                var left = new List<(Rectangle Snapped, Rectangle Free)>();
                foreach (Form form in w)
                    UI(() =>
                    {
                        bool snapped = ScreenDocking.TryGetSnap(form, out Rectangle at, out Rectangle free);
                        Report.Check(set + "window " + (left.Count + 1) + " is known as snapped, with its free size", snapped && free.Size == sizes[left.Count], Text(at) + ", free " + Text(free));
                        left.Add((at, free));
                    });
                foreach (Form form in w) Close(form);
                var again = new List<Form>();
                UI(() =>
                {
                    foreach ((Rectangle snapped, Rectangle free) in left)
                    {
                        var window = new TabWindow { Text = "docking again", StartPosition = FormStartPosition.Manual, Bounds = free };
                        window.AddTab("again");
                        ScreenDocking.Attach(window, _host);
                        ScreenDocking.ShowSnapped(window, snapped, free, window.Show);
                        again.Add(window);
                    }
                });
                Wait(1500);
                for (int i = 0; i < again.Count; i++)
                {
                    Form form = again[i];
                    CheckPlace(set + "window " + (i + 1) + " is snapped again", form, frames[i]);
                    Rectangle free = left[i].Free;
                    UI(() =>
                    {
                        ScreenDocking.TryGetSnap(form, out _, out Rectangle now);
                        Report.Check(set + "window " + (i + 1) + " keeps its free place, and is seen", now == free && form.Opacity == 1, Text(now) + ", was " + Text(free) + ", opacity " + form.Opacity);
                    });
                }
                DragEdge(again[0], 'r', -_work.Width / 10, 0.25);
                Rectangle first = Frame(again[0]);
                // Windows 10 itself moves only the other one of a pair (the control's "three: 1's edge" row).
                bool follow = count == 2 || _mode == "mimic" || System.Environment.OSVersion.Version.Build >= 22000;
                for (int i = 1; i < count; i++)
                    Report.Check(set + "window " + (i + 1) + (follow ? " follows the shared edge" : " stays, as Windows 10 does"),
                        first.Right < frames[0].Right && System.Math.Abs(Frame(again[i]).Left - (follow ? first.Right : frames[i].Left)) <= 1, Place(again[i]) + ", window 1 " + Place(again[0]));
            });
        }

        private void Zones()
        {
            Scenario("B across from 40%", () =>
            {
                List<Form> w = OpenSet(2);
                SnapTo(w[0], "left");
                DragEdge(w[0], 'r', _work.Left + (int)(_work.Width * 0.4) - Frame(w[0]).Right, 0.25);
                Rectangle first = Frame(w[0]);
                SnapTo(w[1], "right");
                CheckPlace("B: across from a 40% window, the rest", w[1], Rectangle.FromLTRB(first.Right, _work.Top, _work.Right, _work.Bottom));
                CheckUnmoved("B: the 40% window stays", w[0], first);
            });
            Scenario("B top edge", () =>
            {
                Form w = OpenSet(1)[0];
                Size free = Frame(w).Size;
                // Not the middle: Windows 11 opens its Snap Layouts bar there.
                Drag(w, new Point(_work.Left + _work.Width / 4, _work.Top + (int)(_work.Height * 0.006)));
                Report.Check("B: top edge maximizes", Win.IsZoomed(H(w)), Place(w));
                Command(w, Win.SC_RESTORE);
                Report.Check("B: its size is back after restore", Frame(w).Size == free, Place(w) + ", was " + free.Width + "x" + free.Height);
            });
            Scenario("B bottom edge", () =>
            {
                Form w = OpenSet(1)[0];
                Size free = Frame(w).Size;
                Grab(w);
                Win.Glide(new Point(_work.Left + _work.Width / 2, _work.Bottom - 3), 35);
                Wait(400);
                Overlays seen = Look();
                Win.Release();
                Wait(1200);
                Report.Check("B: bottom edge does nothing", !Snapped(w) && !Win.IsZoomed(H(w)) && Frame(w).Size == free && !seen.Preview, Place(w) + ", shown: " + seen);
            });
            foreach (string side in new[] { "Right", "Left" })
                Scenario("B beside a floating window, " + side, () =>
                {
                    TabWindow target = OpenTarget(), moved = OpenSource();
                    Wait(700);
                    Rectangle before = Frame(target);
                    DropOnButton(moved, target, side);
                    CheckPlace("B: " + side + " of a floating window, that half", moved, Half(side));
                    // Docking (users, 2026-12-22): the window dropped beside takes the other half.
                    CheckPlace("B: the floating window takes the other half (" + side + ")", target, Half(side == "Right" ? "Left" : "Right"));
                });
            Scenario("B beside a snapped window", () =>
            {
                TabWindow target = OpenTarget(), moved = OpenTabs(Share(0.5, 0.2, 0.9, 0.7), "M1", "M2");
                _open.Add(target);
                _open.Add(moved);
                Wait(700);
                SnapTo(target, "left");
                DragEdge(target, 'r', _work.Left + (int)(_work.Width * 0.4) - Frame(target).Right, 0.25);
                Rectangle own = Frame(target);
                Overlays seen = DropOnButton(moved, target, "Right");
                Report.Check("B: buttons of a window at the left edge", seen.Spots == "Right,Top,Bottom,Into", seen.Spots);
                CheckPlace("B: right of a snapped window, the free space", moved, Rectangle.FromLTRB(own.Right, _work.Top, _work.Right, _work.Bottom));
                CheckUnmoved("B: the snapped window stays", target, own);
                Drag(moved, new Point(_work.Left + (int)(_work.Width * 0.75), _work.Top + (int)(_work.Height * 0.4)));
                DropOnButton(moved, target, "Bottom");
                CheckPlace("B: below a full-height window, its lower half", moved, Rectangle.FromLTRB(own.Left, own.Top + own.Height / 2, own.Right, own.Bottom));
                // Docking: a full-height window split in two keeps its upper half.
                CheckPlace("B: the full-height window keeps its upper half", target, Rectangle.FromLTRB(own.Left, own.Top, own.Right, own.Top + own.Height / 2));
            });
            if (_mode == "mimic") { Report.Skip("B: a layout Windows made", "Windows' snap is off in this run"); return; }
            Scenario("B a layout Windows made", () =>
            {
                Form plain = OpenPlain(Share(0.2, 0.2, 0.6, 0.7));
                TabWindow ours = OpenTabs(Share(0.4, 0.3, 0.8, 0.85), "M1", "M2"), second = OpenTabs(Share(0.3, 0.25, 0.7, 0.8), "N1", "N2");
                _open.Add(plain);
                Wait(700);
                Drag(plain, new Point(_work.Left, _work.Top + _work.Height / 2));
                DragEdge(plain, 'r', -_work.Width / 10, 0.25);
                Rectangle first = Frame(plain);
                SnapTo(ours, "right");
                CheckPlace("B: across from a window that is not ours", ours, Rectangle.FromLTRB(first.Right, _work.Top, _work.Right, _work.Bottom));
                CheckUnmoved("B: that window stays", plain, first);
                Close(plain);
                Close(ours);
                // Ours on Windows' own edge, the last pixel.
                Drag(second, new Point(_work.Right - 1, _work.Top + _work.Height / 2));
                CheckPlace("B: our window on Windows' own edge", second, Half("Right"));
            });
        }

        // The reader switched Windows' snap off: our zones place all the same.
        private void SnapOff()
        {
            Report.Check("D: Windows snap is off", !Win.SnapSetting, "setting " + Win.SnapSetting);
            Scenario("D guide button", () =>
            {
                TabWindow target = OpenTarget(), moved = OpenSource();
                Wait(700);
                DropOnButton(moved, target, "Right");
                CheckPlace("D: guide button", moved, Half("Right"));
            });
            Scenario("D screen edge", () =>
            {
                Form w = OpenSet(1)[0];
                SnapTo(w, "left");
                CheckPlace("D: screen-edge band", w, Half("Left"));
            });
        }
    }
}
