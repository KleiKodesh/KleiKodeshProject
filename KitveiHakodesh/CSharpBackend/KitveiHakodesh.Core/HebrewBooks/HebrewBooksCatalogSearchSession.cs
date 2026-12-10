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
    ///
    /// Lives only while the user types: <see cref="TypingPause"/> after the last search the hits
    /// are dropped, so nothing is held between search sessions.
    /// </summary>
    public sealed class HebrewBooksCatalogSearchSession : System.IDisposable
    {
        public void Dispose()
        {
            _release.Dispose();
            Forget();
        }

        /// <summary>A pause this long ends the typing: the memory is released.</summary>
        private static readonly System.TimeSpan TypingPause = System.TimeSpan.FromSeconds(3);

        private readonly object _gate = new();
        private List<SeforimDbCatalogTextNormalizer.QueryToken>? _tokens;
        private HashSet<int>? _hits;
        private readonly System.Threading.Timer _release;

        public HebrewBooksCatalogSearchSession()
        {
            _release = new System.Threading.Timer(_ => Forget(), null, System.Threading.Timeout.Infinite, System.Threading.Timeout.Infinite);
        }

        private void Forget()
        {
            lock (_gate)
            {
                _tokens = null;
                _hits = null;
            }
        }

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
            try { _release.Change(TypingPause, System.Threading.Timeout.InfiniteTimeSpan); }
            catch (System.ObjectDisposedException) { Forget(); }   // a search finishing during shutdown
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
                {
                    // A 1-2 letter word matched word STARTS only (Common.ShortSearchWordRule):
                    // only a word still that short, starting with it, matches a subset of those books.
                    bool implied = HebrewBooksCatalogDbQueries.IsWordStartOnly(word)
                        ? HebrewBooksCatalogDbQueries.IsWordStartOnly(other) && other.StartsWith(word, System.StringComparison.Ordinal)
                        : other.Contains(word, System.StringComparison.Ordinal);
                    if (implied) { inside = true; break; }
                }
                if (!inside) return false;
            }
            return true;
        }
    }
}
