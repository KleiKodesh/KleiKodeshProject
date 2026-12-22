using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using KitveiHakodeshLib.AppWindow;

namespace DockingCheck
{
    /// <summary>
    /// DockingCheck selfcheck | control | ours | mimic | guide | snapoff | probe | compare   (one per process)
    /// Each writes results-&lt;mode&gt;.txt in the current folder; compare prints one table of them all.
    /// Exit: 0 all passed, 1 failures, 2 cannot run here, 3 hung.
    /// </summary>
    internal static class Program
    {
        private static readonly string[] Modes = { "selfcheck", "control", "ours", "mimic", "guide", "snapoff", "probe" };

        [STAThread]
        private static int Main(string[] args)
        {
            string mode = args.Length > 0 ? args[0] : "";
            if (mode == "compare") return Report.Compare();
            if (!Modes.Contains(mode))
            {
                Console.WriteLine("usage: DockingCheck " + string.Join("|", Modes) + "|compare");
                return 1;
            }
            // It takes the mouse and minimizes every other window: never on somebody's own PC.
            if (Environment.GetEnvironmentVariable("GITHUB_ACTIONS") != "true")
            {
                Console.WriteLine("CANNOT-RUN: only on a GitHub runner (it takes over the mouse and the desktop)");
                return 2;
            }
            // Before anything asks for the placer.
            Environment.SetEnvironmentVariable("KITVEI_SNAP_MIMIC", mode == "mimic" ? "1" : null);

            Application.EnableVisualStyles();
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += (s, e) => Report.Check("unhandled error", false, e.Exception.ToString());
            ChromeTabsHandledErrors.Sink = (where, ex) => Report.Note("handled error in " + where + ": " + ex.GetType().Name + ": " + ex.Message);

            Report.Begin(mode);
            int exit = 1;
            using (var ui = new Control())
            {
                ui.CreateControl();
                IntPtr made = ui.Handle; // on this thread
                var driver = new Thread(() =>
                {
                    bool? setting = null;
                    try
                    {
                        Desktop.Prepare();
                        setting = Win.SnapSetting;
                        exit = new Checks(ui, mode).Run();
                    }
                    catch (Exception ex) { Report.Check("run", false, ex.ToString()); }
                    finally
                    {
                        PutBack(setting);
                        ui.BeginInvoke(new Action(Application.ExitThread));
                    }
                }) { IsBackground = true };
                using (new System.Threading.Timer(_ =>
                {
                    Report.Check("run", false, "hung: stopped after 14 minutes");
                    Report.End();
                    Environment.Exit(3);
                }, null, TimeSpan.FromMinutes(14), Timeout.InfiniteTimeSpan))
                {
                    driver.Start();
                    Application.Run();
                    driver.Join(5000);
                }
            }
            Report.End();
            return exit == 2 ? 2 : Report.Failures > 0 ? 1 : 0;
        }

        private static void PutBack(bool? snapSetting)
        {
            try
            {
                Win.Release();
                Win.Key(Win.VK_SHIFT, false);
            }
            catch (Exception ex) { Report.Note("input not released: " + ex.Message); }
            if (!snapSetting.HasValue) return;
            try
            {
                Win.SnapSetting = snapSetting.Value;
                Report.Check("Windows snap setting put back", Win.SnapSetting == snapSetting.Value, "is " + Win.SnapSetting + ", was " + snapSetting.Value);
            }
            catch (Exception ex) { Report.Check("Windows snap setting put back", false, ex.Message); }
        }
    }

    internal static class Desktop
    {
        /// <summary>The same screen everywhere, with nothing else on it.</summary>
        public static void Prepare()
        {
            Report.Note("screen " + Win.TryResolution(1920, 1080));
            Thread.Sleep(1500);
            // First-sign-in setup ("Microsoft account"), full screen above everything on a fresh machine.
            foreach (string name in new[] { "WWAHost", "UserOOBEBroker" })
                foreach (var setup in System.Diagnostics.Process.GetProcessesByName(name))
                    using (setup)
                    {
                        try { setup.Kill(); Report.Note("sign-in setup closed: " + name); }
                        catch (Exception ex) { Report.Note("sign-in setup not closed: " + name + ": " + ex.Message); }
                    }
            Thread.Sleep(500);
            Clear();
            Thread.Sleep(500);
            Screen screen = Screen.PrimaryScreen;
            Report.Note("Windows " + Environment.OSVersion.Version + ", screen " + screen.Bounds + ", work area " + screen.WorkingArea);
        }

