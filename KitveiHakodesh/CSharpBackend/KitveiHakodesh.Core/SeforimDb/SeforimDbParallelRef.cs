using System;
using System.Collections.Generic;
using System.Text;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// A line's citation (line.heRef) read as "book, part, siman, seif[, sub]": comma-separated
    /// fields, Hebrew numerals at the end. The part is every text field after the book's title
    /// (empty when the book writes none). Zayit writes some books as "book, part siman, seif"
    /// (part and siman in one field), or "book siman, seif" (in the first field, told per book by its
    /// profile): a trailing numeral is split off the last text field.
    /// Pure parsing, no data access (Core/CLAUDE.md 5: a thinking file).
    /// </summary>
    internal readonly record struct ParallelRef(string Part, int Siman, int Seif)
    {
        /// <summary>Null when the citation has no number (a heading, a title page).</summary>
        /// <param name="splitFirst">The book writes its siman inside the first field ("book siman, seif"):
        /// a trailing numeral of the title field is split off too (the profile decides it per book).</param>
        public static ParallelRef? Parse(string? heRef, bool splitFirst = false)
        {
            if (string.IsNullOrEmpty(heRef)) return null;
            var fields = new List<string>();
            foreach (string raw in heRef.Split(','))
            {
                string f = Clean(raw);
                if (f.Length > 0) fields.Add(f);
            }
            var nums = new List<int>();
            while (fields.Count > 0)
            {
                int v = HebrewNumeral(fields[^1]);
                if (v > 0) { nums.Insert(0, v); fields.RemoveAt(fields.Count - 1); continue; }
                int space = fields[^1].LastIndexOf(' ');
                // The book's own field only for a book that writes its siman there (the part, when
                // any, stays inside the title and the default part stands for it).
                if (space > 0 && (fields.Count > 1 || splitFirst))
                {
                    int tail = HebrewNumeral(fields[^1][(space + 1)..]);
                    if (tail > 0) { nums.Insert(0, tail); fields[^1] = fields[^1][..space]; }
                }
                break;
            }
            if (nums.Count == 0) return null;
            string part = fields.Count > 1 ? string.Join(" ", fields.GetRange(1, fields.Count - 1)) : "";
            return new ParallelRef(part, nums[0], nums.Count > 1 ? nums[1] : 0);
        }

        /// <summary>The first field cleaned, and that field without its trailing numeral word (null when it
        /// has none): the profile compares them over a book's lines to tell "book siman, seif".</summary>
        public static (string Field, string? Stem)? FirstField(string? heRef)
        {
            if (string.IsNullOrEmpty(heRef)) return null;
            string f = Clean(heRef.Split(',')[0]);
            if (f.Length == 0) return null;
            int space = f.LastIndexOf(' ');
            return (f, space > 0 && HebrewNumeral(f[(space + 1)..]) > 0 ? f[..space] : null);
        }

        /// <summary>Cantillation and vowels, quote marks and maqaf out; spaces collapsed.</summary>
        internal static string Clean(string s)
        {
            var sb = new StringBuilder(s.Length);
            bool space = false;
            foreach (char ch in s)
            {
                if (ch >= '֑' && ch <= 'ׇ' && ch != '־') continue;
                if (ch is '"' or '\'' or '׳' or '״' or '’' or '”' or '`') continue;
                if (ch == '־' || char.IsWhiteSpace(ch)) { space = sb.Length > 0; continue; }
                if (space) { sb.Append(' '); space = false; }
                sb.Append(ch);
            }
            return sb.ToString();
        }

        private static readonly string[] Ones = { "", "א", "ב", "ג", "ד", "ה", "ו", "ז", "ח", "ט" };
        private static readonly string[] Tens = { "", "י", "כ", "ל", "מ", "נ", "ס", "ע", "פ", "צ" };
        private static readonly string[] Hundreds = { "", "ק", "ר", "ש", "ת", "תק", "תר", "תש", "תת", "תתק" };

        private static int LetterValue(char ch) => ch switch
        {
            >= 'א' and <= 'ט' => ch - 'א' + 1,
            'י' => 10, 'כ' => 20, 'ל' => 30, 'מ' => 40, 'נ' => 50,
            'ס' => 60, 'ע' => 70, 'פ' => 80, 'צ' => 90,
            'ק' => 100, 'ר' => 200, 'ש' => 300, 'ת' => 400,
            _ => 0,
        };

        /// <summary>1-999 written the canonical way (15 = tet-vav, 16 = tet-zayin), else 0.</summary>
        internal static int HebrewNumeral(string word)
        {
            if (word.Length == 0 || word.Length > 5) return 0;
            int value = 0;
            foreach (char ch in word)
            {
                int v = LetterValue(ch);
                if (v == 0) return 0;
                value += v;
            }
            if (value <= 0 || value >= 1000) return 0;
            int r = value % 100;
            string tail = r == 15 ? "טו" : r == 16 ? "טז" : Tens[r / 10] + Ones[r % 10];
            return string.Equals(Hundreds[value / 100] + tail, word, StringComparison.Ordinal) ? value : 0;
        }
    }
}
