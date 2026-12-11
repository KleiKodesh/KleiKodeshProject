using System;
using System.Collections.Generic;
using System.Text;
using MessagePack;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>One line's alt-TOC labels: breaks (drawn above the line) and inlines.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BookTocLineLabels
    {
        public int LineIndex { get; set; }
        public List<string> Breaks { get; set; } = new();
        public List<string> Inlines { get; set; } = new();
    }

    /// <summary>One breadcrumb segment (useAppTitleBarTocBreadcrumb.ts resolveTocSegments).</summary>
    public sealed class BookTocBreadcrumbSegment
    {
        public string Label { get; set; } = "";
        public BookTocNode? Entry { get; set; }
        public List<BookTocNode> Siblings { get; set; } = new();
        public List<BookTocNode> Children { get; set; } = new();
        public bool IsActive { get; set; }
    }

    /// <summary>
    /// The book view's lookups over its whole TOC, moved here with the TOC (the page holds no
    /// whole TOC any more). Each is a port, as is, of the page function named on it; the
    /// golden test bookTocConsumersGolden.test.ts pins that both give the same answers.
    /// </summary>
    public static class BookTocLookups
    {
        // ── Scroll sync, selection, navigation ──────────────────────────────

        /// <summary>sectionAt (useBookViewScrollSync.ts): the last main entry at or before the line
        /// at the followed level or higher. <paramref name="followedLevel"/>: the follower's kept
        /// level when it applies to the anchor (the page decides that).</summary>
        public static (BookTocNode? Entry, int? Level) SectionAt(BookTocView view, int lineIndex, long? anchorLineId, int? followedLevel)
        {
            var entries = view.Main.Nodes;
            BookTocNode? anchor = null;
            if (anchorLineId is long a)
                foreach (var e in entries) if (e.LineId == a) { anchor = e; break; }
            int? level = anchor != null ? (followedLevel ?? anchor.Level) : view.Main.EntryAtLineInRowOrder(lineIndex)?.Level;
            if (level == null) return (null, null);
            BookTocNode? found = null;
            foreach (var e in entries)
            {
                if (e.LineIndex is not int li || li > lineIndex) continue;
                if (e.Level <= level) found = e;
            }
            return found != null ? (found, level) : (null, null);
        }

        private static int IndexOfLineId(IReadOnlyList<BookTocNode> entries, long lineId)
        {
            for (int i = 0; i < entries.Count; i++) if (entries[i].LineId == lineId) return i;
            return -1;
        }

        /// <summary>The first main entry on the line (Array.find).</summary>
        public static BookTocNode? EntryByLineId(BookTocView view, long lineId)
        {
            int i = IndexOfLineId(view.Main.Nodes, lineId);
            return i < 0 ? null : view.Main.Nodes[i];
        }

        /// <summary>headingSectionRange (useBookViewLineSelection.ts): [from, to) of the section a
        /// heading line opens; to = -1 for "to the end of the book". Null when the line is no heading.</summary>
        public static (int From, int To)? HeadingSection(BookTocView view, long lineId)
        {
            var entries = view.Main.Nodes;
            int index = IndexOfLineId(entries, lineId);
            if (index < 0 || entries[index].LineIndex is not int from) return null;
            return (from, SectionEnd(entries, index) ?? -1);
        }

        /// <summary>The next entry after [index] with a line at the same level or higher (its line), or null.</summary>
        private static int? SectionEnd(IReadOnlyList<BookTocNode> entries, int index)
        {
            var entry = entries[index];
            for (int i = index + 1; i < entries.Count; i++)
                if (entries[i].LineIndex is int li && entries[i].Level <= entry.Level) return li;
            return null;
        }

        /// <summary>The candidate search of navigateToAdjacentTocSection (useBookViewTocNavigation.ts).</summary>
        public static BookTocNode? Adjacent(BookTocView view, long? entryId, bool next)
        {
            var entries = view.Main.Nodes;
            int current = -1;
            if (entryId is long id)
                for (int i = 0; i < entries.Count; i++) if (entries[i].Id == id) { current = i; break; }
            if (next)
            {
                for (int i = current + 1; i < entries.Count; i++)
                    if (entries[i].LineId != null && entries[i].LineIndex != null) return entries[i];
                return null;
            }
            int? currentLine = current >= 0 ? entries[current].LineIndex : null;
            for (int i = current - 1; i >= 0; i--)
            {
                var c = entries[i];
                if (c.LineId != null && c.LineIndex is int li && (currentLine == null || li < currentLine)) return c;
            }
            return null;
        }

        /// <summary>
        /// The commentary's TOC-section step (commentaryNavigation.ts findNext/PrevTocCommentarySection,
        /// the part over the TOC): the entry on the selected line, then the entries at its level with
        /// a line after it (next) or before it nearest first (previous), each with its section's end
        /// (999999999 when it runs to the end). Null when the line is no entry.
        /// </summary>
        public static List<(BookTocNode Entry, int SectionEnd)>? CommentarySectionCandidates(BookTocView view, long lineId, bool next)
        {
            var entries = view.Main.Nodes;
            int index = IndexOfLineId(entries, lineId);
            if (index < 0) return null;
            var current = entries[index];
            var result = new List<(BookTocNode, int)>();
            if (next)
            {
                for (int i = index + 1; i < entries.Count; i++)
                    if (entries[i].Level == current.Level && entries[i].LineIndex != null)
                        result.Add((entries[i], SectionEnd(entries, i) ?? 999999999));
            }
            else
            {
                for (int i = index - 1; i >= 0; i--)
                    if (entries[i].Level == current.Level && entries[i].LineIndex != null)
                        result.Add((entries[i], SectionEnd(entries, i) ?? 999999999));
            }
            return result;
        }

        // ── Scrollbar, breadcrumb, scanned PDF ──────────────────────────────

        /// <summary>tocLandmarkTiers (BookViewLinesContent.vue): per level, coarse first, its entries' lines ascending.</summary>
        public static List<(int Level, List<int> LineIndexes)> Landmarks(BookTocView view)
        {
            var byLevel = new Dictionary<int, List<int>>();
            foreach (var e in view.Main.Nodes)
            {
                if (e.LineIndex is not int li) continue;
                if (!byLevel.TryGetValue(e.Level, out var tier)) byLevel[e.Level] = tier = new List<int>();
                tier.Add(li);
            }
            var levels = new List<int>(byLevel.Keys);
            levels.Sort();
            return levels.ConvertAll(l => { var t = byLevel[l]; t.Sort(); return (l, t); });
        }

        /// <summary>resolveTocSegments (useAppTitleBarTocBreadcrumb.ts): each label matched by text
        /// among the previous match's children, root first, stopping at the first miss.</summary>
        public static List<BookTocBreadcrumbSegment> Breadcrumb(BookTocView view, IReadOnlyList<string> labels)
        {
            var segments = new List<BookTocBreadcrumbSegment>();
            var entries = view.Main.Nodes;
            if (entries.Count == 0 || labels.Count == 0) return segments;
            var childrenByParent = new Dictionary<long, List<BookTocNode>>();
            var roots = new List<BookTocNode>();
            foreach (var e in entries)
            {
                if (e.ParentId is not long pid) { roots.Add(e); continue; }
                if (!childrenByParent.TryGetValue(pid, out var list)) childrenByParent[pid] = list = new List<BookTocNode>();
                list.Add(e);
            }
            long? parent = null;
            for (int i = 0; i < labels.Count; i++)
            {
                var label = labels[i];
                var siblings = parent is long p ? (childrenByParent.TryGetValue(p, out var l) ? l : new List<BookTocNode>()) : roots;
                BookTocNode? matched = null;
                foreach (var s in siblings) if (string.Equals(s.Text, label, StringComparison.Ordinal)) { matched = s; break; }
                var children = matched != null && childrenByParent.TryGetValue(matched.Id, out var c) ? c : new List<BookTocNode>();
                segments.Add(new BookTocBreadcrumbSegment { Label = label, Entry = matched, Siblings = siblings, Children = children, IsActive = i == labels.Count - 1 });
                if (matched == null) break;
                parent = matched.Id;
            }
            return segments;
        }

        /// <summary>The main TOC's roots (the book-title dropdown).</summary>
        public static List<BookTocNode> Roots(BookTocView view)
        {
            var roots = new List<BookTocNode>();
            foreach (var e in view.Main.Nodes) if (e.ParentId == null) roots.Add(e);
            return roots;
        }

        private static string TitleKey(string text)
        {
            var sb = new StringBuilder(text.Length);
            foreach (var c in text) if ((c >= 'א' && c <= 'ת') || c == '.' || c == ':') sb.Append(c);
            return sb.ToString();
        }

        private static bool SameTitle(string a, string b)
        {
            if (a.Length == 0 || b.Length == 0) return false;
            return a == b || (b.Length >= 2 && a.EndsWith(b, StringComparison.Ordinal)) || (a.Length >= 2 && b.EndsWith(a, StringComparison.Ordinal));
        }

        /// <summary>
        /// The scanned PDF's outline matched to the TOC (BookViewScannedPdf.vue matchedIds): per
        /// outline row, the main entry it is (null: none); null when the outline is not the book's
        /// TOC (under 90% of the entries found).
        /// </summary>
        public static List<BookTocNode?>? ScannedMatch(BookTocView view, IReadOnlyList<string> outlineTexts)
        {
            var entries = view.Main.Nodes;
            if (outlineTexts.Count == 0 || entries.Count == 0) return null;
            var nodeKeys = new string[outlineTexts.Count];
            for (int k = 0; k < nodeKeys.Length; k++) nodeKeys[k] = TitleKey(outlineTexts[k]);
            var byOutline = new List<BookTocNode?>(new BookTocNode?[outlineTexts.Count]);
            int next = 0, found = 0;
            foreach (var entry in entries)
            {
                var key = TitleKey(entry.Text);
                int hit = -1;
                for (int k = next; k < Math.Min(outlineTexts.Count, next + 6); k++)
                    if (SameTitle(nodeKeys[k], key)) { hit = k; break; }
                if (hit < 0) continue;
                byOutline[hit] = entry;
                next = hit + 1;
                found++;
            }
            return found >= 0.9 * Math.Min(entries.Count, outlineTexts.Count) ? byOutline : null;
        }

        // ── Inline alt-TOC labels (altTocTextLabels.ts, mergedAltTocSections.ts) ──

        private static bool IsJsWhitespace(char c) =>
            c == ' ' || (c >= (char)0x09 && c <= (char)0x0d) || c == (char)0xa0 || c == (char)0x1680
                || (c >= (char)0x2000 && c <= (char)0x200a) || c == (char)0x2028 || c == (char)0x2029
                || c == (char)0x202f || c == (char)0x205f || c == (char)0x3000 || c == (char)0xfeff;

        private static string JsTrim(string s)
        {
            int a = 0, b = s.Length;
            while (a < b && IsJsWhitespace(s[a])) a++;
            while (b > a && IsJsWhitespace(s[b - 1])) b--;
            return s.Substring(a, b - a);
        }

        private static string JsTrimStart(string s)
        {
            int a = 0;
            while (a < s.Length && IsJsWhitespace(s[a])) a++;
            return s.Substring(a);
        }

        /// <summary>String.split(/\s+/) of an already trimmed string ("" gives [""]).</summary>
        private static List<string> SplitWords(string trimmed)
        {
            var words = new List<string>();
            var sb = new StringBuilder();
            bool inSpace = false;
            foreach (var c in trimmed)
            {
                if (IsJsWhitespace(c)) { if (!inSpace) { words.Add(sb.ToString()); sb.Clear(); inSpace = true; } }
                else { sb.Append(c); inSpace = false; }
            }
            words.Add(sb.ToString());
            return words;
        }

        private static string Remove(string s, string chars)
        {
            var sb = new StringBuilder(s.Length);
            foreach (var c in s) if (chars.IndexOf(c) < 0) sb.Append(c);
            return sb.ToString();
        }

        private static int LetterValue(char c) => c switch
        {
            'א' => 1, 'ב' => 2, 'ג' => 3, 'ד' => 4, 'ה' => 5, 'ו' => 6, 'ז' => 7, 'ח' => 8, 'ט' => 9,
            'י' => 10, 'כ' => 20, 'ך' => 20, 'ל' => 30, 'מ' => 40, 'ם' => 40, 'נ' => 50, 'ן' => 50,
            'ס' => 60, 'ע' => 70, 'פ' => 80, 'ף' => 80, 'צ' => 90, 'ץ' => 90, 'ק' => 100, 'ר' => 200,
            'ש' => 300, 'ת' => 400, _ => 0,
        };

        internal static bool IsHebrewNumeral(string word)
        {
            if (word.Length < 1 || word.Length > 4) return false;
            foreach (var c in word) if (c < 'א' || c > 'ת') return false;
            var values = new int[word.Length];
            for (int i = 0; i < word.Length; i++) values[i] = LetterValue(word[i]);
            for (int i = 1; i < values.Length; i++) if (values[i] > values[i - 1]) return false;
            int units = 0, tens = 0;
            foreach (var v in values) { if (v < 10) units++; if (v >= 10 && v < 100) tens++; }
            if (word.EndsWith("טו", StringComparison.Ordinal) || word.EndsWith("טז", StringComparison.Ordinal)) units = 1;
            return tens <= 1 && units <= 1;
        }

        internal static string? LabelNumber(string label)
        {
            var words = SplitWords(JsTrim(label));
            var last = Remove(words[words.Count - 1], "\"'״׳");
            return IsHebrewNumeral(last) ? last : null;
        }

        private static readonly HashSet<string> Ordinals = new(StringComparer.Ordinal)
        { "ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "ששי", "שביעי", "מפטיר" };

        internal static bool CounterLabel(string label)
        {
            var sb = new StringBuilder(label.Length);
            foreach (var c in label) sb.Append(c is '[' or ']' or '(' or ')' ? ' ' : c);
            var words = SplitWords(JsTrim(sb.ToString()));
            if (words.Count == 0 || words.Count > 3) return false;
            var last = Remove(words[words.Count - 1], "\"'״׳.:,");
            return IsHebrewNumeral(last) || Ordinals.Contains(last);
        }

        internal static bool LineStartsWithNumber(string lineHtml, string num)
        {
            // Tags first, then nikud (two passes, as the page: a tag split by nikud is still one tag).
            var noTags = new StringBuilder(lineHtml.Length);
            int i = 0;
            while (i < lineHtml.Length)
            {
                if (lineHtml[i] == '<')
                {
                    int close = lineHtml.IndexOf('>', i + 1);
                    if (close > i + 1) { i = close + 1; continue; }
                }
                noTags.Append(lineHtml[i]);
                i++;
            }
            var t = new StringBuilder(noTags.Length);
            foreach (var c in noTags.ToString()) if (!(c >= '֑' && c <= 'ׇ')) t.Append(c);
            var text = JsTrimStart(t.ToString());
            int at = text.Length > 0 && (text[0] == '[' || text[0] == '(' || text[0] == '{') ? 1 : 0;
            for (int attempt = at; attempt >= 0; attempt--)
            {
                if (!text.AsSpan(attempt).StartsWith(num, StringComparison.Ordinal)) continue;
                int j = attempt + num.Length;
                if (j == text.Length || "])}.:,".IndexOf(text[j]) >= 0 || IsJsWhitespace(text[j])) return true;
            }
            return false;
        }

        internal static List<BookTocNode> SampleNumberedLeaves(IReadOnlyList<BookTocNode> entries, int size = 24)
        {
            var leaves = 0;
            var numbered = new List<BookTocNode>();
            foreach (var e in entries)
            {
                if (e.HasChildren || e.LineId == null) continue;
                leaves++;
                if (LabelNumber(e.Text) != null) numbered.Add(e);
            }
            if (numbered.Count < 10 || numbered.Count < leaves * 0.8) return new List<BookTocNode>();
            if (numbered.Count <= size) return numbered;
            double step = (double)numbered.Count / size;
            var sample = new List<BookTocNode>(size);
            for (int i = 0; i < size; i++) sample.Add(numbered[(int)Math.Floor(i * step)]);
            return sample;
        }

        internal static bool PrintsOwnNumbering(List<BookTocNode> sample, IReadOnlyDictionary<long, string> contentByLineId)
        {
            if (sample.Count == 0) return false;
            int matches = 0;
            foreach (var e in sample)
            {
                var num = LabelNumber(e.Text);
                if (contentByLineId.TryGetValue(e.LineId!.Value, out var content) && num != null && LineStartsWithNumber(content, num)) matches++;
            }
            return (double)matches / sample.Count >= 0.6;
        }

        /// <summary>mergedAltTocSections: per merged structure (first-seen order), its rows' main
        /// parents (main order) then the merged rows.</summary>
        internal static List<(int StructureId, List<BookTocNode> Entries)> MergedSections(IReadOnlyList<BookTocNode> entries)
        {
            var order = new List<int>();
            var byStructure = new Dictionary<int, List<BookTocNode>>();
            var parentIds = new Dictionary<int, HashSet<long>>();
            foreach (var e in entries)
            {
                if (e.StructureId is not int sid) continue;
                if (!byStructure.TryGetValue(sid, out var list))
                {
                    byStructure[sid] = list = new List<BookTocNode>();
                    parentIds[sid] = new HashSet<long>();
                    order.Add(sid);
                }
                list.Add(e);
                if (e.ParentId is long pid) parentIds[sid].Add(pid);
            }
            return order.ConvertAll(sid =>
            {
                var parents = parentIds[sid];
                var rows = new List<BookTocNode>();
                foreach (var e in entries) if (parents.Contains(e.Id)) rows.Add(e);
                rows.AddRange(byStructure[sid]);
                return (sid, rows);
            });
        }

        /// <summary>The label sections (alt structures preferred first, then the merged ones) and
        /// those whose book prints the numbering itself (findStructuresPrintingNumbers).</summary>
        internal static (List<(int StructureId, IReadOnlyList<BookTocNode> Entries)> Sections, HashSet<int> Printing) LabelSections(
            BookTocView view, Func<List<long>, IReadOnlyDictionary<long, string>> contents)
        {
            var sections = new List<(int, IReadOnlyList<BookTocNode>)>();
            for (int i = 0; i < view.AltSections.Count; i++) sections.Add((view.AltStructures[i].Id, view.AltSections[i].Nodes));
            foreach (var (sid, rows) in MergedSections(view.Main.Nodes)) sections.Add((sid, rows));
            return (sections, PrintingSections(sections, contents));
        }

        /// <summary>findStructuresPrintingNumbers over the label sections.</summary>
        internal static HashSet<int> PrintingSections(
            List<(int StructureId, IReadOnlyList<BookTocNode> Entries)> sections, Func<List<long>, IReadOnlyDictionary<long, string>> contents)
        {
            var samples = sections.ConvertAll(s => (s.Item1, SampleNumberedLeaves(s.Item2)));
            var lineIds = new List<long>();
            var seen = new HashSet<long>();
            foreach (var (_, sample) in samples) foreach (var e in sample) if (seen.Add(e.LineId!.Value)) lineIds.Add(e.LineId!.Value);
            var printing = new HashSet<int>();
            if (lineIds.Count == 0) return printing;
            var map = contents(lineIds);
            foreach (var (sid, sample) in samples) if (PrintsOwnNumbering(sample, map)) printing.Add(sid);
            return printing;
        }

        /// <summary>buildAltTocLineLabels: line → its labels, parents before children, sections in order.</summary>
        internal static Dictionary<int, BookTocLineLabels> BuildLabels(
            List<(int StructureId, IReadOnlyList<BookTocNode> Entries)> sections, HashSet<int> printing)
        {
            var map = new Dictionary<int, BookTocLineLabels>();
            foreach (var (sid, entries) in sections)
            {
                if (printing.Contains(sid)) continue;
                var totals = new Dictionary<int, (int Counters, int All)>();
                foreach (var e in entries)
                {
                    totals.TryGetValue(e.Level, out var t);
                    totals[e.Level] = (t.Counters + (CounterLabel(e.Text) ? 1 : 0), t.All + 1);
                }
                var counterLevels = new HashSet<int>();
                foreach (var (level, t) in totals) if ((double)t.Counters / t.All >= 0.8) counterLevels.Add(level);
                var shown = new List<(BookTocNode E, int Order)>();
                foreach (var e in entries) if (e.LineIndex != null && JsTrim(e.Text) != "") shown.Add((e, shown.Count));
                shown.Sort((a, b) => a.E.Level != b.E.Level ? a.E.Level.CompareTo(b.E.Level) : a.Order.CompareTo(b.Order));
                foreach (var (e, _) in shown)
                {
                    int li = e.LineIndex!.Value;
                    if (!map.TryGetValue(li, out var labels)) map[li] = labels = new BookTocLineLabels { LineIndex = li };
                    bool isBreak = e.HasChildren || !CounterLabel(e.Text) || !counterLevels.Contains(e.Level);
                    var list = isBreak ? labels.Breaks : labels.Inlines;
                    var text = JsTrim(e.Text);
                    if (!list.Contains(text)) list.Add(text);
                }
            }
            return map;
        }

        /// <summary>The labels of the lines in [fromLine, toLine], ascending. Built once per view.</summary>
        public static List<BookTocLineLabels> Labels(BookTocView view, int fromLine, int toLine,
            Func<List<long>, IReadOnlyDictionary<long, string>> contents)
        {
            var all = view.LabelsByLine;
            if (all == null)
            {
                lock (view.LabelsLock)
                {
                    all = view.LabelsByLine;
                    if (all == null)
                    {
                        var (sections, printing) = LabelSections(view, contents);
                        view.LabelsByLine = all = BuildLabels(sections, printing);
                    }
                }
            }
            return LabelsInRange(all, fromLine, toLine);
        }

        internal static List<BookTocLineLabels> LabelsInRange(Dictionary<int, BookTocLineLabels> all, int fromLine, int toLine)
        {
            var result = new List<BookTocLineLabels>();
            foreach (var (li, labels) in all) if (li >= fromLine && li <= toLine) result.Add(labels);
            result.Sort((a, b) => a.LineIndex.CompareTo(b.LineIndex));
            return result;
        }
    }
}
