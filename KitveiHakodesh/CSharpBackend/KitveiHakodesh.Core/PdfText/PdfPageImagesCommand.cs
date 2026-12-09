using MessagePack;

namespace KitveiHakodesh.Core.PdfText;

/// <summary>The page's request for page strips of one PDF (the folder search's PDF rows on screen). Wire type: the property names are payload keys and must not change casually.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfPageImagesRequest
{
    public string Path { get; set; } = "";
    /// <summary>Per strip: its 1-based page.</summary>
    public int[] Pages { get; set; } = [];
    /// <summary>Per strip: the words to centre it on and box when it has no <see cref="Positions"/> (the hit's marked words, else the query's plain words).</summary>
    public string[][] Words { get; set; } = [];
    /// <summary>Per strip: the hit's rough place as a fraction of the page's height, for a page whose text does not hold the words
    /// (a scan); NaN = the middle.</summary>
    public float[] Centers { get; set; } = [];
    /// <summary>Per strip: the hit's matched word positions from the index (0-based, the engine's word numbering of the page's
    /// text): those words are boxed exactly. Missing or empty = <see cref="Words"/> found in the text.</summary>
    public int[][] Positions { get; set; } = [];
    /// <summary>Per strip: the page's top instead (its running head: where in the book the page is). Missing = strips.</summary>
    public bool[] PageTops { get; set; } = [];
    /// <summary>Per strip: the whole page instead (the page preview). Missing = strips.</summary>
    public bool[] WholePages { get; set; } = [];
    /// <summary>The drawn width in pixels (the row's width times the screen's pixel ratio).</summary>
    public int WidthPx { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfPageImagesResult
{
    /// <summary>Per strip: its grayscale PNG; empty when it could not be drawn (file gone, page unreadable).</summary>
    public byte[][] Pngs { get; set; } = [];
    /// <summary>Per strip: where its word boxes end in <see cref="Marks"/>; 4 numbers per box (left, top, right, bottom: x a
    /// fraction of the width, y of the strip's height).</summary>
    public int[] MarkEnds { get; set; } = [];
    public float[] Marks { get; set; } = [];
}

/// <summary>The page images of <see cref="PdfPageImagesRequest"/>, drawn from the file.</summary>
public static class PdfPageImagesCommand
{
    public static PdfPageImagesResult Run(PdfPageImagesRequest request, CancellationToken cancel = default)
    {
        int count = request.Pages.Length;
        var asks = new PdfStripRequest[count];
        for (int i = 0; i < count; i++)
            asks[i] = new PdfStripRequest(request.Pages[i], i < request.Words.Length ? request.Words[i] ?? [] : [], i < request.Centers.Length ? request.Centers[i] : float.NaN,
                i < request.WholePages.Length && request.WholePages[i], i < request.Positions.Length ? request.Positions[i] ?? [] : [], i < request.PageTops.Length && request.PageTops[i]);
        PdfStripImage?[] images;
        try { images = PdfiumPageImages.Render(request.Path, asks, request.WidthPx, cancel); }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            // gone, locked or unreadable: the rows show their text instead (the page reads it when a strip comes back empty)
            Common.HandledErrorLog.Report($"Page images of {request.Path} could not be drawn", exception);
            images = new PdfStripImage?[count];
        }
        var result = new PdfPageImagesResult { Pngs = new byte[count][], MarkEnds = new int[count] };
        var marks = new List<float>();
        for (int i = 0; i < count; i++)
        {
            result.Pngs[i] = images[i]?.Png ?? [];
            if (images[i] is { } image) marks.AddRange(image.Marks);
            result.MarkEnds[i] = marks.Count;
        }
        result.Marks = marks.ToArray();
        return result;
    }
}
