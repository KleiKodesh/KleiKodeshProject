using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Semantic.ChunkKeys;
using KitveiHakodesh.Semantic.Query;

namespace KitveiHakodesh.Semantic.Otzaria;

/// <summary>
/// seforim-vectors chunker.rs <c>Chunker</c> for a vector set's own recipe (engine pin a0979552): window 0's
/// embedded text and every window's key, as the resolver recomputes them from line texts. Recipes ported: the
/// production one, its anchor, and Daas p256 (chunking 3, embedding text 3, normalization 4: daas-clean-1).
/// Characters are Unicode scalars, as the Rust counts them; white space is Rust's <c>char::is_whitespace</c>.
/// </summary>
internal sealed class RecipeChunker
{
    private const string PassagePrefix = "[PASSAGE] ";

    public readonly int MinMeaningfulChars, ContextWindowLines, MaxChunkChars, MinEmbeddableChars;
    public readonly int ChunkingVersion, EmbeddingTextVersion, NormalizationVersion;
    public readonly int WindowChars, WindowOverlapChars, MaxWindowsPerLine;

    private RecipeChunker(int[] f)
    {
        (MinMeaningfulChars, ContextWindowLines, MaxChunkChars, MinEmbeddableChars) = (f[0], f[1], f[2], f[3]);
        (ChunkingVersion, EmbeddingTextVersion, NormalizationVersion) = (f[4], f[5], f[6]);
        (WindowChars, WindowOverlapChars, MaxWindowsPerLine) = (f[7], f[8], f[9]);
    }

    /// <summary>The chunker of a known recipe identity, or null for one this port does not implement (Pardes's).</summary>
    public static RecipeChunker? ByIdentity(ulong identity)
    {
        if (identity == ChunkRecipes.Production) return new([.. ChunkRecipes.ProductionFields.Select(x => (int)x)]);
        if (identity == ChunkRecipes.ProductionAnchor) return new([.. ChunkRecipes.ProductionAnchorFields.Select(x => (int)x)]);
        if (identity == ChunkRecipes.Daas) return new([.. ChunkRecipes.DaasFields.Select(x => (int)x)]);
        return null;
    }

    private bool Complete => ChunkingVersion == 3;

    /// <summary>A line as the chunker reads it: its text and its section.</summary>
    public readonly record struct Line(string Text, ulong Section);

    /// <summary>ChunkKey::of: the first 16 bytes of SHA-256(UTF-8).</summary>
    public static OxvKey KeyOf(string embeddedText)
    {
        Span<byte> hash = stackalloc byte[32];
        SHA256.HashData(Encoding.UTF8.GetBytes(embeddedText), hash);
        return new OxvKey(hash, 16);
    }

    /// <summary>Chunker::embedded_text: window 0's text, null when the line is not embedded.</summary>
    public string? EmbeddedText(IReadOnlyList<Line> lines, int index)
    {
        string text = lines[index].Text;
        int charCount = Scalars(RustTrim(text)).Length;
        if (charCount < MinEmbeddableChars) return null;
        string embedding = charCount < MinMeaningfulChars ? BuildContextText(lines, index) : text;
        string truncated = Capped(RustTrim(embedding));
        string normalized = Normalize(truncated);
        if (RustTrim(normalized).Length == 0) return null;
        return PassageText(normalized);
    }

    /// <summary>Chunker::window_keys (embedded_windows): window 0, then the windows of a long line standing
    /// alone, a repeated key recorded once.</summary>
    public List<(byte Window, OxvKey Key)> WindowKeys(IReadOnlyList<Line> lines, int index)
    {
        var output = new List<(byte, OxvKey)>();
        string? first = EmbeddedText(lines, index);
        if (first == null) return output;
        output.Add((0, KeyOf(first)));
        int[] chars = Scalars(RustTrim(lines[index].Text));
        int n = chars.Length;
        if (ChunkingVersion == 1 || n < MinMeaningfulChars || n <= MaxChunkChars) return output;
        var spans = Complete
            ? CompleteWindowSpans(chars, MaxChunkChars, WindowChars, WindowOverlapChars, MaxWindowsPerLine)
            : WindowSpans(chars, MaxChunkChars, WindowChars, WindowOverlapChars, MaxWindowsPerLine);
        for (int ordinal = 1; ordinal < spans.Count; ordinal++)
        {
            var (start, end) = spans[ordinal];
            string normalized = Normalize(Text(chars, start, end));
            if (RustTrim(normalized).Length == 0) continue;
            var key = KeyOf(PassageText(normalized));
            if (output.Exists(k => k.Item2.Equals(key))) continue;
            output.Add(((byte)ordinal, key));
        }
        return output;
    }

