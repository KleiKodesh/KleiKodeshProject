using System.Runtime.CompilerServices;
using System.Runtime.Intrinsics;
using System.Runtime.Intrinsics.X86;

namespace KitveiHakodesh.Semantic.Otzaria;

/// <summary>The query prepared for a codec (the engine's kernel.rs PreparedQuery): integer weights so a stored
/// vector scores in exact integer arithmetic, the same on every CPU and kernel.</summary>
internal sealed class PreparedQuery
{
    public enum Kind { Int8, Int8PerVector, Rotated, Float }
    public Kind Of;
    public short[] Q16 = [];
    public float InvScale;
    public short[] Head = [], TailLo = [], TailHi = [];
    public float InvHead, InvTail, Constant;
    public float[] Q = [];

    public static PreparedQuery Create(ReadOnlySpan<float> query, OxvCodec codec, int dim)
    {
        if (query.Length != dim) throw new ArgumentException($"query has {query.Length} dims, the vectors {dim}");
        switch (codec.Id)
        {
            case OxvCodec.RotI8I4:
            {
                int head = codec.Head, tail = codec.Tail;
                var r = new double[head + tail];
                for (int i = 0; i < r.Length; i++)
                {
                    double sum = 0;
                    for (int d = 0; d < dim; d++) sum += (double)codec.Rotation[i * dim + d] * query[d];
                    r[i] = sum;
                }
                var headW = new double[head];
                for (int i = 0; i < head; i++) headW[i] = r[i] * codec.Spread[i];
                var (headQ, invHead) = Quantize(headW, 127);
                var weights = new double[tail];
                double constant = 0;
                for (int d = 0; d < tail; d++)
                {
                    weights[d] = r[head + d] * (double)((codec.Hi[d] - codec.Lo[d]) / 15.0f);
                }
                for (int d = 0; d < tail; d++) constant += r[head + d] * codec.Lo[d];
                var (tailQ, invTail) = Quantize(weights, 15);
                var lo = new short[(tail + 1) / 2];
                var hi = new short[tail / 2];
                for (int i = 0; i < tail; i++) { if (i % 2 == 0) lo[i / 2] = tailQ[i]; else hi[i / 2] = tailQ[i]; }
                return new PreparedQuery { Of = Kind.Rotated, Head = headQ, InvHead = invHead, TailLo = lo, TailHi = hi, InvTail = invTail, Constant = (float)constant };
            }
            case OxvCodec.I8SymDim:
            {
                var w = new double[dim];
                for (int d = 0; d < dim; d++) w[d] = (double)query[d] * codec.Scales[d] / 127.0;
                var (q16, inv) = Quantize(w, 127);
                return new PreparedQuery { Of = Kind.Int8, Q16 = q16, InvScale = inv };
            }
            case OxvCodec.I8SymVec:
            {
                var w = new double[dim];
                for (int d = 0; d < dim; d++) w[d] = query[d];
                var (q16, inv) = Quantize(w, 127);
                return new PreparedQuery { Of = Kind.Int8PerVector, Q16 = q16, InvScale = inv };
            }
            default:
                return new PreparedQuery { Of = Kind.Float, Q = query.ToArray() };
        }
    }

    /// <summary>kernel.rs quantize_query: weights scaled so that no dot product can overflow an i32.</summary>
    private static (short[], float) Quantize(double[] w, uint codeMax)
    {
        double code = codeMax;
        double max = 0, sum = 0;
        foreach (double x in w) { max = Math.Max(max, Math.Abs(x)); }
        foreach (double x in w) sum += Math.Abs(x);
        if (!(max > 0.0 && double.IsFinite(max) && double.IsFinite(sum))) return (new short[w.Length], 0f);
        double headroom = int.MaxValue - code * w.Length / 2.0;
        double t = Math.Min(32767.0 / max, headroom / (code * sum));
        while (true)
        {
            var q = new short[w.Length];
            long bound = 0;
            for (int i = 0; i < w.Length; i++)
            {
                q[i] = (short)Math.Clamp(Math.Round(w[i] * t, MidpointRounding.AwayFromZero), -32767.0, 32767.0);
                bound += Math.Abs((int)q[i]) * (long)codeMax;
            }
            if (bound <= int.MaxValue) return (q, (float)(1.0 / t));
            t *= 0.999_999;
        }
    }
}

