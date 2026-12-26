using System;
using System.Collections.Generic;
using System.Linq;
using KitveiHakodesh.Search;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>
    /// Marks lines with a search's saved matcher (<see cref="FtsLib.FtsSnapshot.Matcher"/>): each line's snippet window
    /// and highlights are read off its text, with no search and no index - the same answer after the index changed or
    /// was closed. Serves every row kind alike: a line of this app's index, one of Otzaria's laid out with its footnotes,
    /// an extra library's (its corpus reads the text). One thread at a time.
    /// </summary>
    internal sealed class SeforimDbFtsMarker : IDisposable
    {
        private readonly Highlighter _highlighter;
        private readonly int _contextWords;
        private readonly List<string> _terms = new List<string>();

        /// <summary>Throws <see cref="SeforimEngineException"/> of kind <see cref="EngineErrorKind.SavedMatcher"/> for
        /// bytes that are damaged or of another engine version.</summary>
        public SeforimDbFtsMarker(byte[] matcher, int contextWords)
        {
            _contextWords = Math.Max(0, contextWords);
            _highlighter = Highlighter.Open(matcher, _contextWords);
        }

        /// <summary>The given lines' snippets as hits (line id, snippet and word distance only), marks in
        /// <paramref name="terms"/>, and the texts to show them by; the text of a short line comes with its neighbours'
        /// (<see cref="ISeforimDbFtsSearchCorpus.FetchSnippetTexts"/>). A line that is gone or does not match its text is
        /// absent.</summary>
        public (List<FtsHit> Hits, List<FtsSnippetText> Texts) Mark(ISeforimDbFtsSearchCorpus corpus, IEnumerable<long> lineIds, FtsTermTable terms)
        {
            var ids = new List<long>();
            var texts = new List<string>();
            foreach (var (id, text, _) in corpus.FetchDocuments(lineIds.Distinct().OrderBy(id => id)))
            {
                ids.Add(id);
                texts.Add(text);
            }
            var snippets = _highlighter.Highlight(texts);
            _terms.AddRange(_highlighter.TakeNewTerms());
            var hits = new List<FtsHit>(ids.Count);
            var shown = new List<FtsSnippetText>(ids.Count);
            var shortIds = new List<long>();
            for (int i = 0; i < ids.Count; i++)
            {
                if (snippets[i] is not { } snippet) continue;
                var hit = HitOf(ids[i], snippet, terms);
                hits.Add(hit);
                if ((hit.SnippetFlags & FtsHit.SnippetFlagShort) != 0) shortIds.Add(ids[i]);
                else shown.Add(new FtsSnippetText { LineId = ids[i], Text = ShownText(texts[i]) });
            }
            if (shortIds.Count > 0) shown.AddRange(corpus.FetchSnippetTexts(Array.Empty<long>(), shortIds));
            return (hits, shown);
        }

        private FtsHit HitOf(long lineId, Snippet snippet, FtsTermTable terms)
        {
            var marks = (int[])snippet.Marks.Clone();
            for (int m = 2; m < marks.Length; m += 3) marks[m] = terms.IdOf(_terms[marks[m]]);
            return new FtsHit
            {
                LineId = lineId,
                SnippetStart = snippet.Start,
                SnippetEnd = snippet.End,
                Score = snippet.Score,
                WordDistance = snippet.WordDistance,
                SnippetMarks = marks,
                SnippetFlags = (snippet.LeadingEllipsis ? FtsHit.SnippetFlagLeadingEllipsis : 0)
                             | (snippet.TrailingEllipsis ? FtsHit.SnippetFlagTrailingEllipsis : 0)
                             | (snippet.IsShort(_contextWords) ? FtsHit.SnippetFlagShort : 0),
            };
        }

        /// <summary>A line's text as the index holds it, shown: Otzaria's part breaks (U+001F between the line and
        /// its footnotes) as spaces - the same length, so the window's offsets hold.</summary>
        internal static string ShownText(string text) => text.Replace('\u001F', ' ');

        public void Dispose() => _highlighter.Dispose();
    }
}
