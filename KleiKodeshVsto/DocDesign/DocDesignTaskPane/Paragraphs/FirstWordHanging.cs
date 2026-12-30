using DocDesignTaskPane.Helpers;
using Microsoft.Office.Interop.Word;
using System;
using System.Collections.Generic;

namespace DocDesignTaskPane.Paragraphs
{
    public class FirstWordHanging : PargaraphsBase
    {
        static readonly string HardBreak = "\v" + (char)160;

        /// <summary>Clean-mode marker: left indent = W + MarkerPt per window line, first-line indent = -W.</summary>
        const float MarkerPt = 0.1f;

        public void Apply(List<Style> styles, int minLineCount) => ApplyWindow(styles, minLineCount, 1);

        public void DoubleWindow(List<Style> styles, int minLineCount) => ApplyWindow(styles, minLineCount, 2);

        void ApplyWindow(List<Style> styles, int minLineCount, int lines)
        {
            Remove();
            var selectionRange = Vsto.Application.Selection.Range;

            using (new UndoRecordHelper(Properties.Strings.UndoHanging))
            {
                PrepareFootnotes(selectionRange);
                bool clean = HangingWindowPatch.HangingWindowFix.IsActive;
                var paragraphs = ValidParagraphs(Vsto.Selection.Range, styles, minLineCount);
                counter = 0;
                foreach (var paragraph in paragraphs)
                {
                    if (counter++ >= MaxSafeIterations)
                    {
                        counter = 0;
                        System.Windows.Forms.Application.DoEvents();
                    }
                    // Clean mode needs the paragraph's own left indent to be 0 (the marker lives in the indents);
                    // an indented paragraph gets the line-break method instead.
                    if (clean && Math.Abs(paragraph.LeftIndent) < 0.01f && ApplyClean(paragraph, lines))
                        continue;
                    ApplyHack(paragraph, lines);
                }
            }
        }

        /// <summary>Clean mode: a hanging indent W (to the end of the first space) plus the window marker.
        /// The hangwin patch makes the lines after the window full width. No text is added.</summary>
        static bool ApplyClean(Paragraph paragraph, int lines)
        {
            Range start = paragraph.Range;
            start.Collapse(WdCollapseDirection.wdCollapseStart);
            Range afterSpace = paragraph.Range;
            afterSpace.Collapse(WdCollapseDirection.wdCollapseStart);
            afterSpace.MoveUntil(" ");
            afterSpace.Move();
            if (afterSpace.Start >= paragraph.Range.End - 1) return false;            // no space in the paragraph
            float x0 = (float)start.Information[WdInformation.wdHorizontalPositionRelativeToTextBoundary];
            float x1 = (float)afterSpace.Information[WdInformation.wdHorizontalPositionRelativeToTextBoundary];
            float w = Math.Abs(x1 - x0);
            if (w < 1f) return false;
            w = (float)Math.Round(w * 20) / 20f;                                        // whole twips
            paragraph.FirstLineIndent = -w;
            paragraph.LeftIndent = w + MarkerPt * lines;
            return true;
        }

        void ApplyHack(Paragraph paragraph, int lines)
        {
            Range paraRange = paragraph.Range;
            paraRange.Collapse(WdCollapseDirection.wdCollapseStart);
            paraRange.MoveUntil(" ");
            paraRange.Move();
            float firstWordX = (float)paraRange.Information[WdInformation.wdHorizontalPositionRelativeToTextBoundary];

            paraRange.Select();

            Vsto.Selection.EndKey();
            Vsto.Selection.Text = HardBreak;
            Vsto.Selection.Collapse(WdCollapseDirection.wdCollapseEnd);
            float insertX = (float)Vsto.Selection.Information[WdInformation.wdHorizontalPositionRelativeToTextBoundary];
            Vsto.Selection.Previous().Font.Spacing = insertX - firstWordX;

            if (lines < 2) return;
            Vsto.Selection.EndKey();
            Vsto.Selection.Text = HardBreak;
            Vsto.Selection.Collapse(WdCollapseDirection.wdCollapseEnd);
            Vsto.Selection.Previous().Font.Spacing = insertX - firstWordX;
        }

        public void Remove(Range targetRange = null)
        {
            if (targetRange == null)
                targetRange = Vsto.Selection.Range;

            targetRange.Start = targetRange.Paragraphs.First.Range.Start;
            targetRange.End = targetRange.Paragraphs.Last.Range.End;

            // Clean-mode windows: the marker is in the indents (left + first = 0.1pt per window line). Done in every
            // mode, so a document made in clean mode can always be cleared.
            foreach (Paragraph p in targetRange.Paragraphs)
            {
                float first = p.FirstLineIndent, extra = p.LeftIndent + first;
                if (first < 0 && extra > 0.05f && extra < 0.35f
                    && Math.Abs(extra / MarkerPt - Math.Round(extra / MarkerPt)) < 0.2f)
                {
                    p.FirstLineIndent = 0;
                    p.LeftIndent = 0;
                }
            }

            // No UndoRecordHelper here: ReplaceAll is already a single native undo step,
            // and wdReplaceAll inside an open custom UndoRecord crashes Word on
            // window-formatted docs (multi-column + large character spacing).
            var find = targetRange.Find;
            find.Text = HardBreak;
            find.Replacement.Text = "";
            find.Wrap = WdFindWrap.wdFindStop;
            find.Execute(Replace: WdReplace.wdReplaceAll);
        }
    }
}
