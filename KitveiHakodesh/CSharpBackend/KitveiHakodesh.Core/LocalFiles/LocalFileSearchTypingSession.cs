#nullable enable
using System.Threading;

namespace KitveiHakodesh.Core.LocalFiles
{
    /// <summary>
    /// Search-as-you-type memory for the file search (as HebrewBooksCatalogSearchSession for
    /// HebrewBooks): the last query's words and ALL its matched paths. Every word matches as a
    /// substring (of the path, the add-in name or an alias term), so when each previous word is
    /// inside some new word, every new match is among the previous matches, and only those are
    /// searched. Typed file types are alternatives (<see cref="LocalFileTypeWords.Conditions"/>): adding a
    /// second one widens, so it searches the whole index. More letters or more words narrow; anything else searches the whole index.
    ///
    /// Lives only while the user types: <see cref="TypingPause"/> after the last search it is
    /// dropped. Tied to one index: a reopened or rebuilt index never uses it.
    /// </summary>
    internal sealed class LocalFileSearchTypingSession : IDisposable
    {
        private static readonly TimeSpan TypingPause = TimeSpan.FromSeconds(3);
        /// <summary>Above this many matches the engine search over them is no cheaper: not kept.</summary>
        internal const int MaxCandidates = 5000;

        private readonly object _gate = new();
        private readonly Timer _release;
        private object? _index;
        private string[]? _words;
        private List<string>? _paths;

        public LocalFileSearchTypingSession()
            => _release = new Timer(_ => Forget(), null, Timeout.Infinite, Timeout.Infinite);

        private void Forget()
        {
            lock (_gate) { _index = null; _words = null; _paths = null; }
        }

        internal static string[] WordsOf(string query)
            => query.Trim().ToLowerInvariant().Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);

        /// <summary>The previous matches when <paramref name="query"/> narrows the previous query on the same index, else null.</summary>
        internal List<string>? CandidatesFor(object index, string query)
        {
            var words = WordsOf(query);
            lock (_gate)
            {
                if (_paths == null || _words == null || !ReferenceEquals(_index, index)) return null;
                // A 1-2 letter word matches word starts only (Common.ShortSearchWordRule),
                // a longer one anywhere: narrowing holds only between words of 3+ letters.
                foreach (var w in words) if (Common.ShortSearchWordRule.IsWordStartOnly(w)) return null;
                foreach (var w in _words) if (Common.ShortSearchWordRule.IsWordStartOnly(w)) return null;
                var nextConditions = LocalFileTypeWords.Conditions(words);
                foreach (var previous in LocalFileTypeWords.Conditions(_words))
                {
                    // Some new condition implies it: each of its alternatives holds one of the previous ones.
                    bool inside = nextConditions.Exists(next => Array.TrueForAll(next,
                        n => Array.Exists(previous, p => n.Contains(p, StringComparison.Ordinal))));
                    if (!inside) return null;
                }
                return _paths;
            }
        }

        /// <summary>Keeps a COMPLETE match list (every match; with the excluded folders left out or not - the
        /// narrowed search filters them again); a longer one is dropped.</summary>
        internal void Remember(object index, string query, List<PathEntry> allMatches)
        {
            lock (_gate)
            {
                if (allMatches.Count > MaxCandidates) { _index = null; _words = null; _paths = null; }
                else
                {
                    _index = index;
                    _words = WordsOf(query);
                    _paths = allMatches.ConvertAll(e => (e.Path ?? "").ToLowerInvariant());
                }
            }
            try { _release.Change(TypingPause, Timeout.InfiniteTimeSpan); }
            catch (ObjectDisposedException) { Forget(); }   // a search finishing during shutdown
        }

        public void Dispose()
        {
            _release.Dispose();
            Forget();
        }
    }
}
