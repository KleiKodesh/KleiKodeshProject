using System;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Text;

namespace KitveiHakodesh.Semantic.Pardes;

/// <summary>A format error in a Lucene index (the Rust engine's <c>Error::Format("lucene: ...")</c>).</summary>
public sealed class LuceneFormatException : IOException
{
    public LuceneFormatException(string what) : base("lucene: " + what) { }
}

/// <summary>A cursor over bytes with Lucene's encodings (data little-endian since Lucene 9, codec headers and
/// footers big-endian). The memory behind <see cref="B"/> must stay pinned / mapped while it is used.</summary>
internal unsafe struct LuceneIn
{
    internal const uint CodecMagic = 0x3fd76c17;
    internal const uint FooterMagic = ~CodecMagic;
    internal const int FooterLen = 16;

    public readonly byte* B;
    public readonly long Len;
    public long P;

    public LuceneIn(byte* b, long len, long p = 0) { B = b; Len = len; P = p; }

    public byte* Take(long n)
    {
        if (n < 0 || P + n > Len || P + n < P) throw new LuceneFormatException("read past the end");
        byte* s = B + P;
        P += n;
        return s;
    }

    public byte U8() => *Take(1);
    public uint BeU32() { byte* s = Take(4); return (uint)s[0] << 24 | (uint)s[1] << 16 | (uint)s[2] << 8 | s[3]; }
    public long BeI64() { long hi = BeU32(); return hi << 32 | BeU32(); }
    public ushort LeU16() { byte* s = Take(2); return (ushort)(s[0] | s[1] << 8); }
    public int LeI32() { byte* s = Take(4); return s[0] | s[1] << 8 | s[2] << 16 | s[3] << 24; }
    public long LeI64() { long lo = (uint)LeI32(); return lo | (long)LeI32() << 32; }

    public ulong VLong()
    {
        ulong v = 0;
        for (int shift = 0; shift < 64; shift += 7)
        {
            byte b = U8();
            v |= (ulong)(b & 0x7f) << shift;
            if ((b & 0x80) == 0) return v;
        }
        throw new LuceneFormatException("bad vlong");
    }

    public uint VInt()
    {
        ulong v = VLong();
        if (v > uint.MaxValue) throw new LuceneFormatException("bad vint");
        return (uint)v;
    }

    public string String()
    {
        int n = checked((int)VInt());
        byte* s = Take(n);
        try { return new UTF8Encoding(false, true).GetString(s, n); }
        catch (DecoderFallbackException) { throw new LuceneFormatException("bad string"); }
    }

    public (string, string)[] MapOfStrings()
    {
        uint n = VInt();
        var list = new System.Collections.Generic.List<(string, string)>();
        for (uint i = 0; i < n; i++) { string k = String(); string v = String(); list.Add((k, v)); }
        return list.ToArray();
    }

    public void SkipSetOfStrings()
    {
        uint n = VInt();
        for (uint i = 0; i < n; i++) String();
    }

    public bool BytesEqual(byte* s, byte[] want)
    {
        for (int i = 0; i < want.Length; i++) if (s[i] != want[i]) return false;
        return true;
    }

    /// <summary><c>CodecUtil.checkHeader</c>: returns the version.</summary>
    public uint Header(string codec, uint min, uint max)
    {
        if (BeU32() != CodecMagic) throw new LuceneFormatException($"{codec}: not a Lucene file");
        string name = String();
        if (name != codec) throw new LuceneFormatException($"expected codec {codec}, found {name}");
        uint v = BeU32();
        if (v < min || v > max) throw new LuceneFormatException($"{codec}: version {v} outside {min}..={max}");
        return v;
    }

    /// <summary><c>CodecUtil.checkIndexHeader</c>: header + segment id + suffix.</summary>
    public uint IndexHeader(string codec, uint min, uint max, byte[]? id, string suffix)
    {
        uint v = Header(codec, min, max);
        byte* got = Take(16);
        if (id != null && !BytesEqual(got, id)) throw new LuceneFormatException($"{codec}: file belongs to another segment");
        int n = U8();
        byte* s = Take(n);
        byte[] want = Encoding.UTF8.GetBytes(suffix);
        if (n != want.Length || !BytesEqual(s, want)) throw new LuceneFormatException($"{codec}: wrong suffix");
        return v;
    }

    /// <summary><c>CodecUtil</c> footer check; <paramref name="crc"/> also verifies the checksum.</summary>
    public static void CheckFooter(byte* b, long len, bool crc)
    {
        if (len < FooterLen) throw new LuceneFormatException("file too short");
        var f = new LuceneIn(b, len, len - FooterLen);
        if (f.BeU32() != FooterMagic || f.BeU32() != 0) throw new LuceneFormatException("bad footer");
        ulong want = (ulong)f.BeI64();
        if (crc && Crc32.Hash(b, len - 8) != want) throw new LuceneFormatException("checksum mismatch");
    }
}

internal static unsafe class Crc32
{
    private static readonly uint[] Table = Make();

    private static uint[] Make()
    {
        var t = new uint[256];
        for (uint i = 0; i < 256; i++)
        {
            uint c = i;
            for (int k = 0; k < 8; k++) c = (c & 1) != 0 ? 0xEDB88320u ^ (c >> 1) : c >> 1;
            t[i] = c;
        }
        return t;
    }

    public static ulong Hash(byte* b, long len)
    {
        uint c = 0xFFFFFFFFu;
        for (long i = 0; i < len; i++) c = Table[(c ^ b[i]) & 0xff] ^ (c >> 8);
        return ~c;
    }
}

/// <summary>A read-only memory map of a whole file (only the pages a search touches are read).</summary>
internal sealed unsafe class MappedFile : IDisposable
{
    private readonly MemoryMappedFile? _map;
    private readonly MemoryMappedViewAccessor? _view;
    public readonly byte* Ptr;
    public readonly long Length;
    private bool _disposed;

    public MappedFile(string path)
    {
        var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
        try
        {
            Length = fs.Length;
            if (Length == 0) { fs.Dispose(); Ptr = null; return; }
            _map = MemoryMappedFile.CreateFromFile(fs, null, 0, MemoryMappedFileAccess.Read, HandleInheritability.None, false);
        }
        catch { fs.Dispose(); throw; }
        _view = _map.CreateViewAccessor(0, 0, MemoryMappedFileAccess.Read);
        byte* p = null;
        _view.SafeMemoryMappedViewHandle.AcquirePointer(ref p);
        Ptr = p + _view.PointerOffset;
    }

    /// <summary>Keeps the view alive across a search (a concurrent Dispose then waits for Release).</summary>
    public void AddRef() { if (_view != null) { bool ok = false; _view.SafeMemoryMappedViewHandle.DangerousAddRef(ref ok); } }
    public void Release() { _view?.SafeMemoryMappedViewHandle.DangerousRelease(); }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        if (_view != null)
        {
            _view.SafeMemoryMappedViewHandle.ReleasePointer();
            _view.Dispose();
        }
        _map?.Dispose();
    }
}