    private string BuildContextText(IReadOnlyList<Line> lines, int index)
    {
        ulong section = lines[index].Section;
        int start = index;
        for (int k = 0; k < ContextWindowLines; k++)
        {
            if (start == 0 || lines[start - 1].Section != section) break;
            start--;
        }
        int end = index;
        for (int k = 0; k < ContextWindowLines; k++)
        {
            if (end + 1 >= lines.Count || lines[end + 1].Section != section) break;
            end++;
        }
        var texts = new string[end - start + 1];
        for (int i = start; i <= end; i++) texts[i - start] = lines[i].Text;
        return Complete ? BalancedContextText(texts, index - start, MaxChunkChars) : string.Join(' ', texts);
    }

    /// <summary>The text under max_chunk_chars: cut between words in version 3, at the character before it.</summary>
    private string Capped(string text)
    {
        int[] chars = Scalars(text);
        int cap = Complete ? WordPrefixEnd(chars, 0, chars.Length, MaxChunkChars) : MaxChunkChars;
        return cap >= chars.Length ? text : Text(chars, 0, cap);
    }

    private string Normalize(string text) => NormalizationVersion switch
    {
        4 => DaasCleaner.Clean(text),
        1 => text,
        _ => throw new NotSupportedException($"normalization {NormalizationVersion} is not ported"),
    };

    private string PassageText(string text) => EmbeddingTextVersion == 2 ? PassagePrefix + RustTrim(text) : text;

    // ── chunker.rs helpers, over scalars ────────────────────────────────────────────────────────────────────

    /// <summary>Rust's <c>char::is_whitespace</c> (White_Space).</summary>
    internal static bool IsWhite(int c) =>
        c is (>= '\t' and <= '\r') or ' ' or 0x85 or 0xA0 or 0x1680 or (>= 0x2000 and <= 0x200A) or 0x2028 or 0x2029
            or 0x202F or 0x205F or 0x3000;

    /// <summary>Rust's <c>str::trim</c> (White_Space at both ends).</summary>
    internal static string RustTrim(string s)
    {
        int a = 0, b = s.Length;
        while (a < b && IsWhite(s[a])) a++;
        while (b > a && IsWhite(s[b - 1])) b--;
        return a == 0 && b == s.Length ? s : s[a..b];
    }

    private static int[] Scalars(string s)
    {
        var list = new List<int>(s.Length);
        foreach (var r in s.EnumerateRunes()) list.Add(r.Value);
        return [.. list];
    }

    private static string Text(int[] chars, int start, int end)
    {
        var sb = new StringBuilder(end - start);
        for (int i = start; i < end; i++) sb.Append(char.ConvertFromUtf32(chars[i]));
        return sb.ToString();
    }

    /// <summary>chunker.rs word_prefix_end over <c>chars[from..to]</c>; the end relative to <paramref name="from"/>.</summary>
    private static int WordPrefixEnd(int[] chars, int from, int to, int cap)
    {
        int len = to - from;
        if (len <= cap) return len;
        if (cap == 0) return 0;
        if (IsWhite(chars[from + cap]) || IsWhite(chars[from + cap - 1])) return cap;
        for (int at = cap - 1; at >= 1; at--) if (IsWhite(chars[from + at])) return at;
        return cap;
    }

    /// <summary>chunker.rs window_spans.</summary>
    private static List<(int, int)> WindowSpans(int[] chars, int first, int length, int overlap, int maxWindows)
    {
        int n = chars.Length;
        var spans = new List<(int, int)> { (0, Math.Min(n, first)) };
        while (true)
        {
            var (previousStart, previousEnd) = spans[^1];
            if (previousEnd >= n || spans.Count >= maxWindows) break;
            int start = Math.Max(Math.Max(previousEnd - overlap, 0), previousStart + 1);
            if (chars[start - 1] != ' ')
                for (int at = start; at < previousEnd; at++)
                    if (chars[at] == ' ') { start = at + 1; break; }
            int end = Math.Min(n, start + length);
            if (end < n)
            {
                int from = start + length / 2;
                if (from <= end)
                    for (int at = end; at >= from; at--)
                        if (chars[at] == ' ') { end = at; break; }
            }
            spans.Add((start, end));
        }
        return spans;
    }

