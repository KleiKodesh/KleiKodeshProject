using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using static KitveiHakodesh.Core.PdfCompress.QpdfNative;

namespace KitveiHakodesh.Core.PdfCompress;

public enum PdfCompressStatus { Compressed, SkippedEncrypted, SkippedSigned, SkippedSmallGain, VerifyFailed, Failed }

public sealed record PdfCompressResult(
    PdfCompressStatus Status, long OriginalBytes, long ResultBytes, int ImagesReencoded,
    int DuplicatesMerged, long ElapsedMs, string? OutputPath, string? Error)
{
    public double SavedPercent => OriginalBytes > 0 ? 100.0 * (OriginalBytes - ResultBytes) / OriginalBytes : 0;
}

/// <summary>Lossless PDF compression: one qpdf job (object streams, recompress Flate at level 9,
/// remove unreferenced resources) plus, in between read and write, our own passes through the
/// qpdf object API: black-and-white images (CCITT / Flate / LZW / RunLength / none) re-encoded as
/// JBIG2 generic (lossless) only when smaller, and byte-identical image/font streams merged.
/// Writes <paramref name="output"/> only; never touches the input. <see cref="PdfCompressVerifier"/> compares
/// the result with the original before it replaces anything.</summary>
public static class PdfCompressor
{
    /// <param name="progress">Page and page count while the images are encoded; (0, 0) while the file is written.</param>
    public static PdfCompressResult Compress(string input, string output, Action<int, int>? progress = null)
    {
        var sw = Stopwatch.StartNew();
        long origLen = new FileInfo(input).Length;
        var log = new StringBuilder();
        IntPtr job = IntPtr.Zero, logger = IntPtr.Zero, q = IntPtr.Zero;
        var logHandle = GCHandle.Alloc(log);
        IntPtr udata = GCHandle.ToIntPtr(logHandle);
        IntPtr sinkPtr;
        unsafe { sinkPtr = (IntPtr)(delegate* unmanaged[Cdecl]<IntPtr, nuint, IntPtr, int>)&LogSink; }
        try
        {
            job = qpdfjob_init();
            logger = qpdflogger_create();
            qpdflogger_set_info(logger, 3, IntPtr.Zero, IntPtr.Zero);
            qpdflogger_set_warn(logger, 4, sinkPtr, udata);
            qpdflogger_set_error(logger, 4, sinkPtr, udata);
            qpdfjob_set_logger(job, logger);
            string json = JobJson(input, output);
            if (qpdfjob_initialize_from_json(job, json) != 0) return Fail("qpdf job setup: " + log);
            q = qpdfjob_create_qpdf(job);
            if (q == IntPtr.Zero) return Fail("qpdf could not read the file: " + log);
            qpdf_silence_errors(q);
            if (qpdf_is_encrypted(q) != 0) return Done(PdfCompressStatus.SkippedEncrypted, 0, 0);
            if (IsSigned(q)) return Done(PdfCompressStatus.SkippedSigned, 0, 0);

            var pass = new ObjectPass(q);
            pass.Run(progress);
            foreach (var e in pass.StreamErrors) log.AppendLine("stream left as is: " + e);
            if (qpdf_has_error(q) != 0)
                return Fail("qpdf object pass: " + ErrorText(q));
            progress?.Invoke(0, 0);
            int rc = qpdfjob_write_qpdf(job, q);
            if (rc != 0 && rc != 3) return Fail($"qpdf write exit {rc}: {log}");
            long newLen = new FileInfo(output).Length;
            return new PdfCompressResult(PdfCompressStatus.Compressed, origLen, newLen, pass.ImagesReencoded,
                pass.DuplicatesMerged, sw.ElapsedMilliseconds, output, log.Length > 0 ? log.ToString() : null);
        }
        catch (Exception ex)
        {
            return Fail(ex.ToString() + (log.Length > 0 ? "\nqpdf: " + log : ""));
        }
        finally
        {
            if (q != IntPtr.Zero) qpdf_cleanup(ref q);
            if (job != IntPtr.Zero) qpdfjob_cleanup(ref job);
            if (logger != IntPtr.Zero) qpdflogger_cleanup(ref logger);
            logHandle.Free();
        }

        PdfCompressResult Done(PdfCompressStatus s, int img, int dup)
        {
            TryDelete(output);
            return new(s, origLen, origLen, img, dup, sw.ElapsedMilliseconds, null, null);
        }
        PdfCompressResult Fail(string err)
        {
            TryDelete(output);
            return new(PdfCompressStatus.Failed, origLen, origLen, 0, 0, sw.ElapsedMilliseconds, null, err);
        }
    }

