using System.Text;
using MessagePack;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// A run of folder-search hits as the page stores them: every hit's place and marks as packed columns of numbers, and the
/// hits' texts as ONE UTF-8 byte block. The whole chunk is MessagePack (the app's one wire format). The page keeps the chunk
/// exactly as it arrived - in memory, and in its IndexedDB result cache - and turns a chunk's text into strings only when its
/// rows come into view, so the service forgets a hit as soon as the page has it and the page holds only numbers and bytes for
/// rows off screen.
/// Wire type: the property names are payload keys and must not change casually.
/// </summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderTextSearchChunk
{
    /// <summary>Most hits in one chunk: a window of rows decodes only the chunks it touches, so a chunk stays small.</summary>
    public const int MaxHits = 512;

    /// <summary>Hits in the chunk.</summary>
    public int Count { get; set; }
    /// <summary>The files of the chunk's hits, each once, in found order.</summary>
    public string[] Paths { get; set; } = [];
    /// <summary>Per hit: the index in <see cref="Paths"/> of its file.</summary>
    public int[] PathOfHit { get; set; } = [];
    /// <summary>Per hit: the block the document opens at (for a note, the block that refers to it).</summary>
    public int[] Blocks { get; set; } = [];
    /// <summary>Per hit: bit 0 = a footnote / endnote, bit 1 = an endnote.</summary>
    public byte[] Flags { get; set; } = [];
    /// <summary>Per hit: where its region ends in the decoded text, in UTF-16 units (region = note label, U+0001, the text).</summary>
    public int[] TextEnds { get; set; } = [];
    /// <summary>Per hit: where its marks end in <see cref="Marks"/>; the marks are (start, length) pairs into the hit's text.</summary>
    public int[] MarkEnds { get; set; } = [];
    public int[] Marks { get; set; } = [];
    /// <summary>The regions' UTF-8, concatenated.</summary>
    public byte[] Text { get; set; } = [];

    public const byte FlagNote = 1;
    public const byte FlagEndnote = 2;
    public const char LabelSeparator = (char)1;

    /// <summary>The hits packed into chunks of at most <see cref="MaxHits"/>, in order.</summary>
    public static List<UserSpaceFolderTextSearchChunk> PackAll(IReadOnlyList<(string Path, UserSpaceFolderTextSearchPreview Hit)> hits)
    {
        var chunks = new List<UserSpaceFolderTextSearchChunk>((hits.Count + MaxHits - 1) / MaxHits);
        for (int from = 0; from < hits.Count; from += MaxHits)
            chunks.Add(Pack(hits, from, Math.Min(MaxHits, hits.Count - from)));
        return chunks;
    }

    private static UserSpaceFolderTextSearchChunk Pack(IReadOnlyList<(string Path, UserSpaceFolderTextSearchPreview Hit)> hits, int from, int count)
    {
        var chunk = new UserSpaceFolderTextSearchChunk
        {
            Count = count,
            PathOfHit = new int[count], Blocks = new int[count], Flags = new byte[count], TextEnds = new int[count], MarkEnds = new int[count],
        };
        var paths = new List<string>();
        var pathIndex = new Dictionary<string, int>(StringComparer.Ordinal);
        var text = new StringBuilder();
        var marks = new List<int>();
        for (int i = 0; i < count; i++)
        {
            (string path, UserSpaceFolderTextSearchPreview hit) = hits[from + i];
            if (!pathIndex.TryGetValue(path, out int at)) { at = paths.Count; pathIndex[path] = at; paths.Add(path); }
            chunk.PathOfHit[i] = at;
            chunk.Blocks[i] = hit.BlockIndex;
            chunk.Flags[i] = (byte)((hit.IsNote ? FlagNote : 0) | (hit.IsNote && hit.IsEndnote ? FlagEndnote : 0));
            text.Append(hit.NoteLabel).Append(LabelSeparator).Append(hit.Text);
            chunk.TextEnds[i] = text.Length;
            marks.AddRange(hit.Marks);
            chunk.MarkEnds[i] = marks.Count;
        }
        chunk.Paths = paths.ToArray();
        chunk.Marks = marks.ToArray();
        chunk.Text = Encoding.UTF8.GetBytes(text.ToString());
        return chunk;
    }
}