    /// <summary>chunker.rs complete_window_spans.</summary>
    private static List<(int, int)> CompleteWindowSpans(int[] chars, int first, int length, int overlap, int maxWindows)
    {
        int n = chars.Length;
        var initial = CompleteSpansWithOverlap(chars, first, length, overlap, maxWindows);
        if (initial[^1].Item2 >= n || maxWindows <= 1) return initial;
        long firstEnd = WordPrefixEnd(chars, 0, n, first);
        long capacity = firstEnd + (long)length * (maxWindows - 1);
        if (n > capacity) return initial;
        int reduced = (int)Math.Min(overlap, (capacity - n) / (maxWindows - 1));
        var adapted = CompleteSpansWithOverlap(chars, first, length, reduced, maxWindows);
        if (adapted[^1].Item2 >= n) return adapted;
        var spans = new List<(int, int)> { (0, (int)firstEnd) };
        while (true)
        {
            int start = spans[^1].Item2;
            if (start >= n || spans.Count >= maxWindows) break;
            int remaining = maxWindows - spans.Count;
            long minimumEnd = Math.Max(0, n - (long)length * (remaining - 1));
            int naturalEnd = start + WordPrefixEnd(chars, start, n, length);
            int end = naturalEnd >= minimumEnd && naturalEnd > start ? naturalEnd : (int)Math.Min((long)start + length, n);
            spans.Add((start, end));
        }
        return spans;
    }

    /// <summary>chunker.rs complete_spans_with_overlap.</summary>
    private static List<(int, int)> CompleteSpansWithOverlap(int[] chars, int first, int length, int overlap, int maxWindows)
    {
        int n = chars.Length;
        var spans = new List<(int, int)> { (0, WordPrefixEnd(chars, 0, n, first)) };
        while (true)
        {
            var (previousStart, previousEnd) = spans[^1];
            if (previousEnd >= n || spans.Count >= maxWindows) break;
            int start = Math.Max(Math.Max(previousEnd - overlap, 0), previousStart + 1);
            if (start > 0 && !IsWhite(chars[start - 1]))
                for (int at = start; at < previousEnd; at++)
                    if (IsWhite(chars[at])) { start = at + 1; break; }
            int end = start + WordPrefixEnd(chars, start, n, length);
            if (end <= previousEnd)
            {
                start = previousEnd;
                end = start + WordPrefixEnd(chars, start, n, length);
            }
            if (end <= previousEnd) break;
            spans.Add((start, end));
        }
        return spans;
    }

    /// <summary>chunker.rs balanced_context_text.</summary>
    private static string BalancedContextText(string[] lines, int anchor, int cap)
    {
        string center = RustTrim(lines[anchor]);
        int[] centerChars = Scalars(center);
        if (centerChars.Length >= cap) return Text(centerChars, 0, WordPrefixEnd(centerChars, 0, centerChars.Length, cap));
        int[] before = Scalars(RustTrim(string.Join(' ', lines[..anchor])));
        int[] after = Scalars(RustTrim(string.Join(' ', lines[(anchor + 1)..])));
        int remaining = cap - centerChars.Length;
        string Preceding(int budget)
        {
            if (budget <= 1 || before.Length == 0) return "";
            int start = Math.Max(0, before.Length - (budget - 1));
            if (start > 0 && !IsWhite(before[start - 1]))
                for (int i = start; i < before.Length; i++)
                    if (IsWhite(before[i])) { start = i + 1; break; }
            return RustTrim(Text(before, start, before.Length));
        }
        string Following(int budget)
        {
            if (budget <= 1 || after.Length == 0) return "";
            return RustTrim(Text(after, 0, WordPrefixEnd(after, 0, after.Length, budget - 1)));
        }
        static int Cost(string text) => text.EnumerateRunes().Count() + (text.Length == 0 ? 0 : 1);
        // usize arithmetic in the Rust: a budget never goes below zero there (cost <= remaining by construction)
        string left = Preceding(remaining / 2);
        string right = Following(remaining - Cost(left));
        left = Preceding(remaining - Cost(right));
        right = Following(remaining - Cost(left));
        return string.Join(' ', new[] { left, center, right }.Where(p => p.Length > 0));
    }
}
