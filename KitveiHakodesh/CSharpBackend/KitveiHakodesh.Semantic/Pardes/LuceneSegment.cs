using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;

namespace KitveiHakodesh.Semantic.Pardes;

/// <summary>Lucene similarity of a vector field.</summary>
internal enum LuceneSimilarity { Euclidean, DotProduct, Cosine, MaxInnerProduct }

/// <summary>One segment's commit facts.</summary>
internal sealed class LuceneCommit
{
    public string Segment = "";
    public byte[] Id = new byte[16];
    public (string Key, string Value)[] UserData = Array.Empty<(string, string)>();
}

/// <summary>A flat byte-vector field entry of a <c>.vemf</c> file.</summary>
internal sealed class FlatFieldEntry
{
    public uint Number;
    public LuceneSimilarity Similarity;
    public long DataOffset;
    public int Dims;
    public int Size;
    public long DisiOffset;
    public long DisiLength;
    public sbyte RankPower;
}

/// <summary>Port of the segment readers of the engine's <c>seforim-vectors/src/lucene.rs</c> (one commit, one
/// segment, not compound, no deletions; Lucene 9.9+ / 10.x, default LZ4 stored fields).</summary>
internal static unsafe class LuceneSegment
{
    /// <summary>Reads a small file whole and verifies its footer and CRC32.</summary>
    public static byte[] ReadSmall(string path)
    {
        byte[] b = File.ReadAllBytes(path);
        fixed (byte* p = b) LuceneIn.CheckFooter(p, b.Length, true);
        return b;
    }

    private static string LatestCommit(string dir)
    {
        ulong bestGen = 0; string? best = null;
        foreach (string path in Directory.EnumerateFileSystemEntries(dir))
        {
            string name = Path.GetFileName(path);
            if (!name.StartsWith("segments_", StringComparison.Ordinal)) continue;
            if (!TryParseBase36(name.Substring("segments_".Length), out ulong gen)) continue;
            if (best == null || gen > bestGen) { best = path; bestGen = gen; }
        }
        return best ?? throw new LuceneFormatException("no segments_N file (not a Lucene index)");
    }

    /// <summary>Rust's <c>u64::from_str_radix(s, 36)</c> (an optional leading '+', digits 0-9 a-z A-Z).</summary>
    internal static bool TryParseBase36(string s, out ulong v)
    {
        v = 0;
        int i = 0;
        if (s.Length > 0 && s[0] == '+') i = 1;
        if (i >= s.Length) return false;
        for (; i < s.Length; i++)
        {
            char c = s[i];
            int d = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'z' ? c - 'a' + 10 : c >= 'A' && c <= 'Z' ? c - 'A' + 10 : -1;
            if (d < 0) return false;
            ulong next = v * 36 + (ulong)d;
            if (v > (ulong.MaxValue - (ulong)d) / 36) return false;
            v = next;
        }
        return true;
    }

    public static LuceneCommit ReadCommit(string dir)
    {
        byte[] b = ReadSmall(LatestCommit(dir));
        fixed (byte* p = b)
        {
            var r = new LuceneIn(p, b.Length);
            uint format = r.Header("segments", 9, 10);
            r.Take(16);
            r.Take(r.U8());
            uint major = r.VInt();
            r.VInt(); r.VInt(); r.VInt(); // minor, bugfix, created major
            if (major < 9 || major > 10) throw new LuceneFormatException($"written by Lucene {major}, supported 9 and 10");
            r.BeI64(); // version
            r.VLong(); // counter
            uint segments = r.BeU32();
            if (segments != 1) throw new LuceneFormatException($"{segments} segments, expected one (force-merged)");
            r.VInt(); r.VInt(); r.VInt(); // min segment version
            var c = new LuceneCommit { Segment = r.String() };
            byte* id = r.Take(16);
            for (int i = 0; i < 16; i++) c.Id[i] = id[i];
            r.String(); // codec
            r.BeI64(); // delGen
            uint del = r.BeU32();
            long fiGen = r.BeI64();
            long dvGen = r.BeI64();
            uint soft = r.BeU32();
            if (del != 0 || soft != 0) throw new LuceneFormatException("the segment has deleted documents");
            if (fiGen != -1 || dvGen != -1) throw new LuceneFormatException("the segment has field or doc-value updates");
            if (format > 9 && r.U8() == 1) r.Take(16);
            r.SkipSetOfStrings();
            if (r.BeU32() != 0) throw new LuceneFormatException("the segment has doc-value updates");
            c.UserData = r.MapOfStrings();
            return c;
        }
    }