/// <summary>kernel.rs: the dot kernels (results identical to the scalar integer on every path), the float dot
/// and the total-order float encoding.</summary>
internal static unsafe class Kernel
{
    /// <summary>Sum of q[i] * (sbyte)v[i] in wrapping i32 arithmetic.</summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static int Dot(short* q, byte* v, int n)
    {
        int i = 0, total = 0;
        if (Avx2.IsSupported && n >= 16)
        {
            var acc = Vector256<int>.Zero;
            for (; i + 16 <= n; i += 16)
            {
                var bytes = Sse2.LoadVector128((sbyte*)(v + i));
                var wide = Avx2.ConvertToVector256Int16(bytes);
                acc = Avx2.Add(acc, Avx2.MultiplyAddAdjacent(Avx.LoadVector256(q + i), wide));
            }
            total = Vector256.Sum(acc);
        }
        else if (Vector128.IsHardwareAccelerated && n >= 16)
        {
            var acc = Vector128<int>.Zero;
            for (; i + 8 <= n; i += 8)
            {
                var b = Vector128.WidenLower(Vector128.CreateScalarUnsafe(*(long*)(v + i)).AsSByte());
                var qv = Vector128.Load(q + i);
                var (pl, ph) = Vector128.Widen(qv);
                var (bl, bh) = Vector128.Widen(b);
                acc += pl * bl + ph * bh;
            }
            total = Vector128.Sum(acc);
        }
        for (; i < n; i++) total += q[i] * (sbyte)v[i];
        return total;
    }

    /// <summary>Sum of lo[i] * (p[i] &amp; 15) + hi[i] * (p[i] &gt;&gt; 4), wrapping i32.</summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static int Nibbles(short* lo, short* hi, byte* packed, int n)
    {
        int i = 0, total = 0;
        if (Avx2.IsSupported && n >= 16)
        {
            var mask = Vector256.Create((short)0x0F);
            var acc = Vector256<int>.Zero;
            for (; i + 16 <= n; i += 16)
            {
                var wide = Avx2.ConvertToVector256Int16(Sse2.LoadVector128(packed + i));
                var low = Avx2.And(wide, mask);
                var high = Avx2.ShiftRightLogical(wide, 4);
                acc = Avx2.Add(acc, Avx2.MultiplyAddAdjacent(Avx.LoadVector256(lo + i), low));
                acc = Avx2.Add(acc, Avx2.MultiplyAddAdjacent(Avx.LoadVector256(hi + i), high));
            }
            total = Vector256.Sum(acc);
        }
        for (; i < n; i++) total += lo[i] * (packed[i] & 0x0F) + hi[i] * (packed[i] >> 4);
        return total;
    }

    /// <summary>kernel.rs dot_f32: eight lanes, then the same pairwise sum and tail as the engine.</summary>
    public static float DotF32(float* q, byte* v, int n)
    {
        Span<float> lanes = stackalloc float[8];
        lanes.Clear();
        int chunks = n / 8;
        float* vf = (float*)v; // little-endian hosts only (x64 / arm64)
        for (int c = 0; c < chunks; c++)
            for (int l = 0; l < 8; l++) lanes[l] += q[c * 8 + l] * vf[c * 8 + l];
        float total = ((lanes[0] + lanes[1]) + (lanes[2] + lanes[3])) + ((lanes[4] + lanes[5]) + (lanes[6] + lanes[7]));
        for (int i = chunks * 8; i < n; i++) total += q[i] * vf[i];
        return total;
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static int Ordered(float score)
    {
        int bits = BitConverter.SingleToInt32Bits(score);
        return bits ^ (int)((uint)(bits >> 31) >> 1);
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static float Unordered(int rank) => BitConverter.Int32BitsToSingle(rank ^ (int)((uint)(rank >> 31) >> 1));
}
