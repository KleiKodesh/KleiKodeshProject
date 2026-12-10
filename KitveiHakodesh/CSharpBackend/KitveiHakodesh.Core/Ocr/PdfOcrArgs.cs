using MessagePack;

namespace KitveiHakodesh.Core.Ocr;

/// <summary>pdfOcrArea: an area the reader selected (pieces on one or more pages, top to bottom).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfOcrAreaArgs
{
    public PdfOcrSource? Source { get; set; }
    public List<PdfOcrAreaPiece>? Areas { get; set; }
    /// <summary>hebrew, rashi, mixed or english (the reader's names).</summary>
    public string? Script { get; set; }
}

/// <summary>A piece of a page as shown (its own rotation applied): fractions 0..1, top-down.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfOcrAreaPiece
{
    public int PageIndex { get; set; }
    public double Left { get; set; }
    public double Top { get; set; }
    public double Right { get; set; }
    public double Bottom { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfOcrAreaResult
{
    public string Text { get; set; } = "";
}

/// <summary>pdfOcrTextLayerStream / pdfOcrHeadersStream: pages to read (0-based).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfOcrPagesArgs
{
    public PdfOcrSource? Source { get; set; }
    public List<int>? Pages { get; set; }
    public string? Script { get; set; }
    /// <summary>The text layer's drawing resolution (200 fast, 300 accurate).</summary>
    public int Dpi { get; set; }
}

public static class PdfOcrScripts
{
    public static OcrScript Parse(string? name) => name switch
    {
        "rashi" => OcrScript.Rashi,
        "mixed" => OcrScript.Mixed,
        "english" => OcrScript.English,
        _ => OcrScript.Hebrew,
    };
}
