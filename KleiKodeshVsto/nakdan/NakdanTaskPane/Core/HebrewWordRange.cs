using Word = Microsoft.Office.Interop.Word;

namespace NakdanTaskPane.Core
{
    /// <summary>
    /// One Hebrew word of the document as the reader sees it. Word's own unit (wdWord) ends at a gershayim: an acronym is three
    /// units, its letters, the mark and the last letter (checked in Word 16), so a voweling of the whole acronym put in place of
    /// one of them left the rest standing after it.
    /// </summary>
    internal static class HebrewWordRange
    {
        private const string DoubleQuotes = "\"״“”„";
        private const string Quotes = DoubleQuotes + "'׳‘’";
        private const string Maqaf = "־";

        /// <summary>Hebrew letters, their marks (U+0591-U+05C7), and what stands inside a word: quote marks and a maqaf.</summary>
        private static readonly string WordCharacters = Characters('\u05D0', '\u05EA') + Characters('\u05EF', '\u05F2') + Characters('\u0591', '\u05BD')
            + "\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7" + Quotes + Maqaf;

        private static string Characters(char first, char last)
        {
            var text = new System.Text.StringBuilder();
            for (char c = first; c <= last; c++) text.Append(c);
            return text.ToString();
        }

        /// <summary>The whole word at <paramref name="range"/> (a caret or a selection), without the quote marks around it; null when there is no Hebrew word there or more than one.</summary>
        public static Word.Range At(Word.Range range)
        {
            Word.Range word = range.Duplicate;
            word.Expand(Word.WdUnits.wdWord);
            // to the unit's first and last characters of a word, then on from there to both ends of the whole word
            string text = word.Text ?? string.Empty;
            int lead = 0, trail = 0;
            while (lead < text.Length && WordCharacters.IndexOf(text[lead]) < 0) lead++;
            if (lead == text.Length) return null;
            while (WordCharacters.IndexOf(text[text.Length - 1 - trail]) < 0) trail++;
            word.SetRange(word.Start + lead, word.End - trail);
            word.MoveStartWhile(WordCharacters, Word.WdConstants.wdBackward);
            word.MoveEndWhile(WordCharacters, Word.WdConstants.wdForward);

            bool hasLetter = false;
            foreach (char c in word.Text ?? string.Empty)
            {
                if (WordCharacters.IndexOf(c) < 0) return null;
                if (c >= '\u05D0' && c <= '\u05EA') hasLetter = true;
            }
            if (!hasLetter) return null;
            word.MoveStartWhile(Quotes + Maqaf, Word.WdConstants.wdForward);
            word.MoveEndWhile(DoubleQuotes + Maqaf, Word.WdConstants.wdBackward);      // a geresh at the end is the word's own
            return word;
        }

        /// <summary>The next / previous word that holds a letter, whole, without the spaces after it; null at the document's end / start.</summary>
        public static Word.Range Adjacent(Word.Range range, bool forward)
        {
            Word.Range from = At(range) ?? range;
            int start = from.Start, end = from.End;
            Word.Range unit = range.Duplicate;
            for (int i = 0; i < 20; i++)
            {
                unit = forward ? unit.Next(Word.WdUnits.wdWord, 1) : unit.Previous(Word.WdUnits.wdWord, 1);
                if (unit == null) return null;
                if (forward ? unit.Start < end : unit.End > start) continue;      // still in the word we stand on
                foreach (char c in unit.Text ?? string.Empty)
                {
                    if (!char.IsLetter(c)) continue;
                    Word.Range whole = At(unit);
                    if (whole != null) return whole;
                    unit.MoveEndWhile(" \u00A0", Word.WdConstants.wdBackward);
                    return unit;
                }
            }
            return null;
        }
    }
}
