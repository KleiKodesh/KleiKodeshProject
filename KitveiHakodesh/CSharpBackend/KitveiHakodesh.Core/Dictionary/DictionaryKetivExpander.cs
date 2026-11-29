using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;

namespace KitveiHakodesh.Core.Dictionary
{
    /// <summary>
    /// כתיב חסר expander: plausible כתיב מלא spellings of a word, made by inserting ו / י
    /// between the consonants of its stem. Common endings (ים, ות, ין ...) are kept as typed.
    /// The bare skeleton (every ו / י removed) is always included, for a word typed מלא whose
    /// headword is חסר. The word itself is never returned. At most 40 variants.
    /// </summary>
    public static class DictionaryKetivExpander
    {
        private const char Yod = 'י';
        private const char Vav = 'ו';
        private const int MaxVariants = 40;
        private const string HebrewLetters = "אבגדהוזחטיכלמנסעפצקרשת";

        // Longest first, so the longest matching ending wins.
        private static readonly string[] PreservedSuffixes = { "ויות", "יות", "ות", "ין", "ים", "ית", "ון", "ה" };

        public static List<string> Expand(string word)
        {
            string stem = word, suffix = "";
            foreach (var s in PreservedSuffixes)
            {
                if (word.EndsWith(s, StringComparison.Ordinal) && word.Length > s.Length)
                {
                    stem = word.Substring(0, word.Length - s.Length);
                    suffix = s;
                    break;
                }
            }

            string skeleton = new string(stem.Where(c => c != Vav && c != Yod).ToArray());
            var positions = new List<int>();
            for (int i = 0; i < skeleton.Length; i++)
                if (HebrewLetters.IndexOf(skeleton[i]) >= 0) positions.Add(i);
            if (positions.Count < 2) return new List<string>();

            int gaps = Math.Min(positions.Count - 1, 5);
            var variants = new List<string>();
            var seen = new HashSet<string>(StringComparer.Ordinal);
            void Add(string v) { if (v != word && seen.Add(v)) variants.Add(v); }

            Add(skeleton + suffix);
            int total = (int)Math.Pow(3, gaps);
            for (int mask = 0; mask < total && variants.Count < MaxVariants; mask++)
            {
                var sb = new StringBuilder();
                int from = 0, m = mask;
                bool any = false;
                for (int g = 0; g < gaps; g++)
                {
                    int choice = m % 3;
                    m /= 3;
                    if (choice == 0) continue;
                    int at = positions[g] + 1;
                    sb.Append(skeleton, from, at - from).Append(choice == 1 ? Vav : Yod);
                    from = at;
                    any = true;
                }
                if (!any) continue;
                sb.Append(skeleton, from, skeleton.Length - from).Append(suffix);
                Add(sb.ToString());
            }
            return variants;
        }
    }
}
