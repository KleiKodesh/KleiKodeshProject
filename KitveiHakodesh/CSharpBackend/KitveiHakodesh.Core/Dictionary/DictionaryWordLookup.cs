using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodesh.Core.Dictionary
{
    /// <summary>
    /// The dictionary page's ONE lookup: everything shown for a typed word.
    /// <list type="bullet">
    /// <item>The dictionary, מצודת ציון and מלבי"ם go through shared tiers, exact → prefix →
    /// contains: the first tier where any of them answers is the one shown.</item>
    /// <item>מחברת מנחם, ספר הערוך and מיקרופדיה are exact-only and always asked.</item>
    /// <item>On an exact hit: related words, synonyms and spelling variants.</item>
    /// <item>Always: spelling suggestions (כתיב מלא forms that exist, then the nearest
    /// headwords by edit distance).</item>
    /// </list>
    /// Without a library (no seforim.db) the reference works are simply empty.
    /// </summary>
    public sealed class DictionaryWordLookup
    {
        /// <summary>רד"ק senses are shown with the seforim sources, not with the dictionary's.</summary>
        private const int RadakSourceId = 7;
        private const int MaxSuggestions = 8;

        private readonly DictionaryDbQueries _dictionary;
        private readonly SeforimDbQueries _seforim;
        private readonly DictionaryReferenceWorks _works;

        public DictionaryWordLookup(DictionaryDbQueries dictionary, SeforimDbQueries seforim)
        {
            _dictionary = dictionary;
            _seforim = seforim;
            _works = new DictionaryReferenceWorks(seforim);
        }

        public async Task<DictionaryWordPage> LookupAsync(string word, CancellationToken cancellationToken)
        {
            string term = word.Trim();
            var page = new DictionaryWordPage { Headword = term };
            if (term.Length == 0) return page;
            bool hasLibrary = _seforim.IsAvailable;

            // Exact-only works run beside the tiers.
            var menachem = Task.Run(() => hasLibrary ? _works.Menachem(term) : new List<DictionaryReferenceEntry>());
            var aruch = Task.Run(() => hasLibrary ? _works.Aruch(term) : new List<DictionaryReferenceEntry>());
            var micropedia = Task.Run(() => hasLibrary ? _works.Micropedia(term) : new List<DictionaryReferenceEntry>());

            List<DictionarySense> senses = new();
            List<DictionaryBoldEntry> metzudat = new(), malbim = new();
            foreach (var mode in new[] { "exact", "prefix", "contains" })
            {
                cancellationToken.ThrowIfCancellationRequested();
                var m = Task.Run(() => hasLibrary ? _works.Bold("metzudat", term, mode) : new List<DictionaryBoldEntry>());
                var b = Task.Run(() => hasLibrary ? _works.Bold("malbim", term, mode) : new List<DictionaryBoldEntry>());
                bool wordExists = false;
                if (mode == "exact")
                {
                    var exact = _dictionary.Exact(term);
                    senses = exact.Senses;
                    wordExists = exact.WordExists;
                }
                else senses = mode == "prefix" ? _dictionary.Prefix(term) : _dictionary.Contains(term);
                metzudat = await m.ConfigureAwait(false);
                malbim = await b.ConfigureAwait(false);

                if (mode == "exact")
                {
                    page.IsExact = wordExists || metzudat.Count > 0 || malbim.Count > 0;
                    if (page.IsExact) break;
                }
                else if (senses.Count > 0 || metzudat.Count > 0 || malbim.Count > 0) break;
            }

            page.Senses = senses.Where(s => s.SourceId != RadakSourceId).ToList();
            page.Radak = senses.Where(s => s.SourceId == RadakSourceId).ToList();
            page.Metzudat = metzudat;
            page.Malbim = malbim;
            page.MenachemRows = await menachem.ConfigureAwait(false);
            page.AruchRows = await aruch.ConfigureAwait(false);
            page.MicropediaRows = await micropedia.ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();

            if (page.IsExact)
            {
                page.Links = _dictionary.Links(term);
                page.Synonyms = _dictionary.Synonyms(term);
                page.Variants = _dictionary.Variants(term);
            }

            page.KetivSuggestions = _dictionary.ExistingHeadwords(DictionaryKetivExpander.Expand(term));
            int maxDistance = Math.Max(2, term.Length / 2);
            page.LevenshteinSuggestions = _dictionary.SpellingCandidates(term)
                .Select(h => (Word: h, Distance: EditDistance(term, h)))
                .Where(x => x.Distance <= maxDistance && x.Word != term)
                .OrderBy(x => x.Distance)
                .Take(MaxSuggestions)
                .Select(x => x.Word)
                .ToList();
            if (!page.IsExact)
                page.Suggestions = (page.KetivSuggestions.Count > 0 ? page.KetivSuggestions : page.LevenshteinSuggestions)
                    .Take(MaxSuggestions).ToList();
            return page;
        }

        private static int EditDistance(string a, string b)
        {
            var dp = new int[b.Length + 1];
            for (int j = 0; j <= b.Length; j++) dp[j] = j;
            for (int i = 1; i <= a.Length; i++)
            {
                int prev = dp[0];
                dp[0] = i;
                for (int j = 1; j <= b.Length; j++)
                {
                    int tmp = dp[j];
                    dp[j] = a[i - 1] == b[j - 1] ? prev : 1 + Math.Min(prev, Math.Min(dp[j], dp[j - 1]));
                    prev = tmp;
                }
            }
            return dp[b.Length];
        }
    }
}
