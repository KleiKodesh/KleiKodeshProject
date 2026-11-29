using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodesh.Core.Dictionary
{
    /// <summary>
    /// The dictionary's entries from reference works inside seforim.db: מצודת ציון and מלבי"ם
    /// (bold headword lines), מחברת מנחם, ספר הערוך and מיקרופדיה. The library finds their
    /// headword lines (SeforimDbQueries.FindHeadwordLines: live on a plain library, through the
    /// companion's headword index on a compressed one); this parses each work's line layout into entries.
    /// </summary>
    public sealed class DictionaryReferenceWorks
    {
        private readonly SeforimDbQueries _seforim;

        public DictionaryReferenceWorks(SeforimDbQueries seforim)
        {
            _seforim = seforim;
        }

        private sealed record PointedLine(string BookTitle, int BookId, int LineId, int LineIndex, string Content);

        // ── מצודת ציון / מלבי"ם ──────────────────────────────────────────────────

        private static readonly Regex BoldLine = new(@"^<b>([^<]+?)</b>\s*(.+)$", RegexOptions.Singleline);
        private static readonly Regex HeaderPunctuation = new("[.,;:״\"]");
        private static readonly Regex HeaderTokenSplit = new(@"[,\s]+");

        /// <summary>Bold-headword entries of <paramref name="source"/> ("metzudat" or "malbim") at one tier ("exact", "prefix", "contains").</summary>
        public List<DictionaryBoldEntry> Bold(string source, string term, string mode)
        {
            var rows = new List<DictionaryBoldEntry>();
            foreach (var line in Lookup(source, term, mode))
            {
                var m = BoldLine.Match(line.Content);
                if (!m.Success) continue;
                string word = m.Groups[1].Value.TrimEnd('.').TrimEnd(',').Trim();
                string definition = m.Groups[2].Value.Trim().TrimEnd(':').Trim();
                if (word.Length == 0 || definition.Length == 0) continue;
                rows.Add(new DictionaryBoldEntry
                {
                    Word = word, Definition = definition, BookTitle = line.BookTitle,
                    BookId = line.BookId, LineId = line.LineId, LineIndex = line.LineIndex,
                });
            }

            switch (mode)
            {
                case "exact":
                    var seen = new HashSet<string>(StringComparer.Ordinal);
                    return rows.Where(r => HeaderTokens(r.Word, out var whole).Any(t => t == term) || whole == term)
                        .Where(r => seen.Add(r.BookId + "::" + r.Word + "::" + r.Definition)).ToList();
                case "prefix":
                    return rows.Where(r => HeaderTokens(r.Word, out _).Any(t => t.StartsWith(term, StringComparison.Ordinal) && t != term)).ToList();
                default:
                    return rows.Where(r => HeaderTokens(r.Word, out _).Any(t => t.Contains(term, StringComparison.Ordinal) && !t.StartsWith(term, StringComparison.Ordinal))).ToList();
            }
        }

        private static string[] HeaderTokens(string headerWord, out string normalized)
        {
            normalized = HeaderPunctuation.Replace(headerWord, "").Trim();
            return HeaderTokenSplit.Split(normalized);
        }

        // ── מחברת מנחם: <strong><big>HEADWORD</big></strong>, the definition on the next line ──

        private static readonly Regex BigWord = new(@"<big>\s*‎?\s*([^\s<]+)\s*</big>");

        public List<DictionaryReferenceEntry> Menachem(string term)
        {
            var matched = new List<(PointedLine Line, string Word)>();
            foreach (var line in Lookup("menachem", term, "exact"))
            {
                var m = BigWord.Match(line.Content);
                if (!m.Success) continue;
                string word = m.Groups[1].Value.Trim();
                if (!HeaderPunctuation.Replace(word, "").Trim().Contains(term, StringComparison.Ordinal)) continue;
                matched.Add((line, word));
            }
            var next = FetchLines(matched.Select(x => (x.Line.BookId, x.Line.LineIndex + 1)));
            var results = new List<DictionaryReferenceEntry>();
            foreach (var (line, word) in matched)
            {
                if (!next.TryGetValue((line.BookId, line.LineIndex + 1), out var definition)) continue;
                results.Add(Entry(word, StripAllHtml(definition.Content), line));
            }
            return results;
        }

        // ── ספר הערוך: <b><big>HEADWORD</big></b> and the definition on the same line ──

        private static readonly Regex BigBoldLine = new(@"<b><big>([^<]+)</big></b>[\s ]*(.+)$", RegexOptions.Singleline);

        public List<DictionaryReferenceEntry> Aruch(string term)
        {
            var results = new List<DictionaryReferenceEntry>();
            foreach (var line in Lookup("aruch", term, "exact"))
            {
                var m = BigBoldLine.Match(line.Content);
                if (!m.Success) continue;
                string word = m.Groups[1].Value.Trim(), text = m.Groups[2].Value.Trim();
                if (word.Length == 0 || text.Length == 0) continue;
                if (!HeaderPunctuation.Replace(word, "").Trim().Contains(term, StringComparison.Ordinal)) continue;
                results.Add(Entry(word, StripAllHtml(text), line));
            }
            return results;
        }

        // ── מיקרופדיה: <h2>HEADWORD</h2> (Zayit) or <h3> (Otzaria), its הגדרה gloss on the next line or the one after ──

        private static readonly Regex H2 = new("<h[23]>([^<]+)</h[23]>");
        private static readonly Regex BlockTag = new(@"<(?:h[3-6]|div|ul|ol|table)\b", RegexOptions.IgnoreCase);
        private static readonly Regex UpToGlossMarker = new(@"^[\s\S]*?הגדרה</b>");
        private static readonly Regex LeadingSmall = new(@"^\s*<small\b[^>]*>[^<]*</small>");
        private static readonly Regex LeadingDash = new("^[\\s‎ ]*[-–—]\\s*");

        public List<DictionaryReferenceEntry> Micropedia(string term)
        {
            var matched = new List<(PointedLine Line, string Word)>();
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var line in Lookup("micropedia", term, "exact"))
            {
                var m = H2.Match(line.Content);
                if (!m.Success) continue;
                string word = m.Groups[1].Value.Trim();
                if (word.Split(',')[0].Trim() != term && word != term) continue;
                if (!seen.Add(word)) continue;
                matched.Add((line, word));
            }
            var body = FetchLines(matched.SelectMany(x => new[] { (x.Line.BookId, x.Line.LineIndex + 1), (x.Line.BookId, x.Line.LineIndex + 2) }));
            var results = new List<DictionaryReferenceEntry>();
            foreach (var (line, word) in matched)
            {
                string gloss = MicropediaGloss(body, line.BookId, line.LineIndex);
                if (gloss.Length > 0) results.Add(Entry(word, gloss, line));
            }
            return results;
        }

        private static string MicropediaGloss(Dictionary<(int, int), BookLineRow> body, int bookId, int headerLineIndex)
        {
            if (!body.TryGetValue((bookId, headerLineIndex + 1), out var first)) return "";
            if (first.Content.Contains("הגדרה", StringComparison.Ordinal))
            {
                string afterMarker = LeadingSmall.Replace(UpToGlossMarker.Replace(first.Content, "", 1), "", 1);
                string gloss = GlossText(afterMarker);
                if (gloss.Length > 0) return gloss;
                return body.TryGetValue((bookId, headerLineIndex + 2), out var next) && !next.Content.Trim().StartsWith("<h", StringComparison.Ordinal)
                    ? GlossText(next.Content) : "";
            }
            return first.Content.Trim().StartsWith("<h", StringComparison.Ordinal) ? "" : GlossText(first.Content);
        }

        private static string GlossText(string content)
        {
            var m = BlockTag.Match(content);
            string before = m.Success ? content.Substring(0, m.Index) : content;
            return LeadingDash.Replace(StripAllHtml(before), "", 1).Trim();
        }

        // ── Headword lines from the library ──────────────────────────────────────

        private List<PointedLine> Lookup(string source, string term, string mode) =>
            _seforim.FindHeadwordLines(source, term, mode)
                .Select(l => new PointedLine(l.BookTitle, l.BookId, l.LineId, l.LineIndex, l.Content)).ToList();

        /// <summary>Lines by (bookId, lineIndex) in one query; the first row per pair.</summary>
        private Dictionary<(int, int), BookLineRow> FetchLines(IEnumerable<(int BookId, int LineIndex)> pairs)
        {
            var list = pairs.Distinct().ToList();
            var byKey = new Dictionary<(int, int), BookLineRow>();
            if (list.Count == 0) return byKey;
            foreach (var line in _seforim.GetLinesByBookIndexes(list))
                byKey.TryAdd((line.BookId, line.LineIndex), line);
            return byKey;
        }

        private static readonly Regex AnyTag = new("<[^>]+>");
        private static readonly Regex Spaces = new(@"\s+");

        private static string StripAllHtml(string source) => Spaces.Replace(AnyTag.Replace(source, " "), " ").Trim();

        private static DictionaryReferenceEntry Entry(string word, string text, PointedLine line) => new()
        {
            Word = word, Text = text, BookId = line.BookId, LineId = line.LineId, LineIndex = line.LineIndex,
        };
    }
}
