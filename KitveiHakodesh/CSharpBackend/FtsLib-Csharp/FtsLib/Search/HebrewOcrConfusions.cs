#nullable enable
using System;
using System.Collections.Generic;
using System.Text;

namespace FtsLib.Search
{
    /// <summary>
    /// The spellings OCR of a Hebrew scan commonly reads instead of a word: each word with ONE letter swapped for a letter of
    /// the same look-alike group (ה ח ת; ד ר ך; ו ז י ן; ב כ; ג נ; ס ם; ע צ). Used as the word's alternatives when the user asks
    /// a PDF search to allow common OCR mistakes, so a misread copy of the word is found too.
    /// <list type="bullet">
    /// <item>Final forms (ך ן ם) only at the end of the word, and a final-form letter only as the last letter.</item>
    /// <item>One swap per variant (two would match far too many other words); at most <see cref="MaxVariants"/> per word.</item>
    /// <item>Non-Hebrew words get none.</item>
    /// </list>
    /// </summary>
    public static class HebrewOcrConfusions
    {
        public const int MaxVariants = 40;

        private static readonly string[] Groups =
        {
            "החת",       // ה ח ת
            "דרך",       // ד ר ך
            "וזין", // ו ז י ן
            "בכ",             // ב כ
            "גנ",             // ג נ
            "סם",             // ס ם
            "עצ",             // ע צ
        };

        private const string FinalForms = "ךםןףץ"; // ך ם ן ף ץ

        /// <summary>The look-alike spellings of <paramref name="word"/> (the word itself not among them), in letter order.</summary>
        public static List<string> Variants(string word)
        {
            var variants = new List<string>();
            if (string.IsNullOrEmpty(word)) return variants;
            var seen = new HashSet<string>(StringComparer.Ordinal) { word };
            var chars = word.ToCharArray();
            for (int i = 0; i < chars.Length && variants.Count < MaxVariants; i++)
            {
                string? group = GroupOf(chars[i]);
                if (group is null) continue;
                bool last = i == chars.Length - 1;
                char original = chars[i];
                foreach (char swap in group)
                {
                    if (swap == original) continue;
                    if (FinalForms.IndexOf(swap) >= 0 && !last) continue;
                    chars[i] = swap;
                    string variant = new string(chars);
                    if (seen.Add(variant)) variants.Add(variant);
                    if (variants.Count >= MaxVariants) break;
                }
                chars[i] = original;
            }
            return variants;
        }

        private static string? GroupOf(char c)
        {
            foreach (string group in Groups)
                if (group.IndexOf(c) >= 0) return group;
            return null;
        }
    }
}
