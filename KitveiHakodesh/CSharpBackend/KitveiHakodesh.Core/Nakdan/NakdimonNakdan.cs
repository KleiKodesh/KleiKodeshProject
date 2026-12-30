using System.Text;

namespace KitveiHakodesh.Core.Nakdan
{
    /// <summary>
    /// Offline nikud with the Nakdimon model: whole texts, and alternative vowelings for one word.
    /// Modern Hebrew only (no genres), no meteg, no qamats qatan. Served to the Word add-in's
    /// Nakdan pane by the service ops nakdanVowelize / nakdanWordOptions.
    /// </summary>
    public static class NakdimonNakdan
    {
        private const int RowsPerRun = 64;   // a cancel or progress step every ~5,000 characters

        /// <summary>
        /// Vowels for <paramref name="text"/> (undotted). The result is the same text with marks
        /// after each Hebrew letter; every other character is kept as is.
        /// </summary>
        public static string Vowelize(string text, CancellationToken cancellationToken)
        {
            if (string.IsNullOrEmpty(text))
                return text;

            NakdimonModel model = NakdimonModel.Get();
            List<int> starts = NakdimonText.RowStarts(text, NakdimonModel.RowLength);
            var sb = new StringBuilder(text.Length * 2);

            for (int first = 0; first < starts.Count; first += RowsPerRun)
            {
                cancellationToken.ThrowIfCancellationRequested();
                int rows = Math.Min(RowsPerRun, starts.Count - first);
                NakdimonModel.Scores scores = model.Run(BuildIds(text, starts, first, rows), rows);

                for (int r = 0; r < rows; r++)
                {
                    int start = starts[first + r];
                    int end = RowEnd(starts, first + r, text.Length);
                    for (int i = start; i < end; i++)
                    {
                        char c = text[i];
                        if (!NakdimonText.IsHebrewLetter(c)) { sb.Append(c); continue; }
                        int pos = r * NakdimonModel.RowLength + (i - start);
                        NakdimonText.AppendMarked(sb, c,
                            ArgMax(scores.Dagesh, pos, 3), ArgMax(scores.Sin, pos, 4), ArgMax(scores.Niqqud, pos, 16));
                    }
                }
            }
            return sb.ToString();
        }

        /// <summary>
        /// Up to <paramref name="max"/> vowelings of the word of <paramref name="length"/> characters at
        /// <paramref name="offset"/> in <paramref name="context"/> (which may carry nikud), most likely first.
        /// Each option takes the place of exactly those characters: the caller alone says where the word ends
        /// (an acronym's quote mark is inside it, a comma after it is not). The model scores each letter's
        /// marks on their own, so a combination is not always a real word.
        /// </summary>
        public static List<string> WordOptions(string context, int offset, int length, int max = 10)
        {
            var result = new List<string>();
            if (string.IsNullOrEmpty(context) || offset < 0 || length <= 0 || offset > context.Length - length)
                return result;

            // Undotted copy of the context, and where the word sits in it.
            var plain = new StringBuilder(context.Length);
            int wordStart = 0, wordEnd = 0;
            for (int i = 0; i < context.Length; i++)
            {
                if (i == offset) wordStart = plain.Length;
                if (!IsMark(context[i]))
                    plain.Append(context[i]);
                if (i == offset + length - 1) wordEnd = plain.Length;
            }
            string text = plain.ToString();
            if (wordEnd == wordStart || wordEnd - wordStart > NakdimonModel.RowLength - 2)
                return result;      // longer than the model reads at once: no option could hold the whole word

            // Run only the row(s) around the word: a window of the context, the word in the middle.
            int windowStart = Math.Max(0, wordStart - (NakdimonModel.RowLength - 2 - (wordEnd - wordStart)) / 2);
            while (windowStart > 0 && windowStart < wordStart && !char.IsWhiteSpace(text[windowStart - 1])) windowStart++;
            int windowEnd = Math.Min(text.Length, windowStart + NakdimonModel.RowLength - 2);
            if (windowEnd < wordEnd) { windowStart = wordStart; windowEnd = wordEnd; }
            string window = text.Substring(windowStart, windowEnd - windowStart);

            var ids = new int[NakdimonModel.RowLength];
            for (int i = 0; i < window.Length; i++)
                ids[i] = NakdimonText.ToId(window[i]);
            NakdimonModel.Scores scores = NakdimonModel.Get().Run(ids, 1);

            // Beam over the letters: each letter's best few mark sets, kept as the most likely words.
            var beam = new List<KeyValuePair<double, string>> { new KeyValuePair<double, string>(0, string.Empty) };
            for (int i = wordStart; i < wordEnd; i++)
            {
                char c = text[i];
                List<KeyValuePair<double, string>> choices = LetterChoices(c, scores, i - windowStart);
                beam = beam
                    .SelectMany(b => choices.Select(ch => new KeyValuePair<double, string>(b.Key + ch.Key, b.Value + ch.Value)))
                    .OrderByDescending(b => b.Key)
                    .Take(40)
                    .ToList();
            }

            foreach (KeyValuePair<double, string> b in beam)
            {
                if (!result.Contains(b.Value)) result.Add(b.Value);
                if (result.Count >= max) break;
            }
            return result;
        }

