// The Word add-in's real update click (AddinUpdateInstall.PromptAndInstall in KleiKodesh.dll) on a .NET Framework UI
// thread, without Word: answers "Yes", prints what the progress window shows, presses its buttons, and measures how
// long the UI thread was ever held up. Built by update-live-check.yml with csc; not part of any project.
//   addin-update-harness.exe wait | skip | cancel
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class Harness
{
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr h, int id);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);

    static readonly Stopwatch Clock = Stopwatch.StartNew();
    static void Say(string s) { lock (Clock) { Console.WriteLine(s); Console.Out.Flush(); } }

    [STAThread]
    static void Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        string mode = args[0], folder = AppDomain.CurrentDomain.BaseDirectory;
        Application.EnableVisualStyles();
        Application.ThreadException += delegate(object s, ThreadExceptionEventArgs e) { Say("UI exception " + e.Exception); Environment.Exit(3); };
        Type install = Assembly.LoadFrom(Path.Combine(folder, "KleiKodesh.dll")).GetType("KleiKodesh.Helpers.AddinUpdate.AddinUpdateInstall", true);
        Type state = install.Assembly.GetType("KleiKodesh.Helpers.AddinUpdate.AddinUpdateState", true);
        MethodInfo click = install.GetMethod("PromptAndInstall", BindingFlags.Public | BindingFlags.Static);

        bool answered = false, seen = false, pressed = false; string last = ""; long opened = 0, tick = 0, longest = 0, closed = 0;
        var boxes = new Thread(delegate()
        {
            while (true)
            {
                Thread.Sleep(100);
                EnumWindows(delegate(IntPtr h, IntPtr l)
                {
                    uint pid; GetWindowThreadProcessId(h, out pid);
                    var name = new StringBuilder(64); GetClassName(h, name, 64);
                    if (pid != Process.GetCurrentProcess().Id || name.ToString() != "#32770") return true;
                    var text = new StringBuilder(500); GetWindowText(GetDlgItem(h, 0xFFFF), text, 500);
                    Say((answered ? "box after: " : "asked: ") + text.ToString().Replace("\n", " | "));
                    bool yesNo = GetDlgItem(h, 6) != IntPtr.Zero;
                    PostMessage(h, 0x0111, (IntPtr)(yesNo ? 6 : 1), IntPtr.Zero); // WM_COMMAND: Yes, else OK
                    if (!yesNo && !answered) { Say("no question: " + text); Environment.Exit(4); }
                    answered = true; Thread.Sleep(500);
                    return true;
                }, IntPtr.Zero);
            }
        }) { IsBackground = true };
        boxes.Start();
        // A thread that does nothing but sleep: held up at the same moment, it is the machine, not the UI thread.
        long idleTick = Clock.ElapsedMilliseconds, idleGap = 0;
        new Thread(delegate()
        {
            while (true)
            {
                Thread.Sleep(20);
                long now = Clock.ElapsedMilliseconds;
                if (now - idleTick > idleGap) idleGap = now - idleTick;
                idleTick = now;
            }
        }) { IsBackground = true, Priority = ThreadPriority.AboveNormal }.Start();

        var timer = new System.Windows.Forms.Timer { Interval = 20 };
        timer.Tick += delegate
        {
            long now = Clock.ElapsedMilliseconds;
            long gap = seen && tick > 0 ? now - tick : 0;
            // What the machine itself was held up by does not count against the UI thread.
            if (gap > 300) Say("pause " + gap + " ms, " + (now - opened) + " ms after the window opened; an idle thread: " + idleGap + " ms");
            if (gap - (idleGap > 100 ? idleGap : 0) > longest) longest = gap - (idleGap > 100 ? idleGap : 0);
            idleGap = 0;
            tick = now;
            Form form = Application.OpenForms.Cast<Form>().FirstOrDefault(f => f.GetType().Name == "AddinUpdateProgressWindow");
            if (form == null)
            {
                if (!seen) return;
                if (closed == 0) { closed = now; Say("window closed " + (now - opened) + " ms after it opened"); }
                if (now - closed > 2000) { Say("longest UI pause " + longest + " ms"); Application.Exit(); }
                return;
            }
            if (!seen) { seen = true; opened = now; }
            var all = form.Controls[0].Controls.Cast<Control>().ToArray();
            string text = all.OfType<Label>().First().Text;
            if (text != last) { last = text; Say("window: " + text.Replace("\u200F", "")); }
            if (pressed || mode == "wait" || !text.Contains("%") || text.EndsWith(" 0%")) return;
            pressed = true;
            Button[] buttons = all.OfType<FlowLayoutPanel>().First().Controls.OfType<Button>().ToArray();
            Say("pressing: " + buttons[mode == "skip" ? 0 : 1].Text);
            buttons[mode == "skip" ? 0 : 1].PerformClick();
        };
        var start = new System.Windows.Forms.Timer { Interval = 200 };
        start.Tick += delegate
        {
            start.Stop(); timer.Start();
            state.GetMethod("CaptureUi").Invoke(null, null);
            click.Invoke(null, null);
        };
        start.Start();
        Application.Run();
    }
}
