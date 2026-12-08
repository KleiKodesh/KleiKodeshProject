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

    // Columns only the INDEXED folder search fills (UserSpaceFolderIndexSearch); empty in the no-index folder search's chunks.
    /// <summary>Per hit: the note's index among the document's notes (body order, the notes pane's rows); -1 for body text and PDF pages.</summary>
    public int[] NoteIndexes { get; set; } = [];
    /// <summary>Per hit: the snippet's score as the engine located it (raw span of the tightest window, smaller = closer; the same
    /// number over every folder searched together).</summary>
    public int[] Scores { get; set; } = [];
    /// <summary>Per hit: words between the matched words in the tightest window.</summary>
    public int[] WordDistances { get; set; } = [];
    /// <summary>Per hit: the engine's BM25 relevance over the union of the folders' indexes (bigger = better match; NaN = none);
    /// the page's "best match" order. Empty in the no-index folder search's chunks.</summary>
    public float[] Relevances { get; set; } = [];
    /// <summary>Per hit: the engine line id as two 32-bit halves (ids pass 2^53, a JS number's exact range): (high &lt;&lt; 32) | (uint)low.
    /// Indexed search; a pending hit's snippet is asked for with it.</summary>
    public int[] LineIdHighs { get; set; } = [];
    /// <summary>Every hit of the chunk is pending (<see cref="PackPending"/>): only <see cref="Paths"/>, <see cref="PathOfHit"/>,
    /// <see cref="Relevances"/> and the line ids are sent; the page fills the other columns itself (flags = pending, blocks = -1).</summary>
    public bool AllPending { get; set; }
    public int[] LineIdLows { get; set; } = [];
    /// <summary>Indexed search, per hit: a PDF hit's page strip as (top, bottom) fractions of the page height, NaN for none
    /// (the row shows the text). The page asks for the strip's image when the row is shown (pdfPageCrops).</summary>
    public float[] CropBands { get; set; } = [];
    /// <summary>Per hit: where its marked-word boxes end in <see cref="CropMarks"/>; each box is 4 numbers (left, top, right,
    /// bottom): x a fraction of the page width, y of the strip's height.</summary>
    public int[] CropMarkEnds { get; set; } = [];
    public float[] CropMarks { get; set; } = [];

    public const byte FlagNote = 1;
    public const byte FlagEndnote = 2;
    /// <summary>A PDF hit: <see cref="Blocks"/> holds the page number (1-based) instead of a block.</summary>
    public const byte FlagPdfPage = 4;
    /// <summary>An indexed-search hit sent without its text, place or note (path and relevance only): the page asks for them
    /// when the row comes into view (<see cref="UserSpaceFolderIndexSnippetsRequest"/>).</summary>
    public const byte FlagPending = 8;
    public const char LabelSeparator = (char)1;

    /// <summary>Most pending hits in one chunk: they carry no text, so a large chunk costs a window nothing to decode.</summary>
    public const int MaxPendingHits = 4096;

    /// <summary>Pending hits (an indexed search's, sent without their text) packed lean, <see cref="MaxPendingHits"/> per chunk.</summary>
    public static List<UserSpaceFolderTextSearchChunk> PackPending(IReadOnlyList<(string Path, float Relevance, long LineId)> hits)
    {
        var chunks = new List<UserSpaceFolderTextSearchChunk>((hits.Count + MaxPendingHits - 1) / MaxPendingHits);
        for (int from = 0; from < hits.Count; from += MaxPendingHits)
        {
            int count = Math.Min(MaxPendingHits, hits.Count - from);
            var chunk = new UserSpaceFolderTextSearchChunk
            {
                Count = count, AllPending = true,
                PathOfHit = new int[count], Relevances = new float[count], LineIdHighs = new int[count], LineIdLows = new int[count],
            };
            var paths = new List<string>();
            var pathIndex = new Dictionary<string, int>(StringComparer.Ordinal);
            for (int i = 0; i < count; i++)
            {
                (string path, float relevance, long lineId) = hits[from + i];
                if (!pathIndex.TryGetValue(path, out int at)) { at = paths.Count; pathIndex[path] = at; paths.Add(path); }
                chunk.PathOfHit[i] = at;
                chunk.Relevances[i] = relevance;
                chunk.LineIdHighs[i] = (int)(lineId >> 32);
                chunk.LineIdLows[i] = (int)lineId;
            }
            chunk.Paths = paths.ToArray();
            chunks.Add(chunk);
        }
        return chunks;
    }

    /// <summary>The hits packed into chunks of at most <see cref="MaxHits"/>, in order. <paramref name="withIndexColumns"/>: fill
    /// <see cref="NoteIndexes"/>, <see cref="Scores"/>, <see cref="WordDistances"/> and <see cref="Relevances"/> (the indexed search).</summary>
    public static List<UserSpaceFolderTextSearchChunk> PackAll(IReadOnlyList<(string Path, UserSpaceFolderTextSearchPreview Hit)> hits, bool withIndexColumns = false)
    {
        var chunks = new List<UserSpaceFolderTextSearchChunk>((hits.Count + MaxHits - 1) / MaxHits);
        for (int from = 0; from < hits.Count; from += MaxHits)
            chunks.Add(Pack(hits, from, Math.Min(MaxHits, hits.Count - from), withIndexColumns));
        return chunks;
    }

    private static UserSpaceFolderTextSearchChunk Pack(IReadOnlyList<(string Path, UserSpaceFolderTextSearchPreview Hit)> hits, int from, int count, bool withIndexColumns)
    {
        var chunk = new UserSpaceFolderTextSearchChunk
        {
            Count = count,
            PathOfHit = new int[count], Blocks = new int[count], Flags = new byte[count], TextEnds = new int[count], MarkEnds = new int[count],
        };
        if (withIndexColumns) { chunk.NoteIndexes = new int[count]; chunk.Scores = new int[count]; chunk.WordDistances = new int[count]; chunk.Relevances = new float[count]; chunk.LineIdHighs = new int[count]; chunk.LineIdLows = new int[count]; chunk.CropBands = new float[count * 2]; chunk.CropMarkEnds = new int[count]; }
        var cropMarks = new List<float>();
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
            chunk.Flags[i] = (byte)((hit.IsNote ? FlagNote : 0) | (hit.IsNote && hit.IsEndnote ? FlagEndnote : 0) | (hit.IsPdfPage ? FlagPdfPage : 0) | (hit.IsPending ? FlagPending : 0));
            if (withIndexColumns) { chunk.NoteIndexes[i] = hit.NoteIndex; chunk.Scores[i] = hit.Score; chunk.WordDistances[i] = hit.WordDistance; chunk.Relevances[i] = hit.Relevance ?? float.NaN; chunk.LineIdHighs[i] = (int)(hit.LineId >> 32); chunk.LineIdLows[i] = (int)hit.LineId; }
            if (withIndexColumns)
            {
                chunk.CropBands[i * 2] = hit.Crop?.Top ?? float.NaN;
                chunk.CropBands[i * 2 + 1] = hit.Crop?.Bottom ?? float.NaN;
                if (hit.Crop is { } crop) cropMarks.AddRange(crop.Marks);
                chunk.CropMarkEnds[i] = cropMarks.Count;
            }
            text.Append(hit.NoteLabel).Append(LabelSeparator).Append(hit.Text);
            chunk.TextEnds[i] = text.Length;
            marks.AddRange(hit.Marks);
            chunk.MarkEnds[i] = marks.Count;
        }
        chunk.Paths = paths.ToArray();
        chunk.Marks = marks.ToArray();
        if (withIndexColumns) chunk.CropMarks = cropMarks.ToArray();
        chunk.Text = Encoding.UTF8.GetBytes(text.ToString());
        return chunk;
    }
}