    /// <summary>The qpdf job (qpdfjob JSON, camelCase keys). Utf8JsonWriter: AOT-safe, escapes paths.</summary>
    static string JobJson(string input, string output)
    {
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms))
        {
            w.WriteStartObject();
            w.WriteString("inputFile", input);
            w.WriteString("outputFile", output);
            w.WriteString("objectStreams", "generate");
            w.WriteString("recompressFlate", "");
            w.WriteString("compressionLevel", "9");
            w.WriteString("removeUnreferencedResources", "yes");
            w.WriteString("warningExit0", "");
            w.WriteEndObject();
        }
        return Encoding.UTF8.GetString(ms.ToArray());
    }

    [UnmanagedCallersOnly(CallConvs = [typeof(System.Runtime.CompilerServices.CallConvCdecl)])]
    static int LogSink(IntPtr data, nuint len, IntPtr udata)
    {
        try { ((StringBuilder)GCHandle.FromIntPtr(udata).Target!).Append(Marshal.PtrToStringUTF8(data, (int)len)); }
        catch (Exception) { /* a log line lost must never unwind into native code */ }
        return 0;
    }

    static void TryDelete(string p) { if (File.Exists(p)) File.Delete(p); }

    internal static string ErrorText(IntPtr q) =>
        Marshal.PtrToStringUTF8(qpdf_get_error_full_text(q, qpdf_get_error(q))) ?? "unknown qpdf error";

    static bool IsSigned(IntPtr q)
    {
        uint root = qpdf_get_root(q);
        if (qpdf_oh_has_key(q, root, "/AcroForm") == 0) return false;
        uint af = qpdf_oh_get_key(q, root, "/AcroForm");
        if (qpdf_oh_has_key(q, af, "/SigFlags") == 0) return false;
        uint f = qpdf_oh_get_key(q, af, "/SigFlags");
        return qpdf_oh_is_integer(q, f) != 0 && (qpdf_oh_get_int_value_as_int(q, f) & 1) != 0;
    }

    /// <summary>Walks every page's resources (and nested forms) once.</summary>
    sealed class ObjectPass(IntPtr q)
    {
        public int ImagesReencoded, DuplicatesMerged;
        public readonly List<string> StreamErrors = [];
        readonly HashSet<int> _seen = [];
        readonly Dictionary<string, uint> _byHash = [];

        public void Run(Action<int, int>? progress)
        {
            int n = qpdf_get_num_pages(q);
            for (int i = 0; i < n; i++)
            {
                progress?.Invoke(i + 1, n);
                uint page = qpdf_get_page_n(q, (nuint)i);
                uint res = InheritedResources(page);
                if (res != 0) Resources(res);
            }
        }

        uint InheritedResources(uint node)
        {
            for (int depth = 0; depth < 64 && qpdf_oh_is_dictionary(q, node) != 0; depth++)
            {
                if (qpdf_oh_has_key(q, node, "/Resources") != 0)
                {
                    uint r = qpdf_oh_get_key(q, node, "/Resources");
                    return qpdf_oh_is_dictionary(q, r) != 0 ? r : 0;
                }
                if (qpdf_oh_has_key(q, node, "/Parent") == 0) break;
                node = qpdf_oh_get_key(q, node, "/Parent");
            }
            return 0;
        }

        static List<string> Keys(IntPtr q, uint dict)
        {
            var keys = new List<string>();
            qpdf_oh_begin_dict_key_iter(q, dict);
            while (qpdf_oh_dict_more_keys(q) != 0) keys.Add(Marshal.PtrToStringUTF8(qpdf_oh_dict_next_key(q))!);
            return keys;
        }

        void Resources(uint res)
        {
            if (qpdf_oh_has_key(q, res, "/XObject") != 0)
            {
                uint xd = qpdf_oh_get_key(q, res, "/XObject");
                if (qpdf_oh_is_dictionary(q, xd) != 0)
                    foreach (var k in Keys(q, xd)) XObject(xd, k);
            }
            if (qpdf_oh_has_key(q, res, "/Font") != 0)
            {
                uint fd = qpdf_oh_get_key(q, res, "/Font");
                if (qpdf_oh_is_dictionary(q, fd) != 0)
                    foreach (var k in Keys(q, fd)) Font(qpdf_oh_get_key(q, fd, k));
            }
        }

        void XObject(uint parent, string key)
        {
            uint xo = qpdf_oh_get_key(q, parent, key);
            if (qpdf_oh_is_stream(q, xo) == 0) return;
            if (MergeIfDuplicate(parent, key, xo)) return;
            int id = qpdf_oh_get_object_id(q, xo);
            if (id != 0 && !_seen.Add(id)) return;
            uint d = qpdf_oh_get_dict(q, xo);
            uint st = qpdf_oh_get_key(q, d, "/Subtype");
            if (qpdf_oh_is_name_and_equals(q, st, "/Image") != 0) TryJbig2(xo, d);
            else if (qpdf_oh_is_name_and_equals(q, st, "/Form") != 0)
            {
                uint r = qpdf_oh_get_key(q, d, "/Resources");
                if (qpdf_oh_is_dictionary(q, r) != 0) Resources(r);
            }
        }

        void Font(uint font)
        {
            if (qpdf_oh_is_dictionary(q, font) == 0) return;
            int id = qpdf_oh_get_object_id(q, font);
            if (id != 0 && !_seen.Add(id)) return;
            uint desc = qpdf_oh_get_key(q, font, "/FontDescriptor");
            if (qpdf_oh_is_dictionary(q, desc) == 0 && qpdf_oh_has_key(q, font, "/DescendantFonts") != 0)
            {
                uint arr = qpdf_oh_get_key(q, font, "/DescendantFonts");
                if (qpdf_oh_is_array(q, arr) != 0 && qpdf_oh_get_array_n_items(q, arr) > 0)
                    desc = qpdf_oh_get_key(q, qpdf_oh_get_array_item(q, arr, 0), "/FontDescriptor");
            }
            if (qpdf_oh_is_dictionary(q, desc) == 0) return;
            foreach (var k in new[] { "/FontFile", "/FontFile2", "/FontFile3" })
            {
                if (qpdf_oh_has_key(q, desc, k) == 0) continue;
                uint s = qpdf_oh_get_key(q, desc, k);
                if (qpdf_oh_is_stream(q, s) != 0) MergeIfDuplicate(desc, k, s);
            }
        }

        /// <summary>Same raw bytes + same dictionary (minus /Length) as a stream seen before:
        /// point this reference at the first one. The copy becomes unreferenced and is not written.</summary>
        bool MergeIfDuplicate(uint parent, string key, uint stream)
        {
            int id = qpdf_oh_get_object_id(q, stream);
            if (id == 0) return false;
            byte[]? raw = StreamData(stream, dl_none, out _);
            if (raw == null) return false;
            string dict = Marshal.PtrToStringUTF8(qpdf_oh_unparse(q, qpdf_oh_get_dict(q, stream))) ?? "";
            dict = System.Text.RegularExpressions.Regex.Replace(dict, @"/Length \d+ \d+ R|/Length \d+", "");
            string h = Convert.ToHexString(SHA256.HashData(raw)) + "|" + dict;
            if (_byHash.TryGetValue(h, out uint first))
            {
                if (qpdf_oh_get_object_id(q, first) == id) return false;
                qpdf_oh_replace_key(q, parent, key, first);
                DuplicatesMerged++;
                return true;
            }
            _byHash[h] = stream;
            return false;
        }

        byte[]? StreamData(uint s, int level, out bool filtered)
        {
            filtered = false;
            if (qpdf_oh_get_stream_data(q, s, level, out int f, out IntPtr buf, out nuint len) != 0 || buf == IntPtr.Zero)
            {
                if (buf != IntPtr.Zero) qpdf_oh_free_buffer(ref buf);
                if (qpdf_has_error(q) != 0) StreamErrors.Add(ErrorText(q)); // reading it clears it
                return null;
            }
            try
            {
                filtered = f != 0;
                var b = new byte[(int)len];
                Marshal.Copy(buf, b, 0, b.Length);
                return b;
            }
            finally { qpdf_oh_free_buffer(ref buf); }
        }

        int IntKey(uint d, string k, int dflt)
        {
            if (qpdf_oh_has_key(q, d, k) == 0) return dflt;
            uint v = qpdf_oh_get_key(q, d, k);
            return qpdf_oh_is_integer(q, v) != 0 ? qpdf_oh_get_int_value_as_int(q, v) : dflt;
        }
        bool BoolKey(uint d, string k)
        {
            if (qpdf_oh_has_key(q, d, k) == 0) return false;
            uint v = qpdf_oh_get_key(q, d, k);
            return qpdf_oh_is_bool(q, v) != 0 && qpdf_oh_get_bool_value(q, v) != 0;
        }

        unsafe void TryJbig2(uint xo, uint d)
        {
            bool mask = BoolKey(d, "/ImageMask");
            if (!mask && IntKey(d, "/BitsPerComponent", 0) != 1) return;
            int w = IntKey(d, "/Width", 0), h = IntKey(d, "/Height", 0);
            if (w <= 0 || h <= 0 || (long)w * h > 400_000_000) return;
            int stride = (w + 7) / 8;

            uint filter = qpdf_oh_get_key(q, d, "/Filter");
            uint parms = qpdf_oh_get_key(q, d, "/DecodeParms");
            if (qpdf_oh_is_array(q, filter) != 0)
            {
                if (qpdf_oh_get_array_n_items(q, filter) != 1) { if (!AllGeneral(filter)) return; }
                else
                {
                    filter = qpdf_oh_get_array_item(q, filter, 0);
                    if (qpdf_oh_is_array(q, parms) != 0) parms = qpdf_oh_get_array_n_items(q, parms) > 0 ? qpdf_oh_get_array_item(q, parms, 0) : 0;
                }
            }
            byte[]? raw = StreamData(xo, dl_none, out _);
            if (raw == null || raw.Length < 64) return;

            byte[]? samples;
            if (qpdf_oh_is_name_and_equals(q, filter, "/CCITTFaxDecode") != 0)
            {
                bool hasP = parms != 0 && qpdf_oh_is_dictionary(q, parms) != 0;
                int cols = hasP ? IntKey(parms, "/Columns", 1728) : 1728;
                if (cols != w) return;
                var p = new CcittFaxDecoder.Params(hasP ? IntKey(parms, "/K", 0) : 0, cols, h,
                    hasP && BoolKey(parms, "/EncodedByteAlign"), hasP && BoolKey(parms, "/BlackIs1"));
                try { samples = CcittFaxDecoder.Decode(raw, p, h); }
                catch (Exception) { return; } // image stays as it is; the rest of the file still compresses
            }
            else if (qpdf_oh_is_name(q, filter) != 0 && !IsGeneral(filter)) return; // DCT, JPX, JBIG2: leave
            else
            {
                samples = StreamData(xo, dl_generalized, out bool ok);
                if (samples == null || (!ok && qpdf_oh_has_key(q, d, "/Filter") != 0)) return;
            }
            if (samples.Length < (long)stride * h) return;

            // PDF sample 0 = black for DeviceGray / default ImageMask decode; JBIG2 bit 1 = black and
            // the JBIG2Decode filter inverts back, so the decoded samples stay exactly the same.
            var bits = new byte[stride * h];
            for (int i = 0; i < bits.Length; i++) bits[i] = (byte)~samples[i];
            var outBuf = new byte[raw.Length - 1];
            int n;
            fixed (byte* pb = bits) fixed (byte* po = outBuf)
                n = Jbig2Native.kk_jbig2_encode_generic(pb, w, h, stride, po, outBuf.Length);
            if (n < 0) throw new InvalidOperationException($"jbig2 encoder error {n} (image {w}x{h})");
            if (n == 0) return; // not smaller
            fixed (byte* po = outBuf)
                qpdf_oh_replace_stream_data(q, xo, po, (nuint)n, qpdf_oh_new_name(q, "/JBIG2Decode"), qpdf_oh_new_null(q));
            ImagesReencoded++;
        }

        bool IsGeneral(uint name) =>
            qpdf_oh_is_name_and_equals(q, name, "/FlateDecode") != 0 || qpdf_oh_is_name_and_equals(q, name, "/LZWDecode") != 0
            || qpdf_oh_is_name_and_equals(q, name, "/RunLengthDecode") != 0 || qpdf_oh_is_name_and_equals(q, name, "/ASCII85Decode") != 0
            || qpdf_oh_is_name_and_equals(q, name, "/ASCIIHexDecode") != 0;

        bool AllGeneral(uint arr)
        {
            int c = qpdf_oh_get_array_n_items(q, arr);
            for (int i = 0; i < c; i++) if (!IsGeneral(qpdf_oh_get_array_item(q, arr, i))) return false;
            return true;
        }
    }
}
