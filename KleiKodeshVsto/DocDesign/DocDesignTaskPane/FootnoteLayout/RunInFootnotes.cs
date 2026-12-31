using Microsoft.Office.Interop.Word;
using System;

namespace DocDesignTaskPane.FootnoteLayout
{
    /// <summary>
    /// Run-in footnotes (one paragraph of footnotes per page), per document.
    /// How: footnote N's final paragraph mark is made hidden when footnote N+1's reference is on the same page; Word
    /// then draws N+1's text on N's line. The ftnlay patch widens the first note's layout block over the joined notes and
    /// empties their own blocks, so nothing is drawn twice. With hidden text shown (¶) the notes look ordinary.
    /// The marks are set only when the user turns run-in on, and again just before every save and print (edits move
    /// references between pages): never in the background, so the user's Undo list holds only their own actions.
    /// The marks stay in the file; the pane warns what the file looks like without the add-in.
    /// The choice is a document variable, so it travels with the file. Research: MsWordPatch\FINDINGS.md, case 2.
    /// </summary>
    public static class RunInFootnotes
    {
        public const string VariableName = "KleiKodeshRunInFootnotes";
        const int MaxPasses = 4;   // hiding marks frees footnote room, which can move references: repeat

        static Application _app;

        /// <summary>Starts watching saves and prints. Never throws.</summary>
        public static void Start(Application app)
        {
            try
            {
                if (_app != null || app == null) return;
                _app = app;
                _app.DocumentBeforeSave += (Document d, ref bool ui, ref bool cancel) => Refresh(d);
                _app.DocumentBeforePrint += (Document d, ref bool cancel) => Refresh(d);
            }
            catch { }
        }

        public static bool IsOn(Document doc)
        {
            try { foreach (Variable v in doc.Variables) if (v.Name == VariableName) return v.Value == "1"; }
            catch { }
            return false;
        }

        /// <summary>Turns run-in on or off for the document and lays its footnotes out now (one Undo step).</summary>
        public static void Set(Document doc, bool on)
        {
            if (doc == null) return;
            Undo(doc, () =>
            {
                Variable found = null;
                foreach (Variable v in doc.Variables) if (v.Name == VariableName) { found = v; break; }
                if (on) { if (found != null) found.Value = "1"; else doc.Variables.Add(VariableName, "1"); Update(doc); }
                else { found?.Delete(); Clear(doc); }
            });
        }

        /// <summary>Brings the marks up to date for the current pages now (the pane's button; one Undo step).</summary>
        public static void UpdateNow(Document doc)
        {
            if (doc != null && FootnoteLayoutFix.IsRunInActive && IsOn(doc)) Undo(doc, () => Update(doc));
        }

        /// <summary>Brings the marks up to date for the current pages (before a save or print).</summary>
        static void Refresh(Document doc)
        {
            try { if (FootnoteLayoutFix.IsRunInActive && IsOn(doc)) Undo(doc, () => Update(doc)); }
            catch { }   // must never stop a save or print
        }

        /// <summary>Hides a footnote's final mark when the next footnote's reference is on the same page and in the
        /// same section; shows it otherwise.</summary>
        static void Update(Document doc)
        {
            int n = doc.Footnotes.Count;
            if (n < 2) { Clear(doc); return; }
            // After MaxPasses only un-join, until no joined pair crosses a page: a pair left apart looks normal, a
            // pair joined across pages would print a note on the wrong page.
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
        }

        static void Clear(Document doc)
        {
            int n = doc.Footnotes.Count;
            for (int i = 1; i <= n; i++) SetMark(doc, i, false);
        }

        /// <summary>Gap before the next note's number when joined, as a share of the font size (one em).
        /// Made by widening the note's last character (formatting only, no text added); taken off when not joined.</summary>
        const float GapEm = 1.0f;   // typesetting standard for run-in notes: 1 em of the note font (LaTeX manyfoot \footglue, bigfoot)

        // Footnote i's final paragraph mark hidden (joined, with the gap) or shown (gap removed); true if it changed.
        static bool SetMark(Document doc, int i, bool hidden)
        {
            Range note = doc.Footnotes[i].Range;
            int end = note.End;
            Range m = doc.StoryRanges[WdStoryType.wdFootnotesStory];
            m.SetRange(end, end + 1);
            bool wasHidden = m.Font.Hidden != 0;
            Range last = null;
            float gap = 0;
            if (end > note.Start)
            {
                last = doc.StoryRanges[WdStoryType.wdFootnotesStory];
                last.SetRange(end - 1, end);
                gap = hidden ? (float)System.Math.Round(last.Font.Size * GapEm * 2) / 2 : 0;
                if (gap < 0) gap = 0;   // mixed sizes (Size = 9999999): none
            }
            bool gapOk = last == null || last.Font.Spacing == gap || (!hidden && !wasHidden);
            if (wasHidden == hidden && gapOk) return false;
            if (last != null && (hidden || wasHidden)) last.Font.Spacing = gap;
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
