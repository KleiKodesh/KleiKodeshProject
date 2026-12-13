using System.Collections.Generic;
using System.Linq;
using KitveiHakodesh.Core.SeforimDb;
using MessagePack;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>
    /// The full-text results list's rows, in ONE command per window (ftsResultRows): per hit the
    /// snippet text (<see cref="SeforimDbFtsIndexCoordinator.SnippetTexts"/>), the TOC path of its
    /// line and the summary (title, catalog path, library) of its book. Every read is batched over
    /// the window's ids only and indexed (line id, line_toc.lineId, book id); nothing is held.
    /// The search's seeded first hits get the same references (<see cref="AttachReferences"/>),
    /// so the first screen asks for nothing.
    /// </summary>
    public static class FtsResultRows
    {
        /// <summary>The window's rows: texts with their TOC paths and books.</summary>
        public static List<FtsSnippetText> Read(SeforimDbFtsIndexCoordinator fts, SeforimDbQueries db, FtsResultRowsRequest request)
        {
            var asks = request.Rows ?? new List<FtsResultRowAsk>();
            var plain = new List<long>(asks.Count);
            var shorts = new List<long>();
            var bookOfLine = new Dictionary<long, long>(asks.Count);
            foreach (var ask in asks)
            {
                if (!bookOfLine.TryAdd(ask.LineId, ask.BookId)) continue;
                if (ask.HeaderOnly) continue;   // the page holds its text: only the header is read
                (ask.Short ? shorts : plain).Add(ask.LineId);
            }
            var texts = plain.Count == 0 && shorts.Count == 0 ? new List<FtsSnippetText>() : fts.SnippetTexts(plain, shorts);
            var headerOnly = new HashSet<long>(asks.Where(a => a.HeaderOnly).Select(a => a.LineId));
            // A line with no text (any more) still gets its row: its header shows what can be read.
            var present = new HashSet<long>(texts.Select(t => t.LineId));
            foreach (var lineId in bookOfLine.Keys)
                if (!present.Contains(lineId)) texts.Add(new FtsSnippetText { LineId = lineId, HeaderOnly = headerOnly.Contains(lineId) });
            AttachReferences(db, texts, bookOfLine);
            return texts;
        }

        /// <summary>
        /// Sets each text's <see cref="FtsSnippetText.TocPath"/> (its source line's, "" for none) and,
        /// on the first text of each book, <see cref="FtsSnippetText.Book"/>. Two batched indexed
        /// reads: the lines' TOC entries and paths, the books' summaries.
        /// </summary>
        public static void AttachReferences(SeforimDbQueries db, List<FtsSnippetText> texts, IReadOnlyDictionary<long, long> bookOfLine)
        {
            if (texts.Count == 0) return;
            var sourceLines = texts.Select(t => SeforimDbNoteIds.SourceLineOf(t.LineId)).Distinct().ToList();
            var pathOfLine = SeforimDbQueries.TocPathOfLines(db.GetTocPathsForLinesAcrossLibraries(sourceLines));

            var bookIds = new List<int>();
            foreach (var text in texts)
                if (bookOfLine.TryGetValue(text.LineId, out var bookId) && SeforimDbNoteIds.SourceBookOf(bookId) is var source and > 0 and <= int.MaxValue)
                    bookIds.Add((int)source);
            var summaries = new Dictionary<int, BookSummaryRow>();
            if (bookIds.Count > 0)
                foreach (var row in db.GetBookSummaries(bookIds.Distinct().ToList())) summaries[row.Id] = row;

            var given = new HashSet<int>();
            foreach (var text in texts)
            {
                text.TocPath = pathOfLine.TryGetValue(SeforimDbNoteIds.SourceLineOf(text.LineId), out var path) ? path : "";
                if (!bookOfLine.TryGetValue(text.LineId, out var bookId)) continue;
                long source = SeforimDbNoteIds.SourceBookOf(bookId);
                if (source is > 0 and <= int.MaxValue && summaries.TryGetValue((int)source, out var summary) && given.Add((int)source))
                    text.Book = summary;
            }
        }
    }

    /// <summary>One row the results list shows: its hit's line and book, and whether the hit is
    /// flagged short (its text comes with neighbour context).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class FtsResultRowAsk
    {
        public long LineId { get; set; }
        public long BookId { get; set; }
        public bool Short { get; set; }
        /// <summary>The page already holds the row's text: answer only its TOC path and book.</summary>
        public bool HeaderOnly { get; set; }
    }

    /// <summary>The rows of one window of the results list (ftsResultRows).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class FtsResultRowsRequest
    {
        public List<FtsResultRowAsk>? Rows { get; set; }
    }
}