        /// <summary>Puts other programs' windows away; a fresh machine opens some at any time.</summary>
        public static void Clear()
        {
            int self = System.Diagnostics.Process.GetCurrentProcess().Id;
            foreach (IntPtr h in Win.ZOrder())
            {
                if (!Win.IsWindowVisible(h) || Win.IsIconic(h) || Win.IsCloaked(h) || Win.ProcessOf(h) == self) continue;
                string cls = Win.ClassOf(h);
                Rectangle r = Win.Frame(h);
                if (r.Width < 50 || r.Height < 50 || cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd") continue;
                Report.Note("other window put away: " + Win.Describe(h));
                Win.ShowWindow(h, 7);
                if (!Win.IsIconic(h)) Win.ShowWindow(h, 0); // some cannot be minimized
            }
            // A fresh Windows 11 signs in with Start open over the whole screen; it is not in the list above.
            Rectangle all = Screen.PrimaryScreen.Bounds;
            var middle = new Point(all.Width / 2, all.Height / 2);
            for (int i = 0; i < 5 && Win.ClassOf(Win.RootAt(middle)) == "Windows.UI.Core.CoreWindow"; i++)
            {
                Report.Note("closed with Escape: " + Win.Describe(Win.RootAt(middle)));
                Win.Tap(Win.VK_ESCAPE);
                Thread.Sleep(1000);
            }
        }
    }

    internal static class Report
    {
        private static readonly object Gate = new object();
        private static readonly List<string> Lines = new List<string>();
        private static string _mode;

        public static int Failures { get; private set; }

        public static void Begin(string mode) { _mode = mode; }

        private static void Add(string line, string shown)
        {
            lock (Gate) { Lines.Add(line); Console.WriteLine(shown); Console.Out.Flush(); }
        }

        public static void Note(string text) => Add("N|" + Flat(text), "  . " + text);

        public static void Check(string name, bool ok, string detail)
        {
            lock (Gate) if (!ok) Failures++;
            Add("C|" + (ok ? "PASS" : "FAIL") + "|" + Flat(name) + "|" + Flat(detail), (ok ? "PASS  " : "FAIL  ") + name + "   " + detail);
        }

        public static void Skip(string name, string why) => Add("C|SKIP|" + Flat(name) + "|" + Flat(why), "SKIP  " + name + "   " + why);

        /// <summary>Where the windows are after a step: compared with the control's later.</summary>
        public static void Row(string step, string places) => Add("A|" + Flat(step) + "|" + Flat(places), "  " + step.PadRight(36) + places);

        private static string Flat(string s) => (s ?? "").Replace("\r", "").Replace("\n", " / ").Replace("|", "!");

        public static void End()
        {
            lock (Gate) File.WriteAllLines("results-" + _mode + ".txt", Lines, new UTF8Encoding(false));
        }

        private static Dictionary<string, string> Rows(string mode, out List<string[]> checks)
            => ReadRows("results-" + mode + ".txt", out checks);

        private static Dictionary<string, string> ReadRows(string file, out List<string[]> checks)
        {
            checks = new List<string[]>();
            if (!File.Exists(file)) return null;
            var rows = new Dictionary<string, string>();
            foreach (string line in File.ReadAllLines(file))
            {
                string[] p = line.Split('|');
                if (p[0] == "A") rows[p[1]] = p[2];
                else if (p[0] == "C") checks.Add(p);
            }
            return rows;
        }

        // "0,0-960,1008 A" without its arranged mark.
        private static string Bare(string places) => places.Replace(" A", "");

        // The fallback copies Windows 11, which older versions do not behave like (no quarters, no shared
        // resizing): a snapped window is wanted where Windows 11 put it (windows11-snap.txt, at this
        // screen's size), any other window where this Windows put its own.
        private static string Windows11Wants(string recorded, string control, Rectangle work)
        {
            string[] there = recorded.Split(new[] { " ; " }, StringSplitOptions.None), here = control.Split(new[] { " ; " }, StringSplitOptions.None);
            return string.Join(" ; ", there.Select((place, i) =>
            {
                if (!place.EndsWith(" A")) return here[i];
                int[] n = Numbers(place);
                return (work.Left + n[0] * work.Width / 1920) + "," + (work.Top + n[1] * work.Height / 1032) + "-"
                    + (work.Left + n[2] * work.Width / 1920) + "," + (work.Top + n[3] * work.Height / 1032);
            }));
        }

