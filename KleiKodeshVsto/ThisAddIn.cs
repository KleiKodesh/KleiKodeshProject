using KitveiHakodeshLib.Dictionary;
using KleiKodesh.Ribbon;
using KitveiHakodeshLib.Pdf;
using Office = Microsoft.Office.Core;
using System;

namespace KleiKodesh
{
    public partial class ThisAddIn
    {
        protected override Office.IRibbonExtensibility CreateRibbonExtensibilityObject()
        {
            return new KeliKodeshRibbon();
        }

        // Exposes the add-in's commands to VBA as Application.COMAddIns("KleiKodesh").Object.
        // Office asks for this at load: keep it light - one hidden window, so commands from outside Word
        // still run on Word's UI thread (see VbaCommands.CaptureUiThread).
        protected override object RequestComAddInAutomationService()
        {
            VbaCommands.CaptureUiThread();
            return new VbaCommands();
        }

        private void ThisAddIn_Startup(object sender, System.EventArgs e)
        {
            WordToPdfConverter.HostApplication = this.Application;
            WordThesaurusProvider.HostApplication = this.Application;
            // Hebrew numbering past 392 (native patch in this Word's memory; inert when switched off or on unknown builds)
            DocDesignTaskPane.HebrewNumbering.HebrewNumberingFix.Load();
            // Clean center-last-line (native hook; loaded only when the user chose clean mode, inert on unknown builds)
            DocDesignTaskPane.CenterLastLinePatch.CenterLastLineFix.Load();
            // Clean window design (native hook; loaded only when the user chose clean mode, inert on unknown builds)
            DocDesignTaskPane.HangingWindowPatch.HangingWindowFix.Load();
            // Gap between footnote columns (native hook in this Word's memory; inert when off or on unknown builds)
            DocDesignTaskPane.FootnoteLayout.FootnoteLayoutFix.Load();
            // Vertical "Justified" + RTL columns + footnotes: Word stretches the wrong column (native fix; inert on unknown builds)
            DocDesignTaskPane.VerticalJustifyPatch.VerticalJustifyFix.Load();
            // Run-in footnotes: keeps the hidden footnote marks of documents that use it (see RunInFootnotes)
            DocDesignTaskPane.FootnoteLayout.RunInFootnotes.Start(this.Application);
        }

        private void ThisAddIn_Shutdown(object sender, System.EventArgs e)
        {
            WordToPdfConverter.CancelHostConversions();
            KleiKodesh.ProgramInPane.ProgramHost.CloseAll();   // programs in panes closed on Word's thread; never throws
        }

        #region VSTO generated code

        /// <summary>
        /// Required method for Designer support - do not modify
        /// the contents of this method with the code editor.
        /// </summary>
        private void InternalStartup()
        {
            this.Startup += new System.EventHandler(ThisAddIn_Startup);
            this.Shutdown += new System.EventHandler(ThisAddIn_Shutdown);
        }

        #endregion
    }
}
