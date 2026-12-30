using System.Collections.Generic;
using System.Text;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// Whether the root of a book's TOC only says the book's title again, so that a path shown beside
    /// the title leaves it out. The library often writes the two differently ("Chidushei HaRamban al
    /// Shabbat" / "Chidushei Ramban al Shabbat"), so the texts are compared word by word: the root is a
    /// repeat when every word of it is in the title, apart from quote marks, nikud, a leading he or vav,
    /// full or short spelling, the forms of "Rabbi" and words that name nothing (al, sefer, masechet...).
    /// A root that adds a word ("... part 1", "... on Yoreh Deah") is not a repeat.
    /// The page's TOC tree has the same rule (titleRoot.ts); titleRootCases.json tests both.
    /// </summary>
    internal static class SeforimDbTitleRoot
    {
        private static readonly HashSet<string> WordsThatNameNothing = new() { "על", "ספר", "מסכת", "חלק", "שות", "שאלות", "ותשובות" };
        private static readonly HashSet<string> RabbiForms = new() { "ר", "רב", "רבי", "רבינו", "רבנו" };

        /// <summary>The path to show beside the title: the root (unless it repeats the title), then the
        /// rest. Null when nothing is left.</summary>
        internal static string? PathBesideTitle(string root, string? rest, string bookTitle)
        {
            if (RepeatsTitle(bookTitle, root)) return rest;
            return rest == null ? root : root + " " + rest;
        }

        internal static bool RepeatsTitle(string bookTitle, string root)
        {
            if (root == bookTitle) return true;
            var rootWords = Words(root);
            rootWords.RemoveAll(WordsThatNameNothing.Contains);
            if (rootWords.Count == 0) return false;
            var titleWords = new HashSet<string>();
            foreach (var word in Words(bookTitle)) titleWords.Add(Key(word));
            return rootWords.TrueForAll(word => titleWords.Contains(Key(word)));
        }

        private static List<string> Words(string text)
        {
            var words = new List<string>();
            var word = new StringBuilder();
            foreach (char c in text)
            {
                if (char.IsLetterOrDigit(c)) word.Append(c);
                else if (!IsInsideWord(c) && word.Length > 0) { words.Add(word.ToString()); word.Clear(); }
            }
            if (word.Length > 0) words.Add(word.ToString());
            return words;
        }

        /// <summary>Quote marks and nikud (not the maqaf, which parts words).</summary>
        private static bool IsInsideWord(char c) =>
            c is '"' or '\'' or '`' or '\u00B4' or '\u05F3' or '\u05F4' or '\u2018' or '\u2019' or '\u201C' or '\u201D'
            || (c is >= '\u0591' and <= '\u05C7' && c != '\u05BE');

        /// <summary>What two spellings of one word have in common.</summary>
        private static string Key(string word)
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
