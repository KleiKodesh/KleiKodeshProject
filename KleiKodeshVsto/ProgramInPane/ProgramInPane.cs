using System;
using System.Collections.Generic;
using System.Windows.Forms;
using KleiKodesh.Helpers;

namespace KleiKodesh.ProgramInPane
{
    /// <summary>
    /// Another program in a Word task pane, from the side-pane menu ("at the user's own responsibility"): the picker
    /// lists the installed apps; the chosen one opens in a task pane of its own (not the shared side pane), its window
    /// moved in without its title bar - or kept over the pane where Windows won't let it move (Store apps, programs
    /// that crash when moved). Closing the pane closes the program; so does closing Word.
    /// </summary>
    public static class ProgramInPane
    {
        /// <summary>A program open in the side pane: its view id, title and host.</summary>
        public sealed class OpenProgram { public string Id, Title; public ProgramHost Host; }
        static readonly List<OpenProgram> Programs = new List<OpenProgram>();
        static int _count;
        static bool _unloadHooked;

        /// <summary>The programs open now (in opening order), for the side pane's switcher.</summary>
        public static List<OpenProgram> OpenPrograms()
        {
            Programs.RemoveAll(p => p.Host.IsDisposed);
            return new List<OpenProgram>(Programs);
        }

        /// <summary>Swaps a program's view in (the switcher's row).</summary>
        public static void Reveal(OpenProgram program)
        {
            if (!program.Host.IsDisposed) TaskPaneManager.Show(program.Id, () => program.Host, program.Title);
        }

        /// <summary>The ribbon button: pick an app, then open it in a pane.</summary>
        public static void PickAndOpen()
        {
            try
            {
                using (var picker = new AppPicker())
                {
                    if (picker.ShowDialog() != DialogResult.OK) return;
                    if (picker.BrowsedExe != null) OpenRecent(new Recent { Target = picker.BrowsedExe, Title = System.IO.Path.GetFileNameWithoutExtension(picker.BrowsedExe), Icon = picker.BrowsedExe });
                    else OpenRecent(new Recent { IsApp = picker.Choice.IsStoreApp, Target = picker.Choice.IsStoreApp ? picker.Choice.AppId : picker.Choice.ExePath, Title = picker.Choice.Name, Icon = picker.Choice.IconName ?? picker.Choice.ExePath });
                }
            }
            catch (Exception ex) { ProgramHost.Log("open failed: " + ex); MessageBox.Show(ex.Message, "Klei Kodesh"); }
        }

        /// <summary>The other entry: any program file, picked from disk.</summary>
        public static void PickExeAndOpen()
        {
            try
            {
                using (var dialog = new OpenFileDialog { Filter = "Programs (*.exe)|*.exe", Title = AddinUiLanguage.T("בחר תוכנה לפתיחה בחלונית", "Choose a program to open in the pane") })
                {
                    if (dialog.ShowDialog() != DialogResult.OK) return;
                    string exe = dialog.FileName;
                    OpenRecent(new Recent { Target = exe, Title = System.IO.Path.GetFileNameWithoutExtension(exe), Icon = exe });
                }
            }
            catch (Exception ex) { ProgramHost.Log("open failed: " + ex); MessageBox.Show(ex.Message, "Klei Kodesh"); }
        }

        /// <summary>A program or app opened lately: what starts it, its name, and its icon's shell name (cached icon).</summary>
        public sealed class Recent { public bool IsApp; public string Target, Title, Icon; }
        const int RecentMax = 5;
        const char Sep = '\u001F', RowSep = '\u001E';

        /// <summary>The last <see cref="RecentMax"/> opened, newest first (registry: ProgramInPane / Recent).</summary>
        public static List<Recent> RecentPrograms()
        {
            var list = new List<Recent>();
            try
            {
                foreach (var row in SettingsManager.Get("ProgramInPane", "Recent", "").Split(new[] { RowSep }, StringSplitOptions.RemoveEmptyEntries))
                {
                    var f = row.Split(Sep);
                    if (f.Length == 4) list.Add(new Recent { IsApp = f[0] == "app", Target = f[1], Title = f[2], Icon = f[3] });
                }
            }
            catch (Exception ex) { ProgramHost.Log("recent read: " + ex); }
            return list;
        }

