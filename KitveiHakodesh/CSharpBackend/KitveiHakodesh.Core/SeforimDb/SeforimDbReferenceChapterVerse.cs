namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The chapter and verse of a line's reference text ("בראשית, יז, י" / "רמב"ן על בראשית,  יז, ד, א"):
    /// the first two parts after the book title, read as Hebrew numerals. Null when they are not
    /// numerals (a Talmud folio, a plain book), so the caller keeps its other rules.
    /// THINKING only.
    /// </summary>
    internal static class ReferenceChapterVerse
    {
        public static (int Chapter, int Verse)? Parse(string? heRef)
        {
            if (string.IsNullOrWhiteSpace(heRef)) return null;
            string[] parts = heRef.Split(',');
            if (parts.Length < 3) return null;
            // parts[0] is the title; a commentary's reference has an empty-looking gap after it.
            int? chapter = null, verse = null;
            for (int i = 1; i < parts.Length && verse == null; i++)
            {
                string part = parts[i].Trim();
                if (part.Length == 0) continue;
                int? n = HebrewNumeral(part);
                if (n == null) return null;
                if (chapter == null) chapter = n; else verse = n;
            }
            return chapter == null || verse == null ? null : (chapter.Value, verse.Value);
        }

        private static int? HebrewNumeral(string text)
        {
            int total = 0;
            foreach (char c in text)
            {
                if (c is '"' or '\'' or '׳' or '״') continue;
                int v = Value(c);
                if (v == 0) return null;
                total += v;
            }
            return total == 0 ? null : total;
        }

        private static int Value(char c) => c switch
        {
            'א' => 1, 'ב' => 2, 'ג' => 3, 'ד' => 4, 'ה' => 5, 'ו' => 6, 'ז' => 7, 'ח' => 8, 'ט' => 9,
            'י' => 10, 'כ' or 'ך' => 20, 'ל' => 30, 'מ' or 'ם' => 40, 'נ' or 'ן' => 50, 'ס' => 60, 'ע' => 70,
            'פ' or 'ף' => 80, 'צ' or 'ץ' => 90, 'ק' => 100, 'ר' => 200, 'ש' => 300, 'ת' => 400,
            _ => 0,
        };
    }
}
