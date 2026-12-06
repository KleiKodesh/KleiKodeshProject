using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using KitveiHakodesh.Core.UserSpace;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The in-book search in the library search's query language (wildcards, grammatical forms, fuzzy words,
    /// several words within a distance / in order, '+' / '=' expansions): the same compiled query the folder
    /// search and FastDocView's language search use (<see cref="UserSpaceFolderSearchQuery"/>), matched against
    /// each line of the given (book, first, last) ranges (one version: a book's whole text, or a commentary panel's lines across books). Answers the matching lines, how many words matched in each
    /// (the count the page steps through, one per marked word), and the concrete words that matched (the page
    /// marks those, never the typed text).
    ///
    /// Null when the query needs no language (one plain word): the substring search answers it.
    /// </summary>
    public static class SeforimDbLineLanguageSearch
    {
        /// <summary>Lines read per parallel piece (one sequential read each).</summary>
        private const int PieceLines = 20000;
        private const int Parallelism = 2;

        public sealed class Result
        {
            public int[] BookIds { get; init; } = Array.Empty<int>();
            public int[] LineIndexes { get; init; } = Array.Empty<int>();
            public int[] Counts { get; init; } = Array.Empty<int>();
            public string[] Words { get; init; } = Array.Empty<string>();
        }

        public static Result? Search(SeforimDbQueries queries, string query, IReadOnlyList<(int BookId, int FirstLineIndex, int LastLineIndex)> ranges,
            int versionId, int maxWordDistance, bool requireOrdered)
        {
            UserSpaceFolderSearchQuery? compiled = UserSpaceFolderSearchQuery.TryCompile(query ?? "", maxWordDistance, requireOrdered, collectWords: true);
            if (compiled is null) return null;
            // Pieces in range order (the hits come back in it): a long range cut into pieces, short ones as they are.
            var pieces = new List<(int BookId, int First, int Last)>();
            foreach (var (bookId, first, last) in ranges)
                for (int at = first; at <= last; at += PieceLines)
                    pieces.Add((bookId, at, Math.Min(last, at + PieceLines - 1)));
            var hitsPerPiece = new List<(int LineIndex, int Count)>[pieces.Count];
            Parallel.For(0, pieces.Count, new ParallelOptions { MaxDegreeOfParallelism = Parallelism }, i =>
            {
                var hits = new List<(int, int)>();
                queries.ForEachLineInIndexRange(pieces[i].BookId, pieces[i].First, pieces[i].Last, versionId, (_, lineIndex, html) =>
                {
                    // The plain text the substring search reads too (no tags, no diacritics): pointed lines match.
                    string content = SeforimDbLineTextScan.SearchText(html);
                    if (compiled.CountMatches(content) == 0) return;
                    // One match per matched word: what the page marks on the line, so the count and the marks agree.
                    hits.Add((lineIndex, Math.Max(1, compiled.MatchRanges(content).Length / 2)));
                });
                hitsPerPiece[i] = hits;
            });

            var bookIds = new List<int>();
            var lineIndexes = new List<int>();
            var counts = new List<int>();
            for (int i = 0; i < pieces.Count; i++)
                foreach (var (lineIndex, count) in hitsPerPiece[i]) { bookIds.Add(pieces[i].BookId); lineIndexes.Add(lineIndex); counts.Add(count); }
            return new Result { BookIds = bookIds.ToArray(), LineIndexes = lineIndexes.ToArray(), Counts = counts.ToArray(), Words = compiled.TakeWords() };
        }
    }
}