        static void Remember(Recent r) => SaveRecent(r, keep: true);
        static void Forget(Recent r) => SaveRecent(r, keep: false);

        /// <summary>The recent list with <paramref name="r"/> first (keep) or left out.</summary>
        static void SaveRecent(Recent r, bool keep)
        {
            try
            {
                var list = RecentPrograms();
                list.RemoveAll(x => x.IsApp == r.IsApp && string.Equals(x.Target, r.Target, StringComparison.OrdinalIgnoreCase));
                if (keep) list.Insert(0, r);
                if (list.Count > RecentMax) list.RemoveRange(RecentMax, list.Count - RecentMax);
                SettingsManager.Save("ProgramInPane", "Recent", string.Join(RowSep.ToString(),
                    list.ConvertAll(x => (x.IsApp ? "app" : "exe") + Sep + x.Target + Sep + x.Title + Sep + (x.Icon ?? ""))));
            }
            catch (Exception ex) { ProgramHost.Log("recent save: " + ex); }
        }

        /// <summary>The recent item's icon (from the icon cache beside the add-in), or null.</summary>
        public static System.Drawing.Image RecentIcon(Recent r) =>
            string.IsNullOrEmpty(r.Icon) ? null : AppPicker.IconOf(r.Icon);

        /// <summary>Opens a program or app (the pickers, or the ribbon's recent list) and puts it first in the recent list.</summary>
        public static void OpenRecent(Recent r)
        {
            try
            {
                if (!r.IsApp && !System.IO.File.Exists(r.Target))
                {
                    Forget(r);                                              // gone: off the recent list
                    MessageBox.Show(AddinUiLanguage.T("התוכנה לא נמצאה: ", "Program not found: ") + r.Target, "Klei Kodesh");
                    return;
                }
                Remember(r);
                string target = r.Target;
                if (r.IsApp) Open(r.Title, h => h.StartApp(target));
                else Open(r.Title, h => h.Start(target));
            }
            catch (Exception ex) { ProgramHost.Log("open failed: " + ex); MessageBox.Show(ex.Message, "Klei Kodesh"); }
        }

        /// <summary>
        /// The program as a view of the side pane (with the switcher, pop-out, docking - like every pane): one view per
        /// program opened. A start that fails takes its view out again; closing the side pane closes the program.
        /// </summary>
        static void Open(string title, Action<ProgramHost> start)
        {
            if (!_unloadHooked)
            {
                // Word closing unloads the add-in: every program a pane started is closed with it.
                _unloadHooked = true;
                AppDomain.CurrentDomain.DomainUnload += (s, e) => ProgramHost.CloseAll();
            }
            var opened = new OpenProgram { Id = "ProgramInPane:" + (++_count), Title = title, Host = new ProgramHost() };
            Programs.Add(opened);
            opened.Host.Disposed += (s, e) => Programs.Remove(opened);
            opened.Host.Failed += why =>
            {
                ProgramHost.Log("failed: " + why);
                MessageBox.Show(why, title, MessageBoxButtons.OK, MessageBoxIcon.Information);
                OfficePaneChrome.SidePanes.RemoveView(opened.Host);
            };
            opened.Host.AlreadyOpen += holder =>
            {
                // A single-instance program: its one window stays in the pane it is in - that pane comes forward.
                MessageBox.Show(AddinUiLanguage.T("התוכנה כבר פתוחה בחלונית אחרת.", "This program is already open in another pane."), title, MessageBoxButtons.OK, MessageBoxIcon.Information);
                OfficePaneChrome.SidePanes.RemoveView(opened.Host);
                var other = Programs.Find(p => p.Host == holder);
                if (other != null) Reveal(other);
            };
            if (TaskPaneManager.Show(opened.Id, () => opened.Host, title) == null) { opened.Host.Dispose(); return; }
            try { start(opened.Host); }
            catch (Exception ex) { ProgramHost.Log("start failed: " + ex); OfficePaneChrome.SidePanes.RemoveView(opened.Host); throw; }
        }

    }
}
