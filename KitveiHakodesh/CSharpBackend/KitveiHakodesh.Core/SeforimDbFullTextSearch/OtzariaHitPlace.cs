using System;
using System.Collections.Generic;
using KitveiHakodesh.SeforimDbReading.OtzariaIndex;
using MessagePack;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>Where a hit's marked words stand in its stored line (<see cref="OtzariaHitPlace"/>).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class FtsHitPlace
    {
        /// <summary>The first footnote of the line (line_note.noteIndex) holding a marked word; -1 = none.</summary>
        public int NoteIndex { get; set; } = -1;
        /// <summary>The marks standing in the line itself: (start, length, termId) triples over its raw text.</summary>
        public int[] Marks { get; set; } = Array.Empty<int>();
    }

    /// <summary>
    /// Otzaria's index reads a line and its footnotes as one text (<see cref="OtzariaNoteLayout.LaidOutText"/>: the
    /// line with every footnote marker's and body's content cut out, then those contents), so a hit's marks count in
    /// that text. A book shows the stored line, its footnotes apart: this maps the marks back, by walking the same
    /// layout. Text a layout step changed cannot be followed: then no mark is given (never a wrong word).
    /// </summary>
    internal static class OtzariaHitPlace
    {
        private const string BodyOpen = "<i class=\"footnote\">", BodyClose = "</i>";
        /// <summary>In noteAt: the tags around a footnote body, in neither the line nor the footnote. The engine's
        /// mark of a word the tag stands right after takes the tag too (an inline tag does not end a word): that
        /// word is the line's.</summary>
        private const int AroundBody = -2;

        /// <param name="line">The stored line.</param>
        /// <param name="notes">Its footnotes in noteIndex order, as the index's text was laid out with them.</param>
        /// <param name="noteIndexes">Each one's noteIndex.</param>
        /// <param name="marks">(start, length, termId) triples over the laid-out text.</param>
        public static FtsHitPlace Of(string line, IReadOnlyList<OtzariaLineNote> notes, IReadOnlyList<int> noteIndexes, IReadOnlyList<int> marks)
        {
            string html = OtzariaNoteLayout.RehydrateLineNotes(line, notes) ?? line;
            var toHtml = LaidOutToHtml(html);
            var place = new FtsHitPlace();
            if (toHtml.Length != OtzariaNoteLayout.LaidOutText(line, notes).Length) return place;
            if (!HtmlToLine(html, line, notes, out int[] toLine, out int[] noteAt)) return place;

            var inLine = new List<int>();
            for (int m = 0; m + 2 < marks.Count; m += 3)
            {
                int runStart = -1, runEnd = -1;   // the mark's current run in the line
                for (int i = Math.Max(0, marks[m]); i < marks[m] + marks[m + 1] && i < toHtml.Length; i++)
                {
                    int at = toHtml[i];
                    if (at < 0 || noteAt[at] == AroundBody) continue;
                    if (noteAt[at] >= 0)
                    {
                        if (place.NoteIndex < 0 && noteAt[at] < noteIndexes.Count) place.NoteIndex = noteIndexes[noteAt[at]];
                        continue;
                    }
                    int c = toLine[at];
                    if (c == runEnd) { runEnd++; continue; }
                    if (runEnd > runStart) inLine.AddRange(new[] { runStart, runEnd - runStart, marks[m + 2] });
                    runStart = c;
                    runEnd = c + 1;
                }
                if (runEnd > runStart) inLine.AddRange(new[] { runStart, runEnd - runStart, marks[m + 2] });
            }
            place.Marks = inLine.ToArray();
            return place;
        }

        /// <summary>Each character of the laid-out text: its place in <paramref name="html"/>, -1 for a separator.
        /// The text is the html with each footnote range's content replaced by one space, then every range's
        /// content after one separator - a part break or, for footnotes standing together, a space.</summary>
        private static int[] LaidOutToHtml(string html)
        {
            var ranges = OtzariaNoteLayout.FootnoteRanges(html);
            var map = new List<int>(html.Length + 2 * ranges.Count);
            int last = 0;
            foreach (var (start, end) in ranges)
            {
                for (int i = last; i < start; i++) map.Add(i);
                map.Add(-1);
                last = end;
            }
            for (int i = last; i < html.Length; i++) map.Add(i);
            foreach (var (start, end) in ranges)
            {
                map.Add(-1);
                for (int i = start; i < end; i++) map.Add(i);
            }
            return map.ToArray();
        }

        /// <summary>Each character of <paramref name="html"/> - the line with its footnote bodies put in - as its place
        /// in the line, or the footnote (its order in <paramref name="notes"/>) it belongs to, or <see cref="AroundBody"/>.</summary>
        private static bool HtmlToLine(string html, string line, IReadOnlyList<OtzariaLineNote> notes, out int[] toLine, out int[] noteAt)
        {
            toLine = new int[html.Length];
            noteAt = new int[html.Length];
            for (int i = 0; i < noteAt.Length; i++) noteAt[i] = -1;
            bool put = html.Length != line.Length;   // bodies were put in
            var used = new bool[notes.Count];
            int j = 0, at = 0;
            bool half = false;   // between the halves of a pair a body was put into: each half reads as U+FFFD
            while (j < html.Length)
            {
                int note = put ? BodyAt(html, j, notes, used) : -1;
                if (note >= 0)
                {
                    used[note] = true;
                    int body = j + BodyOpen.Length, bodyEnd = body + notes[note].Body.Length;
                    for (; j < bodyEnd + BodyClose.Length; j++) { noteAt[j] = j >= body && j < bodyEnd ? note : AroundBody; toLine[j] = at; }
                    continue;
                }
                if (at >= line.Length) return false;
                toLine[j] = at;
                if (html[j] == line[at] && !half) { at++; j++; continue; }
                if (!put || html[j] != '\uFFFD' || !char.IsHighSurrogate(line[at])) return false;
                if (half) at += 2;
                half = !half;
                j++;
            }
            return at == line.Length && !half;
        }

        private static int BodyAt(string html, int at, IReadOnlyList<OtzariaLineNote> notes, bool[] used)
        {
            if (string.CompareOrdinal(html, at, BodyOpen, 0, BodyOpen.Length) != 0) return -1;
            int body = at + BodyOpen.Length;
            for (int n = 0; n < notes.Count; n++)
            {
                string text = notes[n].Body;
                if (!used[n] && string.CompareOrdinal(html, body, text, 0, text.Length) == 0
                    && string.CompareOrdinal(html, body + text.Length, BodyClose, 0, BodyClose.Length) == 0) return n;
            }
            return -1;
        }
    }
}
