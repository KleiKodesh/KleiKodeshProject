using System.Collections.Generic;
using KitveiHakodesh.Core.SeforimDbCatalog;

namespace KitveiHakodesh.Core.HebrewBooks
{
    /// <summary>
    /// Search-as-you-type memory for <see cref="HebrewBooksCatalogDbQueries.Search"/>: the last
    /// query's tokens and ALL its hits (ranks, not rows). When the next query only narrows that
    /// one, its hits are a subset of these, so only these are checked.
    ///
    /// Narrowing (exact): every previous token p has a new token n whose every alternative a'
    /// has some alternative a of p with each word of a inside a word of a'. A book matching a'
    /// has an index word containing each word of a', so also one containing each word of a:
    /// it matched p. So typing more letters or more words narrows; an abbreviation or spelling
    /// fold that rewrites a word (e.g. a folded spelling) does not, and searches the index again.
    ///
    /// Thread-safe: the service may run two searches at once for a moment (the older one is
    /// being cancelled); the last to finish is remembered.
    /// </summary>
    public sealed class HebrewBooksCatalogSearchSession
    {
        private readonly object _gate = new();
        private List<SeforimDbCatalogTextNormalizer.QueryToken>? _tokens;
        private HashSet<int>? _hits;

        /// <summary>The previous hits when <paramref name="tokens"/> narrows the previous query, else null.</summary>
        internal HashSet<int>? HitsNarrowedBy(List<SeforimDbCatalogTextNormalizer.QueryToken> tokens)
        {
            lock (_gate)
            {
                if (_tokens == null || _hits == null) return null;
                foreach (var previous in _tokens)
                {
                    bool covered = false;
                    foreach (var next in tokens)
                        if (Narrows(previous, next)) { covered = true; break; }
                    if (!covered) return null;
                }
                return _hits;
            }
        }

        internal void Remember(List<SeforimDbCatalogTextNormalizer.QueryToken> tokens, HashSet<int> hits)
        {
            lock (_gate)
            {
                _tokens = tokens;
                _hits = hits;
            }
        }

        /// <summary>True when every book matching <paramref name="next"/> also matches <paramref name="previous"/>.</summary>
        private static bool Narrows(SeforimDbCatalogTextNormalizer.QueryToken previous, SeforimDbCatalogTextNormalizer.QueryToken next)
        {
            foreach (var nextAlternative in next.Alternatives)
            {
                bool implied = false;
                foreach (var previousAlternative in previous.Alternatives)
                    if (EveryWordInside(previousAlternative, nextAlternative)) { implied = true; break; }
                if (!implied) return false;
            }
            return true;
        }

        private static bool EveryWordInside(string[] words, string[] within)
        {
            foreach (var word in words)
            {
                bool inside = false;
                foreach (var other in within)
                    if (other.Contains(word, System.StringComparison.Ordinal)) { inside = true; break; }
                if (!inside) return false;
            }
            return true;
        }
    }
}
