using MessagePack;

namespace KitveiHakodesh.Core.PdfText;

/// <summary>The page's request for page-strip images of one PDF (the results list's PDF rows on screen): one call per file
/// for all its rows shown, so the file is read and opened once and each page loads once.
/// Wire type: the property names are payload keys and must not change casually.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfPageCropsRequest
{
    public string Path { get; set; } = "";
    /// <summary>Per strip: its 1-based page.</summary>
    public int[] Pages { get; set; } = [];
    /// <summary>Per strip: top and bottom as fractions of the page height (2 numbers per strip).</summary>
    public float[] Bands { get; set; } = [];
    /// <summary>The drawn width in pixels (the row's width times the screen's pixel ratio).</summary>
    public int WidthPx { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfPageCropsResult
{
    /// <summary>Per strip: its PNG; empty when it could not be drawn (file gone, page unreadable).</summary>
    public byte[][] Pngs { get; set; } = [];
}

/// <summary>The page-strip images of <see cref="PdfPageCropsRequest"/>, read from the file.</summary>
public static class PdfPageCropsCommand
{
    public static PdfPageCropsResult Run(PdfPageCropsRequest request, CancellationToken cancel = default)
    {
        int count = request.Pages.Length;
        if (request.Bands.Length != count * 2) throw new ArgumentException("Bands must hold two numbers per page.");
        var strips = new (int Page, float Top, float Bottom)[count];
        for (int i = 0; i < count; i++) strips[i] = (request.Pages[i], request.Bands[i * 2], request.Bands[i * 2 + 1]);
        byte[]?[] pngs;
        try { pngs = PdfiumPageCrop.RenderPngs(File.ReadAllBytes(request.Path), strips, request.WidthPx, cancel); }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            // gone, locked or unreadable: the rows show their text instead
            Common.HandledErrorLog.Report($"Page strips of {request.Path} could not be drawn", exception);
            pngs = new byte[]?[count];
        }
        return new PdfPageCropsResult { Pngs = pngs.Select(p => p ?? []).ToArray() };
    }
}
