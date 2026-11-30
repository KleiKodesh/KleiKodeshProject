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
                    if (picker.BrowsedExe != null) Open(System.IO.Path.GetFileNameWithoutExtension(picker.BrowsedExe), h => h.Start(picker.BrowsedExe));
                    else if (picker.Choice.IsStoreApp) { var id = picker.Choice.AppId; Open(picker.Choice.Name, h => h.StartApp(id)); }
                    else { var exe = picker.Choice.ExePath; Open(picker.Choice.Name, h => h.Start(exe)); }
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
                    Open(System.IO.Path.GetFileNameWithoutExtension(exe), h => h.Start(exe));
                }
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
            if (TaskPaneManager.Show(opened.Id, () => opened.Host, title) == null) { opened.Host.Dispose(); return; }
            try { start(opened.Host); }
            catch { OfficePaneChrome.SidePanes.RemoveView(opened.Host); throw; }
        }

    }
}
