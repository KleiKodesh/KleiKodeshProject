using DocDesignTaskPane.Properties;
using Microsoft.Office.Interop.Word;
using System.Collections.Generic;
using WpfLib.ViewModels;

namespace DocDesignTaskPane.HebrewNumbering
{
    /// <summary>
    /// "Hebrew numbering" section: on/off and style of Word's Hebrew number formats.
    /// Every change is saved, sent to hebnum.dll, and the active document's Hebrew numbers are refreshed.
    /// The constructor touches no Word COM (the view is sometimes built and discarded).
    /// </summary>
    public class HebrewNumberingViewModel : ViewModelBase
    {
        readonly HebrewNumberingSettings _s = HebrewNumberingSettings.Load();

        public bool IsAvailable => HebrewNumberingFix.IsActive;

        public IList<string> MarksOptions { get; } = new[] { Strings.HebNumMarksNone, Strings.HebNumMarksUnicode, Strings.HebNumMarksAscii };
        public IList<string> TabooOptions { get; } = new[] { Strings.HebNumTabooOff, Strings.HebNumTabooCommon, Strings.HebNumTabooFull };
        public IList<string> ThousandsOptions { get; } = new[] { Strings.HebNumThousandsGeresh, Strings.HebNumThousandsGereshSpace,
                                                                 Strings.HebNumThousandsDrop, Strings.HebNumThousandsWord, Strings.HebNumThousandsTav };
        public IList<string> AlphabeticOptions { get; } = new[] { Strings.HebNumAlphaWord, Strings.HebNumAlphaGematria };

        public bool Enabled { get => _s.Enabled; set { if (_s.Enabled != value) { _s.Enabled = value; Changed(); } } }
        public int Marks { get => _s.Marks; set { if (_s.Marks != value && value >= 0) { _s.Marks = value; Changed(); } } }
        public bool FootnoteMarksNone { get => _s.FootnoteMarksNone; set { if (_s.FootnoteMarksNone != value) { _s.FootnoteMarksNone = value; Changed(); } } }
        public int Taboo { get => _s.Taboo; set { if (_s.Taboo != value && value >= 0) { _s.Taboo = value; Changed(); } } }
        public int Thousands { get => _s.Thousands; set { if (_s.Thousands != value && value >= 0) { _s.Thousands = value; Changed(); } } }
        public int Alphabetic { get => _s.Alphabetic; set { if (_s.Alphabetic != value && value >= 0) { _s.Alphabetic = value; Changed(); } } }

        void Changed([System.Runtime.CompilerServices.CallerMemberName] string name = null)
        {
            OnPropertyChanged(name);
            _s.Save();
            HebrewNumberingFix.Apply();
            RefreshActiveDocument();
        }

        /// <summary>Re-renders Hebrew numbers in the active document: Hebrew-format fields in every story, then layout
        /// (footnote marks and page numbers are drawn from the new settings when Word lays the pages out).</summary>
        static void RefreshActiveDocument()
        {
            try
            {
                Document doc = Vsto.ActiveDocument;
                if (doc == null) return;
                foreach (Range story in doc.StoryRanges)
                {
                    for (Range r = story; r != null; r = r.NextStoryRange)
                        foreach (Field f in r.Fields)
                            if (f.Code.Text.IndexOf("hebrew", System.StringComparison.OrdinalIgnoreCase) >= 0) f.Update();
                }
                doc.Repaginate();
            }
            catch { }   // a refresh must never break the pane
        }
    }
}