        // "960,0-1920,516 A" as its four numbers; null for anything else.
        private static int[] Numbers(string place)
        {
            var m = System.Text.RegularExpressions.Regex.Match(place, @"^(-?\d+),(-?\d+)-(-?\d+),(-?\d+)( A)?$");
            return m.Success ? Enumerable.Range(1, 4).Select(i => int.Parse(m.Groups[i].Value)).ToArray() : null;
        }

        // Scaled numbers may be a pixel off.
        private static bool SamePlaces(string got, string want)
        {
            string[] a = Bare(got).Split(new[] { " ; " }, StringSplitOptions.None), b = Bare(want).Split(new[] { " ; " }, StringSplitOptions.None);
            return a.Length == b.Length && a.Zip(b, (x, y) =>
            {
                if (x == y) return true;
                int[] m = Numbers(x), n = Numbers(y);
                return m != null && n != null && m.Zip(n, (p, q) => Math.Abs(p - q) <= 1).All(near => near);
            }).All(same => same);
        }

        private static bool DockingFillsTheRest(string step)
            => step == "pair: 1 snapped" || step == "three: 1 snapped" || step == "three: 2 snapped";

        public static int Compare()
        {
            int failed = 0, passed = 0, skipped = 0;
            void Line(string verdict, string mode, string name, string detail)
            {
                if (verdict == "PASS") passed++;
                else if (verdict == "SKIP") skipped++;
                else failed++;
                Console.WriteLine("| " + verdict + " | " + mode + " | " + name + " | " + detail + " |");
            }
            Console.WriteLine("Places are left,top-right,bottom of the visible frame; A = Windows says it is snapped (IsWindowArranged).");
            Console.WriteLine("| result | mode | step | numbers |");
            Console.WriteLine("|---|---|---|---|");
            Dictionary<string, string> control = Rows("control", out List<string[]> controlChecks);
            foreach (string[] c in controlChecks) Line(c[1], "control", c[2], c[3]);
            Dictionary<string, string> windows11 = ReadRows(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "windows11-snap.txt"), out _);
            foreach (string mode in new[] { "ours", "mimic" })
            {
                Dictionary<string, string> rows = Rows(mode, out List<string[]> checks);
                if (rows == null) { Line("FAIL", mode, "run", "no results file"); continue; }
                if (control == null || control.Count == 0) Line("FAIL", mode, "A", "no control to compare with");
                else
                    foreach (string step in control.Keys)
                    {
                        string want = control[step];
                        bool byWindows11 = Environment.OSVersion.Version.Build < 22000 && (mode == "mimic" || !Win.SnapsByRequest);
                        if (byWindows11)
                        {
                            if (windows11 == null || !windows11.TryGetValue(step, out string recorded)) { Line("FAIL", mode, step, "not in windows11-snap.txt"); continue; }
                            want = Windows11Wants(recorded, want, Screen.PrimaryScreen.WorkingArea);
                        }
                        if (!rows.TryGetValue(step, out string got)) { Line("FAIL", mode, step, "step missing; control " + want); continue; }
                        // Windows leaves the other windows floating and offers its chooser; our docking snaps
                        // the window behind into the rest (users, 2026-12-22): only its own snap is compared.
                        if (DockingFillsTheRest(step))
                        {
                            bool first = Bare(got).Split(';')[0].Trim() == Bare(want).Split(';')[0].Trim();
                            Line(first ? "PASS" : "FAIL", mode, step, got + " (docking fills the rest; control: " + want + ")");
                            continue;
                        }
                        bool places = byWindows11 ? SamePlaces(got, want) : Bare(got) == Bare(want);
                        // The mimic's windows are never snapped for Windows: only their places count.
                        bool same = mode == "mimic" || byWindows11 ? places : got == want;
                        Line(same ? "PASS" : "FAIL", mode, step,
                            same ? got : got + (byWindows11 ? " (Windows 11: " : " (control: ") + want + ")" + (places ? " - same places, the snapped mark differs" : ""));
                    }
                foreach (string[] c in checks) Line(c[1], mode, c[2], c[3]);
            }
            foreach (string mode in new[] { "guide", "snapoff" })
            {
                if (Rows(mode, out List<string[]> checks) == null) { Line("FAIL", mode, "run", "no results file"); continue; }
                foreach (string[] c in checks) Line(c[1], mode, c[2], c[3]);
            }
            Console.WriteLine();
            Console.WriteLine("TOTAL: " + passed + " passed, " + failed + " failed, " + skipped + " skipped");
            return failed > 0 ? 1 : 0;
        }
    }
}
