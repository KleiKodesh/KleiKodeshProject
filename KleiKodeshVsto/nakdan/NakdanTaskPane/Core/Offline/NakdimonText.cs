using System.Collections.Generic;
using System.Text;

namespace NakdanTaskPane.Core.Offline
{
    /// <summary>
    /// Nakdimon's input and output alphabets, ported from nakdimon 0.2.1
    /// (hebrew.py + dataset.py). The model was trained on these exact tables:
    /// changing an index changes what the model reads.
    /// </summary>
    internal static class NakdimonText
    {
        public const char Rafe = 'ֿ';

        // Input ids: 0 = padding, then SPECIAL_TOKENS + VALID_LETTERS (dataset.letters_table).
        private static readonly string Letters =
            "HO5" + " !\"'(),-.:;?" + "אבגדהוזחטיךכלםמןנסעףפץצקרשת";

        // Output classes (index 0 = no mark). dataset.niqqud_table / dagesh_table / sin_table.
        public static readonly char[] Niqqud =
        {
            '\0', Rafe, 'ְ', 'ֱ', 'ֲ', 'ֳ', 'ִ', 'ֵ', 'ֶ',
            'ַ', 'ָ', 'ֹ', 'ֺ', 'ֻ', 'ּ', 'ַ',
        };
        public static readonly char[] Dagesh = { '\0', Rafe, 'ּ' };
        public static readonly char[] Sin = { '\0', Rafe, 'ׁ', 'ׂ' };

        private static readonly Dictionary<char, int> LetterIds = BuildLetterIds();

        private static Dictionary<char, int> BuildLetterIds()
        {
            var ids = new Dictionary<char, int>();
            for (int i = 0; i < Letters.Length; i++)
                ids[Letters[i]] = i + 1;
            return ids;
        }

        /// <summary>The model id of one character (hebrew.normalize, then letters_table).</summary>
        public static int ToId(char c)
        {
            return LetterIds[Normalize(c)];
        }

        private static char Normalize(char c)
        {
            // Final letters stay final: Python's normalize() has a finals-to-regular table, but its
            // first test (c in VALID_LETTERS) already returns them, so the model was trained on them.
            if (c == ' ' || c == '!' || c == '"' || c == '\'' || c == '(' || c == ')' || c == ',' ||
                c == '-' || c == '.' || c == ':' || c == ';' || c == '?' || IsHebrewLetter(c))
                return c;
            switch (c)
            {
                case '\n': case '\t': case '\r': return ' ';
                case '־': case '‒': case '–': case '—': case '―': case '−': return '-';
                case '[': return '(';
                case ']': return ')';
                case '´': case '‘': case '’': return '\'';
                case '“': case '”': case '״': return '"';
                case '…': return ',';
                case 'װ': case 'ױ': case 'ײ': return 'H';
            }
            return char.IsDigit(c) ? '5' : 'O';
        }

        public static bool IsHebrewLetter(char c) => c >= 'א' && c <= 'ת';

        // hebrew.can_dagesh / can_sin / can_niqqud: which marks a letter may take.
        public static bool CanDagesh(char c) =>
            "בגדהוזטיכלמנספצקשתךף".IndexOf(c) >= 0;

        public static bool CanSin(char c) => c == 'ש';

        public static bool CanNiqqud(char c) =>
            "אבגדהוזחטיכלמנסעפצקרשתךן".IndexOf(c) >= 0;

        /// <summary>
        /// hebrew.split_by_length: cuts the text into rows shorter than <paramref name="rowLength"/>,
        /// each ending after a space where possible. Returns the start index of every row.
        /// </summary>
        public static List<int> RowStarts(string text, int rowLength)
        {
            var starts = new List<int>();
            int rowStart = 0;
            int lastSpace = -1;          // index in text of the last space in the current row
            for (int i = 0; i < text.Length; i++)
            {
                if (text[i] == ' ' || text[i] == '\n' || text[i] == '\t' || text[i] == '\r')
                    lastSpace = i;
                if (i - rowStart + 1 == rowLength - 1)
                {
                    starts.Add(rowStart);
                    rowStart = lastSpace >= rowStart ? lastSpace + 1 : i + 1;
                    lastSpace = -1;
                }
            }
            if (rowStart < text.Length)
                starts.Add(rowStart);
            return starts;
        }

        /// <summary>One letter with the marks the model chose, in Nakdimon's order: dagesh, sin, vowel.</summary>
        public static void AppendMarked(StringBuilder sb, char letter, int dagesh, int sin, int niqqud)
        {
            sb.Append(letter);
            if (CanDagesh(letter)) AppendMark(sb, Dagesh[dagesh]);
            if (CanSin(letter)) AppendMark(sb, Sin[sin]);
            if (CanNiqqud(letter)) AppendMark(sb, Niqqud[niqqud]);
        }

        private static void AppendMark(StringBuilder sb, char mark)
        {
            if (mark != '\0' && mark != Rafe)
                sb.Append(mark);
        }
    }
}
