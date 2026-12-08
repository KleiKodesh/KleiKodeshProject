using System.Text.Json;
using KitveiHakodesh.Core.PdfCompress;

// pdfcompress <native-dll-dir> <input.pdf> <output.pdf>
// Prints one JSON line with the result. Exit 0 = compressed or skipped, 1 = failed.
if (args.Length != 3)
{
    Console.Error.WriteLine("usage: pdfcompress <native-dll-dir> <input.pdf> <output.pdf>");
    return 2;
}
PdfCompressNativeLoader.Use(args[0]);
var r = PdfCompressor.Compress(args[1], args[2]);
Console.WriteLine(JsonSerializer.Serialize(new
{
    status = r.Status.ToString(), r.OriginalBytes, r.ResultBytes, savedPercent = Math.Round(r.SavedPercent, 2),
    r.ImagesReencoded, r.DuplicatesMerged, r.ElapsedMs, r.Error,
}));
return r.Status == PdfCompressStatus.Failed ? 1 : 0;