    public static uint ReadMaxDoc(string dir, LuceneCommit c)
    {
        byte[] b = ReadSmall(Path.Combine(dir, c.Segment + ".si"));
        fixed (byte* p = b)
        {
            var r = new LuceneIn(p, b.Length);
            r.IndexHeader("Lucene90SegmentInfo", 0, 0, c.Id, "");
            r.Take(12);
            if (r.U8() == 1) r.Take(12);
            int n = r.LeI32();
            if (n < 0) throw new LuceneFormatException("negative doc count");
            if (r.U8() == 1) throw new LuceneFormatException("compound segments are not supported");
            return (uint)n;
        }
    }

    /// <summary>Field number -> name.</summary>
    public static Dictionary<uint, string> ReadFieldNames(string dir, LuceneCommit c)
    {
        byte[] b = ReadSmall(Path.Combine(dir, c.Segment + ".fnm"));
        var output = new Dictionary<uint, string>();
        fixed (byte* p = b)
        {
            var r = new LuceneIn(p, b.Length);
            uint format = r.IndexHeader("Lucene94FieldInfos", 0, 2, c.Id, "");
            uint n = r.VInt();
            for (uint i = 0; i < n; i++)
            {
                string name = r.String();
                uint number = r.VInt();
                r.U8(); r.U8(); r.U8(); // bits, index options, doc values type
                if (format >= 2) r.U8(); // skip index type
                r.LeI64(); // dv gen
                r.MapOfStrings();
                uint dims = r.VInt();
                if (dims != 0) { r.VInt(); r.VInt(); }
                r.VInt(); // vector dims
                r.U8(); // encoding
                r.U8(); // similarity
                output[number] = name;
            }
        }
        return output;
    }

    // ---------------------------------------------------------------- stored fields

    /// <summary>A growable byte buffer.</summary>
    private sealed class Buf
    {
        public byte[] A = new byte[1 << 16];
        public int N;
        public void Ensure(int extra)
        {
            if (N + extra <= A.Length) return;
            int cap = A.Length;
            while (cap < N + extra) cap *= 2;
            Array.Resize(ref A, cap);
        }
        public void Append(byte* s, int n) { Ensure(n); for (int i = 0; i < n; i++) A[N + i] = s[i]; N += n; }
        public void Append(byte[] s, int from, int n) { Ensure(n); Buffer.BlockCopy(s, from, A, N, n); N += n; }
    }

    /// <summary><c>LZ4.decompress</c>: appends <paramref name="len"/> bytes to <paramref name="dest"/> (which may hold a dictionary).</summary>
    private static void Lz4(ref LuceneIn r, int len, Buf dest)
    {
        int end = dest.N + len;
        dest.Ensure(len);
        while (dest.N < end)
        {
            int token = r.U8();
            int lit = token >> 4;
            if (lit == 0x0f)
                while (true) { byte b = r.U8(); lit += b; if (b != 0xff) break; }
            dest.Append(r.Take(lit), lit);
            if (dest.N >= end) break;
            int dec = r.LeU16();
            int m = token & 0x0f;
            if (m == 0x0f)
                while (true) { byte b = r.U8(); m += b; if (b != 0xff) break; }
            m += 4;
            if (dec == 0 || dec > dest.N) throw new LuceneFormatException("bad LZ4 match");
            dest.Ensure(m);
            byte[] a = dest.A;
            int from = dest.N - dec;
            for (int i = 0; i < m; i++) a[dest.N + i] = a[from + i];
            dest.N += m;
        }
        if (dest.N != end) throw new LuceneFormatException("LZ4 length mismatch");
    }

