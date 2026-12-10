using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.Ocr;

/// <summary>The scripts the reader offers; each maps to Tesseract models in Ocr\tessdata beside the service.</summary>
public enum OcrScript { Hebrew, Rashi, Mixed, English }

/// <summary>
/// Native Tesseract for the service: loads kk_ocr.dll (Ocr\x64 beside the service) and keeps ready
/// engines per script. An engine (TessBaseAPI with its models loaded) is used by one thread at a time: callers
/// <see cref="Rent"/> one and return it by disposing the lease. Up to <see cref="MaxIdlePerScript"/> stay loaded per
/// script; models load once per engine (heb about 30 ms, heb+DictaRashi more).
/// </summary>
public static class TesseractLibrary
{
    private const int MaxIdlePerScript = 4;
    private static readonly object LoadGate = new();
    private static bool _loaded;
    private static readonly ConcurrentDictionary<OcrScript, ConcurrentBag<nint>> Idle = new();

    internal static string Languages(OcrScript script) => script switch
    {
        OcrScript.Rashi => "DictaRashi",
        OcrScript.Mixed => "heb+DictaRashi",
        OcrScript.English => "eng",
        _ => "heb",
    };

    internal static string TessdataDirPath =>
        AppFileLocator.FindDirectory(Path.Combine("Ocr", "tessdata"))
        ?? throw new DirectoryNotFoundException("Ocr\\tessdata (the OCR models) is not installed beside the service");

    /// <summary>Loads kk_ocr.dll by full path once; later by-name imports bind to it.</summary>
    internal static void EnsureLoaded()
    {
        if (_loaded) return;
        lock (LoadGate)
        {
            if (_loaded) return;
            string dir = AppFileLocator.FindDirectory(Path.Combine("Ocr", "x64"))
                ?? throw new DirectoryNotFoundException("Ocr\\x64 (kk_ocr.dll) is not installed beside the service");
            NativeLibrary.Load(Path.Combine(dir, TesseractNative.Tesseract + ".dll"));
            TesseractNative.SetMsgSeverity(TesseractNative.LeptSeverityNone);
            _loaded = true;
        }
    }

    /// <summary>A ready engine for <paramref name="script"/>; dispose the lease to give it back.</summary>
    public static Lease Rent(OcrScript script)
    {
        EnsureLoaded();
        if (Idle.GetOrAdd(script, _ => []).TryTake(out nint api)) return new Lease(script, api);
        api = TesseractNative.Create();
        int status = TesseractNative.Init2(api, TessdataDirPath, Languages(script), TesseractNative.OemLstmOnly);
        if (status != 0)
        {
            TesseractNative.Delete(api);
            throw new InvalidOperationException($"Tesseract could not load the {Languages(script)} models from {TessdataDirPath} (status {status})");
        }
        return new Lease(script, api);
    }

    private static void GiveBack(OcrScript script, nint api)
    {
        TesseractNative.Clear(api);
        var bag = Idle.GetOrAdd(script, _ => []);
        if (bag.Count < MaxIdlePerScript) bag.Add(api);
        else TesseractNative.Delete(api);
    }

    public sealed class Lease(OcrScript script, nint api) : IDisposable
    {
        private nint _api = api;
        internal nint Api => _api != 0 ? _api : throw new ObjectDisposedException(nameof(Lease));

        /// <summary>Reads <paramref name="image"/> (or only <paramref name="rect"/> of it) and returns the UTF-8 text.</summary>
        internal string Read(GrayImage image, int pageSegMode, (int Left, int Top, int Width, int Height)? rect = null)
        {
            nint pix = image.ToPix();
            try
            {
                TesseractNative.SetPageSegMode(Api, pageSegMode);
                TesseractNative.SetImage2(Api, pix);
                TesseractNative.SetSourceResolution(Api, image.Dpi);
                if (rect is { } r) TesseractNative.SetRectangle(Api, r.Left, r.Top, r.Width, r.Height);
                if (TesseractNative.Recognize(Api, 0) != 0) throw new InvalidOperationException("Tesseract could not read the image");
                return TakeText(TesseractNative.GetUtf8Text(Api));
            }
            finally
            {
                unsafe { TesseractNative.PixDestroy(&pix); }
            }
        }

        /// <summary>The first text line of <paramref name="image"/> read alone: Tesseract's layout analysis finds the lines (cheap: no
        /// text is read), the topmost one at least <paramref name="minHeight"/> px high and <paramref name="minWidth"/> px wide is
        /// read as a single line. Null when there is no such line.</summary>
        internal unsafe string? ReadFirstLine(GrayImage image, int minHeight, int minWidth)
        {
            nint pix = image.ToPix();
            try
            {
                TesseractNative.SetPageSegMode(Api, TesseractNative.PsmAuto);
                TesseractNative.SetImage2(Api, pix);
                TesseractNative.SetSourceResolution(Api, image.Dpi);
                nint lines = TesseractNative.AnalyseLayout(Api);
                if (lines == 0) return null;
                (int L, int T, int R, int B)? first = null;
                try
                {
                    do
                    {
                        int l, t, r, b;
                        if (!TesseractNative.PageIteratorBoundingBox(lines, TesseractNative.LevelTextLine, &l, &t, &r, &b)) continue;
                        if (b - t < minHeight || r - l < minWidth) continue;
                        if (first is null || t < first.Value.T) first = (l, t, r, b);
                    }
                    while (TesseractNative.PageIteratorNext(lines, TesseractNative.LevelTextLine));
                }
                finally { TesseractNative.PageIteratorDelete(lines); }
                if (first is not { } line) return null;
                int pad = Math.Max(2, (line.B - line.T) / 5);
                int top = Math.Max(0, line.T - pad), bottom = Math.Min(image.Height, line.B + pad);
                int left = Math.Max(0, line.L - pad), right = Math.Min(image.Width, line.R + pad);
                TesseractNative.SetPageSegMode(Api, TesseractNative.PsmSingleLine);
                TesseractNative.SetRectangle(Api, left, top, right - left, bottom - top);
                if (TesseractNative.Recognize(Api, 0) != 0) throw new InvalidOperationException("Tesseract could not read the line");
                return TakeText(TesseractNative.GetUtf8Text(Api)).Trim();
            }
            finally
            {
                TesseractNative.PixDestroy(&pix);
            }
        }

        public void Dispose()
        {
            nint api = Interlocked.Exchange(ref _api, 0);
            if (api != 0) GiveBack(script, api);
        }
    }

    internal static string TakeText(nint utf8)
    {
        if (utf8 == 0) return "";
        try { return Marshal.PtrToStringUTF8(utf8) ?? ""; }
        finally { TesseractNative.DeleteText(utf8); }
    }
}
