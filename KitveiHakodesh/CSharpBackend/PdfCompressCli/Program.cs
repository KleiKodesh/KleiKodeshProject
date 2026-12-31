using System.Diagnostics;
using System.Text.Json;
using KitveiHakodesh.Core.PdfCompress;

// pdfcompress <native-dll-dir> <input.pdf> <output.pdf>
// Compresses, then checks the result against the input as the app does. Prints one JSON line. Exit 0 = compressed or skipped, 1 = failed or different.
if (args.Length != 3)
{
    Console.Error.WriteLine("usage: pdfcompress <native-dll-dir> <input.pdf> <output.pdf>");
    return 2;
}
PdfCompressNativeLoader.Use(args[0]);
var r = PdfCompressor.Compress(args[1], args[2]);
string? difference = null;
var watch = Stopwatch.StartNew();
if (r.Status == PdfCompressStatus.Compressed)
{
    try { difference = PdfCompressVerifier.FirstDifference(args[1], args[2]); }
    catch (Exception exception) { difference = "the check failed: " + exception; }
}
Console.WriteLine(JsonSerializer.Serialize(new
{
    status = r.Status.ToString(), originalBytes = r.OriginalBytes, resultBytes = r.ResultBytes,
    savedPercent = Math.Round(r.SavedPercent, 2), imagesReencoded = r.ImagesReencoded,
    duplicatesMerged = r.DuplicatesMerged, elapsedMs = r.ElapsedMs, checkMs = watch.ElapsedMilliseconds, difference, error = r.Error,
}));
return r.Status == PdfCompressStatus.Failed || difference is not null ? 1 : 0;
