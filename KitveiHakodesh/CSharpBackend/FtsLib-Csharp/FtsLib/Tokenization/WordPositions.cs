using System.Collections.Generic;

namespace FtsLib.Tokenization
{
    /// <summary>
    /// The words of a text with the positions the index gives them: the engine's tokenizer is this scanner (one word model), so
    /// position N here is the word the index's position N names. A host maps an engine hit's matched positions to places in the
    /// text it indexed (e.g. a PDF page's text to the words' boxes on the page).
    /// </summary>
    public static class WordPositions
    {
        /// <summary>One word: its index position (0-based; the second reading of a paired word shares the first's), and its raw
        /// range in the text, <see cref="Start"/> at its first letter, <see cref="End"/> just past the separator that ended it.</summary>
        public readonly struct Word
        {
            public Word(int position, int start, int end) { Position = position; Start = start; End = end; }
            public int Position { get; }
            public int Start { get; }
            public int End { get; }
        }

        /// <summary>The words of <paramref name="text"/> in text order.</summary>
        public static List<Word> Of(string text)
        {
            var words = new List<Word>();
            foreach (TextToken token in new TokenStream().Tokenize(text))
                words.Add(new Word(token.Position, token.RawStart, token.RawEnd));
            return words;
        }
    }
}
