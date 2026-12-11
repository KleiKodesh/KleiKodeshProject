using DocDesignTaskPane.Helpers;
using Microsoft.Office.Interop.Word;
using System;
using System.Collections.Generic;
using System.Linq;

namespace DocDesignTaskPane.Columns
{
    /// <summary>
    /// Clean "align columns": snaps every page so its columns end on one line. The target is the top of the footnote
    /// area (separator), or the bottom margin when the page has no footnotes. The gap of each column is spread over
    /// the space between its lines (exact line spacing) and, twice as much, between its paragraphs (space before).
    /// The last page of a section (and of the document) is balanced only: its columns end with the longest one.
    /// Measured from Word's own layout (Pages.Rectangles.Lines), in process. Spacing is reset to the paragraph
    /// style's values first, so running it again after edits starts from the natural layout.
    /// </summary>
    public static class SnapColumns
    {
        class LineInfo { public float Top, Height; public Paragraph Para; public int ParaStart, ParaEnd, Start, End; }

        class Column
        {
            public float Left, Right;
            public List<LineInfo> Lines = new List<LineInfo>();
            public float Target = float.MaxValue;
            public float NaturalBottom;
        }

        /// <summary>A column may stretch by at most this many line heights; more is left alone (a page Word
        /// broke early on purpose: keep-with-next, a table, a page break).</summary>
        public static float MaxStretchLines { get; set; } = 2.5f;

        /// <summary>Per-page decisions of the last run (diagnostics).</summary>
        public static System.Text.StringBuilder Log = new System.Text.StringBuilder();

        /// <param name="before">Document changes to make first, inside the same undo step (one Ctrl+Z undoes all).</param>
        public static void Apply(Document doc, Range scope, System.Action before = null)
        {
            var total = System.Diagnostics.Stopwatch.StartNew();
            ApplyCore(doc, scope, before);
            Log.Append("after undo/unfreeze " + total.ElapsedMilliseconds + "ms; ");
        }

        static void ApplyCore(Document doc, Range scope, System.Action before)
        {
            Window win = doc.ActiveWindow;
            WdViewType view = win.View.Type;
            if (view != WdViewType.wdPrintView) win.View.Type = WdViewType.wdPrintView;   // pages exist only in print layout
            try
            {
            using (new ScreenFreeze())
            using (new UndoRecordHelper(Properties.Strings.UndoAlignColumns))
            {
                Log.Clear();
                before?.Invoke();
                var sw = System.Diagnostics.Stopwatch.StartNew();
                ResetSpacing(scope);
                Log.Append("reset " + sw.ElapsedMilliseconds + "ms; ");
                doc.Repaginate();
                Log.Append("repag " + sw.ElapsedMilliseconds + "ms; ");
                int first = (int)scope.Characters.First.Information[WdInformation.wdActiveEndPageNumber];
                int last = (int)scope.Characters.Last.Information[WdInformation.wdActiveEndPageNumber];
                Pane pane = win.Panes[1];
                for (int p = first; p <= last && p <= pane.Pages.Count; p++)
                {
                    try
                    {
                        long t0 = sw.ElapsedMilliseconds;
                        SnapPage(doc, pane, p, true);
                        Log.Append("[" + (sw.ElapsedMilliseconds - t0) + "ms] ");
                        t0 = sw.ElapsedMilliseconds;
                        SnapPage(doc, pane, p, false);
                        Log.Append("[b " + (sw.ElapsedMilliseconds - t0) + "ms] ");   // second pass: correct rounding with space before only
                    }
                    catch { }
                    if (p % 10 == 0) System.Windows.Forms.Application.DoEvents();
                }
                Log.Append("loop end " + sw.ElapsedMilliseconds + "ms; ");
            }
            }
            finally { if (view != WdViewType.wdPrintView) win.View.Type = view; }
        }

        static void ResetSpacing(Range scope)
        {
            foreach (Paragraph para in scope.Paragraphs)
            {
                try
                {
                    ParagraphFormat st = ((Style)para.get_Style()).ParagraphFormat;
                    ParagraphFormat pf = para.Format;
                    if (pf.SpaceBefore != st.SpaceBefore) pf.SpaceBefore = st.SpaceBefore;
                    if (pf.SpaceAfter != st.SpaceAfter) pf.SpaceAfter = st.SpaceAfter;
                    if (pf.LineSpacingRule != st.LineSpacingRule) pf.LineSpacingRule = st.LineSpacingRule;
                    if (pf.LineSpacing != st.LineSpacing) pf.LineSpacing = st.LineSpacing;
                }
                catch { }
            }
        }