    /// <summary><c>LZ4WithPresetDictDecompressor.decompress</c> of a whole block of <paramref name="len"/> bytes.</summary>
    private static void Lz4DictBlock(ref LuceneIn r, int len, Buf output, Buf buf)
    {
        if (len == 0) return;
        int dictLen = checked((int)r.VInt());
        int blockLen = checked((int)r.VInt());
        if (blockLen == 0) throw new LuceneFormatException("bad LZ4 block length");
        r.VInt(); // compressed dictionary length
        long total = dictLen;
        while (total < len) { r.VInt(); total += blockLen; }
        buf.N = 0;
        if (dictLen == 0) r.U8(); // an empty LZ4 stream still holds one token
        Lz4(ref r, dictLen, buf);
        output.Append(buf.A, 0, Math.Min(dictLen, len));
        long done = dictLen;
        while (done < len)
        {
            int n = (int)Math.Min(blockLen, len - done);
            buf.N = dictLen;
            Lz4(ref r, n, buf);
            output.Append(buf.A, dictLen, buf.N - dictLen);
            done += blockLen;
        }
    }

    /// <summary><c>StoredFieldsInts.readInts</c>.</summary>
    private static void ReadInts(ref LuceneIn r, int count, List<ulong> output)
    {
        output.Clear();
        int bpv = r.U8();
        if (bpv == 0)
        {
            ulong v = r.VInt();
            for (int i = 0; i < count; i++) output.Add(v);
            return;
        }
        if (bpv != 8 && bpv != 16 && bpv != 32) throw new LuceneFormatException($"{bpv} bits per value");
        int longs = 128 * bpv / 64;
        int per = 64 / bpv;
        ulong mask = (1UL << bpv) - 1;
        int k = 0;
        var block = new ulong[128];
        while (k + 128 <= count)
        {
            for (int i = 0; i < longs; i++)
            {
                ulong l = (ulong)r.LeI64();
                for (int j = 0; j < per; j++) block[j * longs + i] = (l >> (64 - bpv * (j + 1))) & mask;
            }
            output.AddRange(block);
            k += 128;
        }
        for (; k < count; k++)
            output.Add(bpv switch { 8 => r.U8(), 16 => r.LeU16(), _ => (uint)r.LeI32() });
    }

    internal static long ZigZag(ulong v) => (long)(v >> 1) ^ -(long)(v & 1);

    private static long ReadTLong(ref LuceneIn r)
    {
        ulong h = r.U8();
        ulong bits = h & 0x1f;
        if ((h & 0x20) != 0) bits |= r.VLong() << 5;
        long l = ZigZag(bits);
        return (h & 0xc0) switch { 0x40 => l * 1000, 0x80 => l * 3_600_000, 0xc0 => l * 86_400_000, _ => l };
    }

