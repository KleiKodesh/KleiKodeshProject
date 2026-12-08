namespace KitveiHakodesh.Core.PdfCompress;

/// <summary>CCITT Group 3 (1D/2D) and Group 4 decoder (ITU-T T.4 / T.6), as the PDF
/// /CCITTFaxDecode filter defines it. Output follows the filter: rows of ceil(W/8) bytes,
/// MSB first, black = 0 unless BlackIs1. Anything unexpected (uncompressed mode, bad code,
/// short data) throws: the caller then leaves that image as it is. Correctness is also
/// checked end to end by the pixel compare after compression.</summary>
public sealed class CcittFaxDecoder
{
    public sealed record Params(int K, int Columns, int Rows, bool EncodedByteAlign, bool BlackIs1);

    static readonly Dictionary<int, int> White = new(), Black = new();
    static readonly Dictionary<int, int> Mode = new();
    const int P = 100, H = 101, Ext = 102; // V modes stored as -3..3

    static void Add(Dictionary<int, int> t, string code, int v) => t[(code.Length << 16) | Convert.ToInt32(code, 2)] = v;

    static CcittFaxDecoder()
    {
        string[] wt = ["00110101","000111","0111","1000","1011","1100","1110","1111","10011","10100","00111","01000","001000","000011","110100","110101",
            "101010","101011","0100111","0001100","0001000","0010111","0000011","0000100","0101000","0101011","0010011","0100100","0011000","00000010","00000011","00011010",
            "00011011","00010010","00010011","00010100","00010101","00010110","00010111","00101000","00101001","00101010","00101011","00101100","00101101","00000100","00000101","00001010",
            "00001011","01010010","01010011","01010100","01010101","00100100","00100101","01011000","01011001","01011010","01011011","01001010","01001011","00110010","00110011","00110100"];
        string[] wm = ["11011","10010","010111","0110111","00110110","00110111","01100100","01100101","01101000","01100111","011001100","011001101","011010010","011010011",
            "011010100","011010101","011010110","011010111","011011000","011011001","011011010","011011011","010011000","010011001","010011010","011000","010011011"];
        string[] bt = ["0000110111","010","11","10","011","0011","0010","00011","000101","000100","0000100","0000101","0000111","00000100","00000111","000011000",
            "0000010111","0000011000","0000001000","00001100111","00001101000","00001101100","00000110111","00000101000","00000010111","00000011000","000011001010","000011001011","000011001100","000011001101","000001101000","000001101001",
            "000001101010","000001101011","000011010010","000011010011","000011010100","000011010101","000011010110","000011010111","000001101100","000001101101","000011011010","000011011011","000001010100","000001010101","000001010110","000001010111",
            "000001100100","000001100101","000001010010","000001010011","000000100100","000000110111","000000111000","000000100111","000000101000","000001011000","000001011001","000000101011","000000101100","000001011010","000001100110","000001100111"];
        string[] bm = ["0000001111","000011001000","000011001001","000001011011","000000110011","000000110100","000000110101","0000001101100","0000001101101","0000001001010",
            "0000001001011","0000001001100","0000001001101","0000001110010","0000001110011","0000001110100","0000001110101","0000001110110","0000001110111","0000001010010",
            "0000001010011","0000001010100","0000001010101","0000001011010","0000001011011","0000001100100","0000001100101"];
        string[] ext = ["00000001000","00000001100","00000001101","000000010010","000000010011","000000010100","000000010101","000000010110","000000010111",
            "000000011100","000000011101","000000011110","000000011111"];
        for (int i = 0; i < 64; i++) { Add(White, wt[i], i); Add(Black, bt[i], i); }
        for (int i = 0; i < 27; i++) { Add(White, wm[i], 64 * (i + 1)); Add(Black, bm[i], 64 * (i + 1)); }
        for (int i = 0; i < 13; i++) { Add(White, ext[i], 1792 + 64 * i); Add(Black, ext[i], 1792 + 64 * i); }
        Add(Mode, "1", 0); Add(Mode, "011", 1); Add(Mode, "000011", 2); Add(Mode, "0000011", 3);
        Add(Mode, "010", -1); Add(Mode, "000010", -2); Add(Mode, "0000010", -3);
        Add(Mode, "0001", P); Add(Mode, "001", H); Add(Mode, "0000001", Ext);
    }

    readonly byte[] _d; long _pos; readonly long _end;
    CcittFaxDecoder(byte[] d) { _d = d; _end = (long)d.Length * 8; }