        static List<Column> Measure(Document doc, Pane pane, int pageNumber, out bool lastOfSection)
        {
            Page page = pane.Pages[pageNumber];
            var cols = new List<Column>();
            var lowerTops = new List<(float left, float right, float top)>();
            // A page can hold the end of one section and the start of the next (continuous break, e.g. a one-column
            // heading above two-column text). Only the page's last section is snapped: its columns reach the bottom.
            Section section = null;
            var mains = new List<(Rectangle r, int sec)>();
            foreach (Rectangle r in page.Rectangles)
            {
                WdStoryType story;
                try { story = r.Range.StoryType; } catch { continue; }
                if (story != WdStoryType.wdMainTextStory)
                {
                    if (story == WdStoryType.wdFootnotesStory || story == WdStoryType.wdFootnoteSeparatorStory
                        || story == WdStoryType.wdFootnoteContinuationSeparatorStory)
                        lowerTops.Add((r.Left, r.Left + r.Width, r.Top));
                    continue;
                }
                Sections ss = r.Range.Sections;
                Section s = ss[ss.Count];
                if (section == null || s.Index > section.Index) section = s;
                mains.Add((r, s.Index));
            }
            foreach (var (r, sec) in mains)
            {
                if (sec != section.Index) continue;
                Column col = cols.FirstOrDefault(c => Math.Abs(c.Left - r.Left) < 2);
                if (col == null) { col = new Column { Left = r.Left, Right = r.Left + r.Width }; cols.Add(col); }
                foreach (Line l in r.Lines)
                {
                    Range lr = l.Range;
                    Paragraph para = lr.Paragraphs[1];
                    col.Lines.Add(new LineInfo { Top = l.Top, Height = l.Height, Para = para, ParaStart = para.Range.Start, ParaEnd = para.Range.End, Start = lr.Start, End = lr.End });
                }
            }

            float bottomMargin = section == null ? float.MaxValue : section.PageSetup.PageHeight - section.PageSetup.BottomMargin;
            foreach (Column c in cols)
            {
                c.Lines.Sort((a, b) => a.Top.CompareTo(b.Top));
                c.Target = bottomMargin;
                foreach (var t in lowerTops)
                    if (t.left < c.Right && t.right > c.Left && t.top > (c.Lines.Count > 0 ? c.Lines[0].Top : 0))
                        c.Target = Math.Min(c.Target, t.top);
                if (c.Lines.Count == 0) continue;
                LineInfo lastLine = c.Lines[c.Lines.Count - 1];
                float bottom = lastLine.Top + lastLine.Height;
                if (lastLine.End >= lastLine.ParaEnd) bottom -= lastLine.Para.SpaceAfter;   // a paragraph's space after may hang below
                c.NaturalBottom = bottom;
            }

            // Last page of the section: the next page starts another section, or there is none.
            lastOfSection = true;
            if (section != null && pageNumber < pane.Pages.Count)
            {
                try
                {
                    foreach (Rectangle r in pane.Pages[pageNumber + 1].Rectangles)
                    {
                        Range rr = r.Range;
                        if (rr.StoryType != WdStoryType.wdMainTextStory) continue;
                        lastOfSection = rr.Sections[1].Index != section.Index;
                        break;
                    }
                }
                catch { }
            }
            return cols.Where(c => c.Lines.Count > 0).ToList();
        }

