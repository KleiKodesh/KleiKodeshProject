using System;
using System.Collections.Generic;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// Finding a line inside ONE book when its TOC has no heading for the place: by a page
    /// marker in the text (<c>&lt;i data-overlay="Vilna Pages" data-value="19a"&gt;</c>), or
    /// by the end of the line's heRef (", <numeral>" - one line per mitzvah in the Rambam's
    /// mitzvah lists). Both read only the given book's rows (idx_line_book_index), the marker
    /// scan stops at the first match. Nothing is cached or built.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>
        /// The first lineIndex in [fromIndex, toIndex] of bookId whose text holds a page marker of
        /// <paramref name="overlay"/> with one of <paramref name="values"/>; -1 when none does.
        /// </summary>
        public int FindLineByPageMarker(int bookId, string overlay, IReadOnlyList<string> values, int fromIndex, int toIndex)
        {
            if (string.IsNullOrEmpty(overlay) || values.Count == 0 || toIndex < fromIndex) return -1;
            var needles = new string[values.Count];
            for (int i = 0; i < values.Count; i++)
                needles[i] = $"data-overlay=\"{overlay}\" data-value=\"{values[i]}\"";

            bool HasMarker(string content)
            {
                if (content.IndexOf("data-overlay=", StringComparison.Ordinal) < 0) return false;
                foreach (var needle in needles)
                    if (content.Contains(needle, StringComparison.Ordinal)) return true;
                return false;
            }
            // Stops at the first match: the stream reads no row past it.
            foreach (var (lineIndex, content) in ReadLinesInIndexRange(bookId, fromIndex, toIndex))
                if (HasMarker(content)) return lineIndex;
            return -1;
        }

        /// <summary>The first lineIndex of bookId whose heRef ends with <paramref name="suffix"/>; -1 when none.</summary>
        public int FindLineByHeRefSuffix(int bookId, string suffix)
        {
            if (string.IsNullOrEmpty(suffix)) return -1;
            // substr is exact; LIKE would fold ASCII case and treat % / _ in the suffix as wildcards.
            return ReadLineIndexByHeRefSuffix(bookId, suffix) ?? -1;
        }
    }
}