    /// <summary>Reads every document's long-valued stored fields named in <paramref name="want"/> (by field number):
    /// <c>out[slot][doc]</c>; a document without the field keeps <see cref="long.MinValue"/>.</summary>
    public static long[][] ReadStoredLongs(string dir, LuceneCommit c, uint maxDoc, uint[] want)
    {
        byte[] meta = ReadSmall(Path.Combine(dir, c.Segment + ".fdm"));
        int chunkSize;
        fixed (byte* p = meta)
        {
            var m = new LuceneIn(p, meta.Length);
            m.IndexHeader("Lucene90FieldsIndexMeta", 0, 1, c.Id, "");
            chunkSize = checked((int)m.VInt());
        }
        var output = new long[want.Length][];
        for (int s = 0; s < want.Length; s++) { output[s] = new long[maxDoc]; Array.Fill(output[s], long.MinValue); }
        using var data = new MappedFile(Path.Combine(dir, c.Segment + ".fdt"));
        LuceneIn.CheckFooter(data.Ptr, data.Length, false);
        var r = new LuceneIn(data.Ptr, data.Length);
        r.IndexHeader("Lucene90StoredFieldsFastData", 1, 1, c.Id, "");
        var fields = new List<ulong>(); var lens = new List<ulong>();
        var bytes = new Buf(); var dict = new Buf();
        uint next = 0;
        while (next < maxDoc)
        {
            uint baseDoc = r.VInt();
            uint token = r.VInt();
            int docs = (int)(token >> 2);
            bool sliced = (token & 1) != 0;
            if (baseDoc != next || docs == 0 || (long)baseDoc + docs > maxDoc) throw new LuceneFormatException("stored fields chunk out of order");
            if (docs == 1)
            {
                fields.Clear(); fields.Add(r.VInt());
                lens.Clear(); lens.Add(r.VInt());
            }
            else
            {
                ReadInts(ref r, docs, fields);
                ReadInts(ref r, docs, lens);
            }
            long totalL = 0;
            foreach (ulong l in lens) totalL += (long)l;
            int total = checked((int)totalL);
            bytes.N = 0;
            if (sliced)
            {
                int done = 0;
                while (done < total)
                {
                    int n = Math.Min(chunkSize, total - done);
                    Lz4DictBlock(ref r, n, bytes, dict);
                    done += n;
                }
            }
            else Lz4DictBlock(ref r, total, bytes, dict);
            if (bytes.N != total) throw new LuceneFormatException("stored fields chunk length");
            fixed (byte* bp = bytes.A)
            {
                var d = new LuceneIn(bp, bytes.N);
                for (int i = 0; i < docs; i++)
                {
                    long doc = baseDoc + i;
                    long end = d.P + (long)lens[i];
                    for (ulong f = 0; f < fields[i]; f++)
                    {
                        ulong info = d.VLong();
                        uint number = (uint)(info >> 3);
                        ulong kind = info & 7;
                        int slot = Array.IndexOf(want, number);
                        switch (kind)
                        {
                            case 0:
                            case 1:
                                d.Take(d.VInt());
                                break;
                            case 2:
                                {
                                    long v = ZigZag(d.VInt());
                                    if (slot >= 0) output[slot][doc] = v;
                                    break;
                                }
                            case 3:
                                {
                                    byte b = d.U8();
                                    if (b == 0xff) d.Take(4);
                                    else if ((b & 0x80) == 0) d.Take(3);
                                    break;
                                }
                            case 4:
                                {
                                    long v = ReadTLong(ref d);
                                    if (slot >= 0) output[slot][doc] = v;
                                    break;
                                }
                            case 5:
                                {
                                    byte b = d.U8();
                                    if (b == 0xff) d.Take(8);
                                    else if (b == 0xfe) d.Take(4);
                                    else if ((b & 0x80) == 0) d.Take(7);
                                    break;
                                }
                            default: throw new LuceneFormatException("unknown stored field type");
                        }
                    }
                    if (d.P != end) throw new LuceneFormatException("stored document length");
                }
            }
            next = baseDoc + (uint)docs;
        }
        return output;
    }

    // ---------------------------------------------------------------- flat vectors