        static void SnapPage(Document doc, Pane pane, int pageNumber, bool lines)
        {
            var cols = Measure(doc, pane, pageNumber, out bool lastOfSection);
            if (cols.Count == 0) return;
            // A section's last page is balanced by Word itself (continuous break); stretching makes it re-balance.
            if (lastOfSection) { Log.Append("p" + pageNumber + " last: skip; "); return; }
            float target = lastOfSection ? cols.Max(c => c.NaturalBottom) : cols.Min(c => c.Target);
            Log.Append("p" + pageNumber + (lines ? "" : "b") + (lastOfSection ? " last" : "") + " T=" + target.ToString("0.#") + " ");
            foreach (Column c in cols) Log.Append("(L" + c.Left.ToString("0") + " n" + c.Lines.Count + " bot" + c.NaturalBottom.ToString("0.#") + " tgt" + c.Target.ToString("0.#") + " pitch" + Pitch(c).ToString("0.#") + ") ");
            Log.Append("; ");
            var done = new HashSet<int>();   // paragraphs whose line spacing is already set (split over two columns)
            foreach (Column c in cols)
            {
                float gap = target - c.NaturalBottom;
                if (Math.Abs(gap) < 0.25f) continue;
                float pitch = Pitch(c);
                if (gap < 0 || gap > MaxStretchLines * pitch) continue;

                // Word does not let space after hang below the column: a paragraph that ends at the bottom gets none
                // (it is invisible there), or filling the column would push its last line out.
                LineInfo lastLine = c.Lines[c.Lines.Count - 1];
                if (lines && lastLine.End >= lastLine.ParaEnd && lastLine.Para.SpaceAfter > 0) lastLine.Para.SpaceAfter = 0;
                gap -= 0.5f;   // safety: rounding must never push the last line into the next column
                // Only paragraphs that lie entirely in this column get new line spacing: a paragraph that continues
                // into another column (or page) would move lines there too.
                var whole = new HashSet<int>();
                foreach (var g in c.Lines.GroupBy(l => l.ParaStart))
                    if (g.Any(l => l.Start <= l.ParaStart) && g.Any(l => l.End >= l.ParaEnd)) whole.Add(g.Key);
                // Stretched line spacing makes every line of the paragraph taller, its first and last too, so each such
                // line takes one unit; each gap between paragraphs takes two.
                int lineGaps = 0, paraGaps = 0;
                for (int i = 0; i < c.Lines.Count; i++)
                {
                    if (i > 0 && c.Lines[i].ParaStart != c.Lines[i - 1].ParaStart) paraGaps++;
                    if (lines && whole.Contains(c.Lines[i].ParaStart) && c.Lines.Count(l => l.ParaStart == c.Lines[i].ParaStart) > 1) lineGaps++;
                }
                if (lineGaps + paraGaps == 0) continue;
                float unit = gap / (lineGaps + 2f * paraGaps);

                for (int i = 1; i < c.Lines.Count; i++)
                {
                    LineInfo cur = c.Lines[i], prev = c.Lines[i - 1];
                    if (cur.ParaStart != prev.ParaStart)
                    {
                        // Word uses the larger of the space after above and the space before below (they do not add:
                        // VERIFIED on bug.docx, 2026-12-11), so the addition goes on top of the larger one.
                        cur.Para.SpaceBefore = Math.Max(prev.Para.SpaceAfter, cur.Para.SpaceBefore) + 2f * unit;
                    }
                    else if (lines && whole.Contains(cur.ParaStart) && !done.Contains(cur.ParaStart))
                    {
                        done.Add(cur.ParaStart);
                        // Scale the paragraph's own spacing (keeps Word's baseline placement and sub-point precision).
                        ParagraphFormat pf = cur.Para.Format;
                        float factor = (pitch + unit) / pitch;
                        if (pf.LineSpacingRule == WdLineSpacing.wdLineSpaceSingle || pf.LineSpacingRule == WdLineSpacing.wdLineSpace1pt5
                            || pf.LineSpacingRule == WdLineSpacing.wdLineSpaceDouble || pf.LineSpacingRule == WdLineSpacing.wdLineSpaceMultiple)
                        {
                            float lines0 = pf.LineSpacing;   // points; 12 = single
                            pf.LineSpacingRule = WdLineSpacing.wdLineSpaceMultiple;
                            pf.LineSpacing = lines0 * factor;
                        }
                        else
                            pf.LineSpacing = pf.LineSpacing * factor;   // exact / at least: scale the value
                    }
                }
            }
        }

        static float Pitch(Column c)
        {
            var d = new List<float>();
            for (int i = 1; i < c.Lines.Count; i++)
                if (c.Lines[i].ParaStart == c.Lines[i - 1].ParaStart) d.Add(c.Lines[i].Top - c.Lines[i - 1].Top);
            if (d.Count == 0) return c.Lines[0].Height;
            d.Sort();
            return d[d.Count / 2];
        }
    }
}
