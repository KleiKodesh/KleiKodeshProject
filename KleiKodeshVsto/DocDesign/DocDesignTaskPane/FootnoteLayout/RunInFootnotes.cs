using Microsoft.Office.Interop.Word;
using System;
using System.Collections.Generic;

namespace DocDesignTaskPane.FootnoteLayout
{
    /// <summary>
    /// Run-in footnotes (one paragraph of footnotes per page), per document.
    /// How: footnote N's final paragraph mark is made hidden when footnote N+1's reference is on the same page; Word
    /// then draws N+1's text on N's line. ftnlay.dll empties N+1's own layout block so it is not drawn twice.
    /// The marks are only kept while the document is open in a Word with this add-in: they are taken off before every
    /// save (so the file is ordinary footnotes everywhere else) and while hidden text is shown (¶), and put back after.
    /// The choice is a document variable, so it travels with the file. Research: MsWordPatch\FINDINGS.md, case 2.
    /// </summary>
    public static class RunInFootnotes
    {
        public const string VariableName = "KleiKodeshRunInFootnotes";
        const int MaxPasses = 4;   // hiding marks shrinks the footnote area, which can move references: repeat

        static Application _app;
        static System.Windows.Forms.Timer _timer;
        static readonly Dictionary<Document, string> _state = new Dictionary<Document, string>();

        /// <summary>Starts watching documents. Never throws.</summary>
        public static void Start(Application app)
        {
            try
            {
                if (_app != null || app == null) return;
                _app = app;
                _app.DocumentBeforeSave += BeforeSave;
                _app.DocumentBeforeClose += (Document d, ref bool cancel) => _state.Remove(d);
                _timer = new System.Windows.Forms.Timer { Interval = 1500 };
                _timer.Tick += (s, e) => Tick();
                _timer.Start();
            }
            catch { }
        }

        public static bool IsOn(Document doc)
        {
            try { foreach (Variable v in doc.Variables) if (v.Name == VariableName) return v.Value == "1"; }
            catch { }
            return false;
        }

        /// <summary>Turns run-in on or off for the document and lays its footnotes out now.</summary>
        public static void Set(Document doc, bool on)
        {
            if (doc == null) return;
            try
            {
                if (on) doc.Variables[VariableName].Value = "1";
                else foreach (Variable v in doc.Variables) if (v.Name == VariableName) { v.Delete(); break; }
            }
            catch { try { doc.Variables.Add(VariableName, "1"); } catch { } }
            _state.Remove(doc);
            if (on) Update(doc); else Clear(doc);
        }

        static void Tick()
        {
            try
            {
                if (!FootnoteLayoutFix.IsRunInActive || _app.Documents.Count == 0) return;
                Document doc = _app.ActiveDocument;
                if (!IsOn(doc)) return;
                string key = Key(doc);
                if (_state.TryGetValue(doc, out string old) && old == key) return;
                bool saved = doc.Saved;
                Update(doc);
                _state[doc] = Key(doc);
                if (saved && !doc.Saved) doc.Saved = true;   // marks put back after a save are not an edit
            }
            catch { }   // a timer tick must never break Word
        }

        // Changes when text, footnotes or the ¶ view change: then the pages are checked again.
        static string Key(Document doc)
        {
            View v = doc.ActiveWindow.View;
            return doc.Content.End + "|" + doc.Footnotes.Count + "|" + doc.StoryRanges[WdStoryType.wdFootnotesStory].End
                + "|" + (v.ShowAll || v.ShowHiddenText);
        }

        static void BeforeSave(Document doc, ref bool saveAsUi, ref bool cancel)
        {
            // Only a plain save (Ctrl+S, AutoSave) of a file that has a path: with the Save As dialog the user may be
            // making a PDF, which must keep the run-in look (Word does not say the format here). A Save As to a
            // Word format therefore keeps the hidden marks in that file.
            try { if (!saveAsUi && !string.IsNullOrEmpty(doc.Path) && IsOn(doc)) { Clear(doc); _state.Remove(doc); } }   // the tick puts them back
            catch { }
        }

        /// <summary>Hides a footnote's final mark when the next footnote's reference is on the same page and in the
        /// same section; shows it otherwise. While hidden text is shown, all marks are shown.</summary>
        static void Update(Document doc)
        {
            View v = doc.ActiveWindow.View;
            if (v.ShowAll || v.ShowHiddenText) { Clear(doc); return; }
            int n = doc.Footnotes.Count;
            if (n < 2) { Clear(doc); return; }
            Undo(doc, () =>
            {
                // Joining can move references to another page, and back (it frees footnote room). After MaxPasses
                // only un-join, until no joined pair crosses a page: a pair left apart looks normal, a pair joined
                // across pages would print a note on the wrong page.
                for (int pass = 0; pass < MaxPasses + n; pass++)
                {
                    bool onlyUnjoin = pass >= MaxPasses;
                    var page = new int[n]; var sec = new int[n];
                    for (int i = 0; i < n; i++)
                    {
                        Range r = doc.Footnotes[i + 1].Reference;
                        page[i] = (int)r.Information[WdInformation.wdActiveEndPageNumber];
                        sec[i] = (int)r.Information[WdInformation.wdActiveEndSectionNumber];
                    }
                    bool changed = false;
                    for (int i = 0; i < n; i++)
                    {
                        bool want = i < n - 1 && page[i] == page[i + 1] && sec[i] == sec[i + 1];
                        if (onlyUnjoin && want) continue;
                        changed |= SetMark(doc, i + 1, want);
                    }
                    if (!changed) break;
                    doc.Repaginate();
                }
            });
        }

        static void Clear(Document doc)
        {
            int n = doc.Footnotes.Count;
            Undo(doc, () => { for (int i = 1; i <= n; i++) SetMark(doc, i, false); });
        }

        // Footnote i's final paragraph mark hidden or shown; true if it changed.
        static bool SetMark(Document doc, int i, bool hidden)
        {
            int end = doc.Footnotes[i].Range.End;
            Range m = doc.StoryRanges[WdStoryType.wdFootnotesStory];
            m.SetRange(end, end + 1);
            bool now = m.Font.Hidden != 0;
            if (now == hidden) return false;
            m.Font.Hidden = hidden ? 1 : 0;
            return true;
        }

        static void Undo(Document doc, System.Action work)
        {
            UndoRecord undo = doc.Application.UndoRecord;
            bool own = !undo.IsRecordingCustomRecord;
            if (own) undo.StartCustomRecord("Run-in footnotes");
            bool track = doc.TrackRevisions;
            try { if (track) doc.TrackRevisions = false; work(); }
            finally { if (track) doc.TrackRevisions = true; if (own) undo.EndCustomRecord(); }
        }
    }
}