    int Bit() => _pos < _end ? (_d[_pos >> 3] >> (7 - (int)(_pos++ & 7))) & 1 : throw new InvalidDataException("CCITT data ended early");
    int PeekBit(long at) => at < _end ? (_d[at >> 3] >> (7 - (int)(at & 7))) & 1 : -1;
    void Align() => _pos = (_pos + 7) & ~7L;

    int Code(Dictionary<int, int> t, int maxLen)
    {
        int code = 0;
        for (int len = 1; len <= maxLen; len++)
        {
            code = (code << 1) | Bit();
            if (t.TryGetValue((len << 16) | code, out int v)) return v;
        }
        throw new InvalidDataException($"bad CCITT code at bit {_pos}");
    }

    int Run(bool black)
    {
        int total = 0;
        while (true)
        {
            int v = Code(black ? Black : White, 13);
            total += v;
            if (v < 64) return total;
        }
    }

    /// <summary>Skips an EOL (11+ zero bits then 1) if one starts here. True if consumed.</summary>
    bool TryEol()
    {
        long p = _pos; int zeros = 0;
        while (PeekBit(p) == 0) { zeros++; p++; }
        if (zeros >= 11 && PeekBit(p) == 1) { _pos = p + 1; return true; }
        return false;
    }

    public static byte[] Decode(byte[] data, Params prm, int height)
    {
        int cols = prm.Columns, stride = (cols + 7) / 8;
        var outBuf = new byte[(long)stride * height];
        if (!prm.BlackIs1) Array.Fill(outBuf, (byte)0xFF);
        var dec = new CcittFaxDecoder(data);
        var refLine = new List<int> { cols, cols };
        var cur = new List<int>(64);
        for (int row = 0; row < height; row++)
        {
            bool twoD = prm.K < 0;
            if (prm.K >= 0)
            {
                if (prm.EncodedByteAlign && !dec.TryEol()) dec.Align();
                while (dec.TryEol()) { }
                if (prm.K > 0) twoD = dec.Bit() == 0;
            }
            else if (prm.EncodedByteAlign) dec.Align();

            cur.Clear();
            if (twoD) dec.Line2D(refLine, cur, cols); else dec.Line1D(cur, cols);

            // paint black runs: transitions alternate white->black (even idx) and black->white
            int rowOff = row * stride;
            for (int i = 0; i + 1 <= cur.Count; i += 2)
            {
                int a = cur[i], b = i + 1 < cur.Count ? cur[i + 1] : cols;
                if (b > cols) b = cols;
                for (int x = a; x < b; x++)
                {
                    if (prm.BlackIs1) outBuf[rowOff + (x >> 3)] |= (byte)(0x80 >> (x & 7));
                    else outBuf[rowOff + (x >> 3)] &= (byte)~(0x80 >> (x & 7));
                }
            }
            refLine.Clear(); refLine.AddRange(cur); refLine.Add(cols); refLine.Add(cols);
        }
        return outBuf;
    }

    void Line1D(List<int> cur, int cols)
    {
        int a = 0; bool black = false;
        while (a < cols)
        {
            a += Run(black);
            if (a > cols) throw new InvalidDataException("CCITT 1D run past line end");
            cur.Add(a); black = !black;
        }
        TrimTail(cur, cols);
    }

    void Line2D(List<int> refLine, List<int> cur, int cols)
    {
        int a0 = -1; bool black = false;
        while (a0 < cols)
        {
            int m = Code(Mode, 7);
            int i = 0;
            // b1: first changing element on ref line > a0 with the color opposite to a0's color
            while (i < refLine.Count && (refLine[i] <= a0 || ((i & 1) == 1) != black)) i++;
            int b1 = i < refLine.Count ? refLine[i] : cols;
            int b2 = i + 1 < refLine.Count ? refLine[i + 1] : cols;
            if (m == P) { a0 = b2; }
            else if (m == H)
            {
                int start = a0 < 0 ? 0 : a0;
                int a1 = start + Run(black), a2 = a1 + Run(!black);
                if (a2 > cols) throw new InvalidDataException("CCITT H run past line end");
                cur.Add(a1); cur.Add(a2); a0 = a2;
            }
            else if (m == Ext) throw new NotSupportedException("CCITT uncompressed mode");
            else
            {
                int a1 = b1 + m;
                if (a1 < 0 || a1 > cols || a1 < a0) throw new InvalidDataException("CCITT V mode out of range");
                cur.Add(a1); a0 = a1; black = !black;
            }
        }
        TrimTail(cur, cols);
    }

    static void TrimTail(List<int> cur, int cols)
    {
        while (cur.Count > 0 && cur[^1] >= cols) cur.RemoveAt(cur.Count - 1);
    }
}