        /// <summary>Nikud, dagesh, shin/sin dots, meteg, rafe, qamats qatan and cantillation marks.</summary>
        private static bool IsMark(char c) =>
            (c >= '֑' && c <= 'ֽ') || c == 'ֿ' || c == 'ׁ' || c == 'ׂ' ||
            c == 'ׄ' || c == 'ׅ' || c == 'ׇ';

        /// <summary>True when the model is installed beside the service.</summary>
        public static bool IsInstalled => NakdimonModel.IsInstalled;

        private static List<KeyValuePair<double, string>> LetterChoices(char c, NakdimonModel.Scores scores, int pos)
        {
            var choices = new List<KeyValuePair<double, string>>();
            if (!NakdimonText.IsHebrewLetter(c))
            {
                choices.Add(new KeyValuePair<double, string>(0, c.ToString()));
                return choices;
            }
            int[] niqqud = NakdimonText.CanNiqqud(c) ? Top(scores.Niqqud, pos, 16, 3) : new[] { 0 };
            int[] dagesh = NakdimonText.CanDagesh(c) ? Top(scores.Dagesh, pos, 3, 2) : new[] { 0 };
            int[] sin = NakdimonText.CanSin(c) ? Top(scores.Sin, pos, 4, 2) : new[] { 0 };
            foreach (int n in niqqud)
                foreach (int d in dagesh)
                    foreach (int s in sin)
                    {
                        double score = LogProb(scores.Niqqud, pos, 16, n, NakdimonText.CanNiqqud(c))
                                     + LogProb(scores.Dagesh, pos, 3, d, NakdimonText.CanDagesh(c))
                                     + LogProb(scores.Sin, pos, 4, s, NakdimonText.CanSin(c));
                        var sb = new StringBuilder();
                        NakdimonText.AppendMarked(sb, c, d, s, n);
                        choices.Add(new KeyValuePair<double, string>(score, sb.ToString()));
                    }
            return choices.OrderByDescending(x => x.Key).Take(6).ToList();
        }

        private static int[] BuildIds(string text, List<int> starts, int first, int rows)
        {
            var ids = new int[rows * NakdimonModel.RowLength];
            for (int r = 0; r < rows; r++)
            {
                int start = starts[first + r];
                int end = RowEnd(starts, first + r, text.Length);
                for (int i = start; i < end; i++)
                    ids[r * NakdimonModel.RowLength + (i - start)] = NakdimonText.ToId(text[i]);
            }
            return ids;
        }

        private static int RowEnd(List<int> starts, int row, int textLength) =>
            row + 1 < starts.Count ? starts[row + 1] : textLength;

        private static int ArgMax(float[] scores, int pos, int classes)
        {
            int at = pos * classes, best = 0;
            for (int k = 1; k < classes; k++)
                if (scores[at + k] > scores[at + best]) best = k;
            return best;
        }

        private static int[] Top(float[] scores, int pos, int classes, int count)
        {
            int at = pos * classes;
            return Enumerable.Range(0, classes).OrderByDescending(k => scores[at + k]).Take(count).ToArray();
        }

        /// <summary>Log of the softmax probability of class <paramref name="k"/>; 0 when the letter takes no mark of this kind.</summary>
        private static double LogProb(float[] scores, int pos, int classes, int k, bool applies)
        {
            if (!applies) return 0;
            int at = pos * classes;
            double max = double.MinValue;
            for (int j = 0; j < classes; j++) max = Math.Max(max, scores[at + j]);
            double sum = 0;
            for (int j = 0; j < classes; j++) sum += Math.Exp(scores[at + j] - max);
            return scores[at + k] - max - Math.Log(sum);
        }
    }
}
