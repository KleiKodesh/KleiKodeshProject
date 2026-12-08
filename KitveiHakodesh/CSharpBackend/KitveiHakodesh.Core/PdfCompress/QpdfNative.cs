using System.Runtime.InteropServices;

namespace KitveiHakodesh.Core.PdfCompress;

/// <summary>P/Invoke into kk_qpdf.dll (libqpdf, qpdf-c.h / qpdfjob-c.h / qpdflogger-c.h).
/// Strings are UTF-8: qpdf opens file names as UTF-8 and converts to wide (_wfopen) on Windows,
/// so Hebrew paths work. Loaded from the download folder by <see cref="PdfCompressNativeLoader"/>.</summary>
internal static partial class QpdfNative
{
    public const string Lib = "kk_qpdf";

    public const int dl_none = 0, dl_generalized = 1;


    // job + logger
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)] public static partial IntPtr qpdfjob_init();
    [LibraryImport(Lib)] public static partial void qpdfjob_cleanup(ref IntPtr j);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)] public static partial int qpdfjob_initialize_from_json(IntPtr j, string json);
    [LibraryImport(Lib)] public static partial IntPtr qpdfjob_create_qpdf(IntPtr j);
    [LibraryImport(Lib)] public static partial int qpdfjob_write_qpdf(IntPtr j, IntPtr qpdf);
    [LibraryImport(Lib)] public static partial void qpdfjob_set_logger(IntPtr j, IntPtr logger);
    [LibraryImport(Lib)] public static partial IntPtr qpdflogger_create();
    [LibraryImport(Lib)] public static partial void qpdflogger_cleanup(ref IntPtr l);
    [LibraryImport(Lib)] public static partial void qpdflogger_set_warn(IntPtr l, int dest, IntPtr fn, IntPtr udata);
    [LibraryImport(Lib)] public static partial void qpdflogger_set_error(IntPtr l, int dest, IntPtr fn, IntPtr udata);
    [LibraryImport(Lib)] public static partial void qpdflogger_set_info(IntPtr l, int dest, IntPtr fn, IntPtr udata);

    // qpdf_data
    [LibraryImport(Lib)] public static partial void qpdf_cleanup(ref IntPtr q);
    [LibraryImport(Lib)] public static partial void qpdf_silence_errors(IntPtr q);
    [LibraryImport(Lib)] public static partial int qpdf_has_error(IntPtr q);
    [LibraryImport(Lib)] public static partial IntPtr qpdf_get_error(IntPtr q);
    [LibraryImport(Lib)] public static partial IntPtr qpdf_get_error_full_text(IntPtr q, IntPtr e);
    [LibraryImport(Lib)] public static partial int qpdf_is_encrypted(IntPtr q);
    [LibraryImport(Lib)] public static partial uint qpdf_get_root(IntPtr q);
    [LibraryImport(Lib)] public static partial int qpdf_get_num_pages(IntPtr q);
    [LibraryImport(Lib)] public static partial uint qpdf_get_page_n(IntPtr q, nuint i);

    // object handles
    [LibraryImport(Lib)] public static partial int qpdf_oh_is_stream(IntPtr q, uint oh);
    [LibraryImport(Lib)] public static partial int qpdf_oh_is_dictionary(IntPtr q, uint oh);
    [LibraryImport(Lib)] public static partial int qpdf_oh_is_array(IntPtr q, uint oh);
    [LibraryImport(Lib)] public static partial int qpdf_oh_is_integer(IntPtr q, uint oh);
    [LibraryImport(Lib)] public static partial int qpdf_oh_is_name(IntPtr q, uint oh);
    [LibraryImport(Lib)] public static partial int qpdf_oh_is_bool(IntPtr q, uint oh);
    [LibraryImport(Lib)] public static partial int qpdf_oh_get_bool_value(IntPtr q, uint oh);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)] public static partial int qpdf_oh_is_name_and_equals(IntPtr q, uint oh, string name);
    [LibraryImport(Lib)] public static partial int qpdf_oh_get_int_value_as_int(IntPtr q, uint oh);
    [LibraryImport(Lib)] public static partial IntPtr qpdf_oh_get_name(IntPtr q, uint oh);
    [LibraryImport(Lib)] public static partial int qpdf_oh_get_array_n_items(IntPtr q, uint oh);
    [LibraryImport(Lib)] public static partial uint qpdf_oh_get_array_item(IntPtr q, uint oh, int n);
    [LibraryImport(Lib)] public static partial void qpdf_oh_begin_dict_key_iter(IntPtr q, uint oh);
    [LibraryImport(Lib)] public static partial int qpdf_oh_dict_more_keys(IntPtr q);
    [LibraryImport(Lib)] public static partial IntPtr qpdf_oh_dict_next_key(IntPtr q);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)] public static partial int qpdf_oh_has_key(IntPtr q, uint oh, string key);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)] public static partial uint qpdf_oh_get_key(IntPtr q, uint oh, string key);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)] public static partial void qpdf_oh_replace_key(IntPtr q, uint oh, string key, uint item);
    [LibraryImport(Lib)] public static partial uint qpdf_oh_get_dict(IntPtr q, uint oh);
    [LibraryImport(Lib)] public static partial int qpdf_oh_get_object_id(IntPtr q, uint oh);
    [LibraryImport(Lib)] public static partial IntPtr qpdf_oh_unparse(IntPtr q, uint oh);
    [LibraryImport(Lib)] public static partial uint qpdf_oh_new_null(IntPtr q);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)] public static partial uint qpdf_oh_new_name(IntPtr q, string name);
    [LibraryImport(Lib)] public static partial int qpdf_oh_get_stream_data(IntPtr q, uint oh, int decodeLevel, out int filtered, out IntPtr buf, out nuint len);
    [LibraryImport(Lib)] public static partial void qpdf_oh_free_buffer(ref IntPtr buf);
    [LibraryImport(Lib)] public static unsafe partial void qpdf_oh_replace_stream_data(IntPtr q, uint oh, byte* buf, nuint len, uint filter, uint decodeParms);
}

/// <summary>P/Invoke into kk_jbig2.dll (our one export, see Native/kk_jbig2.cc).</summary>
internal static partial class Jbig2Native
{
    public const string Lib = "kk_jbig2";

    [LibraryImport(Lib)]
    public static unsafe partial int kk_jbig2_encode_generic(byte* bits, int width, int height, int stride, byte* output, int outCapacity);
}
