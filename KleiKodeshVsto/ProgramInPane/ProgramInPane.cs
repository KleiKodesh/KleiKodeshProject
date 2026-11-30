using System;
using System.Collections.Generic;
using System.Windows.Forms;
using KleiKodesh.Helpers;
using Microsoft.Office.Tools;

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
        static readonly List<CustomTaskPane> Panes = new List<CustomTaskPane>();
        static bool _unloadHooked;

        /// <summary>The menu row: pick an app, then open it in a pane.</summary>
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

        static void Open(string title, Action<ProgramHost> start)
        {
            if (!_unloadHooked)
            {
                // Word closing unloads the add-in: every program a pane started is closed with it.
                _unloadHooked = true;
                AppDomain.CurrentDomain.DomainUnload += (s, e) => ProgramHost.CloseAll();
            }
            var host = new ProgramHost();
            var pane = Globals.ThisAddIn.CustomTaskPanes.Add(host, title);
            Panes.Add(pane);
            pane.Width = 600;
            pane.Visible = true;
            bool closed = false;
            void Close()
            {
                if (closed) return;
                closed = true;
                host.CloseProgram();
                Panes.Remove(pane);
                try { Globals.ThisAddIn.CustomTaskPanes.Remove(pane); } catch (Exception ex) { ProgramHost.Log("pane remove: " + ex.Message); }
            }
            pane.VisibleChanged += (s, e) => { try { if (!pane.Visible) Close(); } catch (Exception ex) { ProgramHost.Log("pane hide: " + ex.Message); } };
            host.Failed += why =>
            {
                ProgramHost.Log("failed: " + why);
                MessageBox.Show(why, title, MessageBoxButtons.OK, MessageBoxIcon.Information);
                Close();
            };
            try { start(host); }
            catch { Close(); throw; }
        }
    }
}
