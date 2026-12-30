using System.Collections.Generic;
using System.Linq;
using System.Text;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// What the root of a book's TOC adds to the book's title, so that a path shown beside the title does
    /// not say the book's name twice. The library often writes the two differently ("Chidushei HaRamban al
    /// Shabbat" / "Chidushei Ramban al Shabbat"), so the texts are compared word by word, apart from quote
    /// marks, nikud, a leading he or vav, full or short spelling, the forms of "Rabbi" and words that name
    /// nothing (al, sefer, masechet...).
    /// - Every word of the root is in the title: it adds nothing.
    /// - The root has the title's beginning (two words of it or more, one after another) and
    ///   something else: what is left without that run ("Rosh Yosef al Chullin, part 1": "part 1").
    /// - Otherwise the whole root.
    /// The page's TOC tree has the same rule (titleRoot.ts); titleRoot.cases.json tests both.
    /// </summary>
    internal static class SeforimDbTitleRoot
    {
        private const int WordsThatMakeAName = 2;
        private static readonly HashSet<string> WordsThatNameNothing = new() { "על", "ספר", "מסכת", "חלק", "שות", "שאלות", "ותשובות" };
        private static readonly HashSet<string> RabbiForms = new() { "ר", "רב", "רבי", "רבינו", "רבנו" };
        private static readonly char[] Separators = { ' ', '-', '\u2013', '\u05BE', ':', ',', '.' };

        private readonly record struct Word(string Text, int Start, int End)
        {
            public string Key { get; } = KeyOf(Text);
            public bool NamesNothing => WordsThatNameNothing.Contains(Text);
        }

        /// <summary>The path to show beside the title: what the root adds, the heading under it (unless it
        /// is the book's name once more), then the rest. Null when nothing is left.</summary>
        internal static string? PathBesideTitle(string root, string? underRoot, string? rest, string bookTitle)
        {
            string added = AddedToTitle(bookTitle, root);
            if (added == "" && underRoot != null && IsNameAgain(underRoot, root, bookTitle)) underRoot = null;
            string path = string.Join(" ", new[] { added, underRoot, rest }.Where(part => !string.IsNullOrEmpty(part)));
            return path == "" ? null : path;
        }

        /// <summary>The heading under a root that is left out is the book's name once more.</summary>
        internal static bool IsNameAgain(string underRoot, string root, string bookTitle) =>
            IsSameName(underRoot, bookTitle) || IsSameName(underRoot, root);

        /// <summary>The part of the root that the title does not say; "" when it adds nothing.</summary>
        internal static string AddedToTitle(string bookTitle, string root)
        {
            if (root == bookTitle) return "";
            var rootWords = WordsOf(root);
            var title = WordsOf(bookTitle).Where(word => !word.NamesNothing).Select(word => word.Key).ToList();
            var named = rootWords.Where(word => !word.NamesNothing).ToList();
            if (named.Count == 0) return root;
            if (named.TrueForAll(word => title.Contains(word.Key))) return "";

            for (int first = 0; first < rootWords.Count; first++)
            {
                int matched = 0, last = first;
                for (int i = first; i < rootWords.Count && matched < title.Count; i++)
                {
                    if (rootWords[i].Key == title[matched] && !rootWords[i].NamesNothing) { matched++; last = i; }
                    else if (i == first || !rootWords[i].NamesNothing) break;
                }
                if (matched < WordsThatMakeAName) continue;
                while (first > 0 && rootWords[first - 1].NamesNothing) first--;   // "sefer", "shut" before the name
                string before = root.Substring(0, rootWords[first].Start).Trim(Separators);
                string after = root.Substring(rootWords[last].End).Trim(Separators);
                return before == "" || after == "" ? before + after : before + " " + after;
            }
            return root;
        }

        /// <summary>Two texts with the same name. A single word must have the same letters: siman 280 is
        /// written like the Rif without its yod.</summary>
        private static bool IsSameName(string a, string b)
        {
            var first = WordsOf(a).Where(word => !word.NamesNothing).ToList();
            var second = WordsOf(b).Where(word => !word.NamesNothing).ToList();
            if (first.Count == 0 || first.Count != second.Count) return false;
            if (first.Count == 1) return first[0].Text == second[0].Text;
            for (int i = 0; i < first.Count; i++)
                if (first[i].Key != second[i].Key) return false;
            return true;
        }

        private static List<Word> WordsOf(string text)
        {
            var words = new List<Word>();
            var word = new StringBuilder();
            int start = 0;
            for (int i = 0; i <= text.Length; i++)
            {
                if (i < text.Length && char.IsLetterOrDigit(text[i])) { if (word.Length == 0) start = i; word.Append(text[i]); }
                else if ((i == text.Length || !IsInsideWord(text[i])) && word.Length > 0) { words.Add(new Word(word.ToString(), start, i)); word.Clear(); }
            }
            return words;
        }

        /// <summary>Quote marks and nikud (not the maqaf, which parts words).</summary>
        private static bool IsInsideWord(char c) =>
            c is '"' or '\'' or '`' or '\u00B4' or '\u05F3' or '\u05F4' or '\u2018' or '\u2019' or '\u201C' or '\u201D'
            || (c is >= '\u0591' and <= '\u05C7' && c != '\u05BE');

        /// <summary>What two spellings of one word have in common.</summary>
        private static string KeyOf(string word)
        {
            if (RabbiForms.Contains(word)) return "ר";
            if (word.Length > 2 && (word[0] is 'ה' or 'ו')) word = word.Substring(1);
            if (word.Length <= 2) return word;
            var key = new StringBuilder(word.Length).Append(word[0]);
            for (int i = 1; i < word.Length - 1; i++)
                if (word[i] is not ('י' or 'ו')) key.Append(word[i]);
            return key.Append(word[word.Length - 1]).ToString();
        }
    }
}