    public static List<FlatFieldEntry> ReadVectorMeta(byte[] b, string suffix, LuceneCommit c)
    {
        var output = new List<FlatFieldEntry>();
        fixed (byte* p = b)
        {
            var r = new LuceneIn(p, b.Length);
            r.IndexHeader("Lucene99FlatVectorsFormatMeta", 0, 0, c.Id, suffix);
            while (true)
            {
                int number = r.LeI32();
                if (number == -1) break;
                int encoding = r.LeI32();
                int simRaw = r.LeI32();
                LuceneSimilarity similarity = simRaw switch
                {
                    0 => LuceneSimilarity.Euclidean,
                    1 => LuceneSimilarity.DotProduct,
                    2 => LuceneSimilarity.Cosine,
                    3 => LuceneSimilarity.MaxInnerProduct,
                    _ => throw new LuceneFormatException($"similarity {simRaw}"),
                };
                ulong dataOffset = r.VLong();
                ulong dataLength = r.VLong();
                uint dims = r.VInt();
                int size = r.LeI32();
                if (size < 0) throw new LuceneFormatException("negative vector count");
                long disiOffset = r.LeI64();
                long disiLength = r.LeI64();
                r.LeU16(); // jump table entries
                sbyte rankPower = (sbyte)r.U8();
                if (disiOffset > -1)
                {
                    r.LeI64(); // addresses offset
                    uint shift = r.VInt();
                    if (shift > 62) throw new LuceneFormatException("bad block shift");
                    ulong blocks = ((ulong)size + (1UL << (int)shift) - 1) >> (int)shift;
                    for (ulong i = 0; i < blocks; i++) r.Take(8 + 4 + 8 + 1);
                    r.LeI64(); // addresses length
                }
                int width = encoding switch { 0 => 1, 1 => 4, _ => throw new LuceneFormatException($"vector encoding {encoding}") };
                if (dataLength != (ulong)size * dims * (ulong)width) throw new LuceneFormatException("vector data length");
                if (encoding == 0)
                    output.Add(new FlatFieldEntry
                    {
                        Number = (uint)number,
                        Similarity = similarity,
                        DataOffset = checked((long)dataOffset),
                        Dims = checked((int)dims),
                        Size = size,
                        DisiOffset = disiOffset,
                        DisiLength = disiLength,
                        RankPower = rankPower,
                    });
            }
        }
        return output;
    }

    /// <summary><c>IndexedDISI</c> read in order: the doc of every ord.</summary>
    public static uint[] OrdToDoc(MappedFile data, FlatFieldEntry f, uint maxDoc)
    {
        switch (f.DisiOffset)
        {
            case -1 when f.Size == maxDoc:
                {
                    var all = new uint[f.Size];
                    for (int i = 0; i < all.Length; i++) all[i] = (uint)i;
                    return all;
                }
            case -1: throw new LuceneFormatException("dense vector field does not cover every document");
            case -2: return Array.Empty<uint>();
        }
        long start = f.DisiOffset;
        long end = start + f.DisiLength;
        if (f.DisiLength < 0 || start < 0 || end > data.Length || end < start) throw new LuceneFormatException("doc set out of range");
        var r = new LuceneIn(data.Ptr, end, start);
        if (f.RankPower != -1 && (f.RankPower < 7 || f.RankPower > 15)) throw new LuceneFormatException("bad dense rank power");
        int rankLen = f.RankPower == -1 ? 0 : 1024 >> (f.RankPower - 7);
        var output = new uint[f.Size];
        int count = 0;
        void Push(uint v)
        {
            if (count >= output.Length) Array.Resize(ref output, Math.Max(16, output.Length * 2));
            output[count++] = v;
        }
        while (count < f.Size)
        {
            uint block = (uint)r.LeU16() << 16;
            int n = 1 + r.LeU16();
            if (n <= 4095)
            {
                for (int i = 0; i < n; i++) Push(block | r.LeU16());
            }
            else if (n == 65536)
            {
                for (uint i = 0; i < 65536; i++) Push(block + i);
            }
            else
            {
                r.Take(rankLen);
                byte* bits = r.Take(8192);
                int before = count;
                for (int w = 0; w < 1024; w++)
                {
                    ulong word = *(ulong*)(bits + w * 8);
                    if (!BitConverter.IsLittleEndian) word = System.Buffers.Binary.BinaryPrimitives.ReverseEndianness(word);
                    while (word != 0)
                    {
                        Push(block | (uint)(w * 64 + System.Numerics.BitOperations.TrailingZeroCount(word)));
                        word &= word - 1;
                    }
                }
                if (count - before != n) throw new LuceneFormatException("dense block count");
            }
        }
        bool bad = count != f.Size;
        for (int i = 1; !bad && i < count; i++) if (output[i - 1] >= output[i]) bad = true;
        if (!bad && count > 0 && output[count - 1] >= maxDoc) bad = true;
        if (bad) throw new LuceneFormatException("doc set does not match the vector count");
        return output;
    }

    internal static string Inv(long v) => v.ToString(CultureInfo.InvariantCulture);
}
