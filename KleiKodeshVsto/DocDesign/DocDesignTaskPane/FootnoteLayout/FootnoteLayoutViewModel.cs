using Microsoft.Office.Interop.Word;
using System;
using WpfLib.ViewModels;

namespace DocDesignTaskPane.FootnoteLayout
{
    /// <summary>
    /// "Footnote columns" part of the Columns tab: the gap between footnote columns (Word fixes it at 0.5").
    /// Every change is saved, sent to the ftnlay patch, and the active document's footnotes are laid out again.
    /// The constructor touches no Word COM (the view is sometimes built and discarded).
    /// </summary>
    public class FootnoteLayoutViewModel : ViewModelBase
    {
        readonly FootnoteLayoutSettings _s = FootnoteLayoutSettings.Load();

        public bool IsAvailable => FootnoteLayoutFix.IsActive;

        public bool GapEnabled { get => _s.GapEnabled; set { if (_s.GapEnabled != value) { _s.GapEnabled = value; Changed(); } } }

        /// <summary>The gap in points (the pane's unit); stored in twips.</summary>
        public float GapPoints
        {
            get => _s.GapTwips / 20f;
            set
            {
                int twips = (int)Math.Round(Math.Max(0, Math.Min(FootnoteLayoutSettings.MaxGapTwips, value * 20f)));
                if (_s.GapTwips != twips) { _s.GapTwips = twips; Changed(); }
                else OnPropertyChanged(nameof(GapPoints));   // clamped: show the stored value
            }
        }

        public bool IsRunInAvailable => FootnoteLayoutFix.IsRunInActive;

        /// <summary>Run-in footnotes for the active document (stored in the document).</summary>
        public bool RunIn
        {
            get { try { var d = Vsto.Application?.Documents.Count > 0 ? Vsto.ActiveDocument : null; return d != null && RunInFootnotes.IsOn(d); } catch { return false; } }
            set
            {
                try { var d = Vsto.ActiveDocument; if (d != null && RunInFootnotes.IsOn(d) != value) RunInFootnotes.Set(d, value); }
                catch { }
                OnPropertyChanged(nameof(RunIn));
            }
        }

        /// <summary>Joins the active document's footnotes again for its current pages.</summary>
        public RelayCommand UpdateRunInCommand => new RelayCommand(() =>
        {
            try { RunInFootnotes.UpdateNow(Vsto.ActiveDocument); } catch { }
        });

        void Changed([System.Runtime.CompilerServices.CallerMemberName] string name = null)
        {
            OnPropertyChanged(name);
            _s.Save();
            FootnoteLayoutFix.Apply();
            if (FootnoteLayoutFix.IsActive) RefreshActiveDocument();
        }

        /// <summary>Word keeps laid-out pages; switching each section's footnote column count away and back makes it
        /// lay the footnotes out again with the new gap (one custom undo record).</summary>
        static void RefreshActiveDocument()
        {
            try
            {
                Document doc = Vsto.ActiveDocument;
                if (doc == null) return;
                UndoRecord undo = doc.Application.UndoRecord;
                bool own = !undo.IsRecordingCustomRecord;
                if (own) undo.StartCustomRecord("Footnote column gap");
                try
                {
                    foreach (Section s in doc.Sections)
                        try
                        {
                            FootnoteOptions fo = s.Range.FootnoteOptions;
                            int cols = fo.LayoutColumns;
                            fo.LayoutColumns = cols == 1 ? 2 : 1;
                            fo.LayoutColumns = cols;
                        }
                        catch { }   // a protected section must not stop the rest
                }
                finally { if (own) undo.EndCustomRecord(); }
                doc.Repaginate();
            }
            catch { }   // a refresh must never break the pane
        }
    }
}
