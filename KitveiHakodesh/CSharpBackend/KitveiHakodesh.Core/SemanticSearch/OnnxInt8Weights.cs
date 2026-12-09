using System.Text;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// Makes a dynamically quantized ONNX model (onnxruntime's quantize_dynamic: DynamicQuantizeLinear gives uint8
/// activations, MatMulInteger multiplies them by int8 weights) compute the same on every x64 CPU.
/// ONNX Runtime's uint8 x int8 kernel on AVX2 CPUs without VNNI adds pairs of products in 16 bits and saturates
/// (its documented "U8S8 saturation"): query vectors drifted (min cosine 0.997, 3 of 64 Pardes result lists changed
/// on a Zen 3 runner). Its uint8 x uint8 kernel widens first and is exact everywhere, so each MatMulInteger weight
/// and weight zero point is moved from int8 to uint8 (+128 on both, the same product): re-encoded as uint8 raw_data.
/// </summary>
public static class OnnxInt8Weights
{
    private const int TensorInt8 = 3, TensorUint8 = 2;

    /// <summary>The model's bytes with its MatMulInteger int8 weights as uint8; how many tensors were moved.</summary>
    public static byte[] ToUint8(byte[] model, out int converted)
    {
        converted = 0;
        var modelFields = Fields(model, 0, model.Length);
        var graph = modelFields.FirstOrDefault(f => f.No == 7 && f.Wire == 2);
        if (graph.Len == 0) return model;
        var graphFields = Fields(model, graph.Start, graph.Len);

        // int8 initializers: raw_data, or int32_data (quantize_dynamic writes scalar zero points so)
        var int8 = new HashSet<string>(StringComparer.Ordinal);
        foreach (var init in graphFields.Where(f => f.No == 5 && f.Wire == 2))
            if (Int8Name(model, init) is { } n) int8.Add(n);

        // a MatMulInteger's weight (input 1) moves only with its zero point (input 3): both int8 initializers
        var nodes = graphFields.Where(f => f.No == 1 && f.Wire == 2).Select(n =>
        {
            var nf = Fields(model, n.Start, n.Len);
            var op = nf.FirstOrDefault(f => f.No == 4 && f.Wire == 2);
            return (Op: op.Len > 0 ? Str(model, op) : "", Inputs: nf.Where(f => f.No == 1 && f.Wire == 2).Select(f => Str(model, f)).ToList());
        }).ToList();
        var targets = new HashSet<string>(StringComparer.Ordinal);
        foreach (var (op, inputs) in nodes)
            if (op == "MatMulInteger" && inputs.Count > 3 && int8.Contains(inputs[1]) && int8.Contains(inputs[3]))
            {
                targets.Add(inputs[1]);
                targets.Add(inputs[3]);
            }
        // a tensor any other node reads (or a MatMulInteger in another slot, or without a movable pair) stays as it is
        bool changed = true;
        while (changed)
        {
            changed = false;
            foreach (var (op, inputs) in nodes)
            {
                bool pair = op == "MatMulInteger" && inputs.Count > 3 && targets.Contains(inputs[1]) && targets.Contains(inputs[3]);
                for (int i = 0; i < inputs.Count; i++)
                {
                    if (!targets.Contains(inputs[i]) || pair && (i == 1 || i == 3)) continue;
                    targets.Remove(inputs[i]);
                    changed = true;
                }
            }
        }
        if (targets.Count == 0) return model;

        // the graph again, each target initializer re-encoded as uint8 raw_data; every other field as it was
        var newGraph = new MemoryStream(graph.Len + 4096);
        int at = graph.Start;
        foreach (var f in graphFields)
        {
            int fieldStart = at;
            at = f.Start + f.Len; // the field ends where its value does
            if (f.No == 5 && f.Wire == 2 && Int8Name(model, f) is { } name && targets.Contains(name))
            {
                WriteLen(newGraph, 5, Uint8Tensor(model, f));
                converted++;
            }
            else newGraph.Write(model, fieldStart, at - fieldStart);
        }
        var output = new MemoryStream(model.Length + 4096);
        at = 0;
        foreach (var f in modelFields)
        {
            int fieldStart = at;
            at = f.Start + f.Len;
            if (f.No == 7 && f.Wire == 2) WriteLen(output, 7, newGraph.ToArray());
            else output.Write(model, fieldStart, at - fieldStart);
        }
        return output.ToArray();
    }

    /// <summary>The name of an int8 initializer (raw_data or int32_data), else null.</summary>
    private static string? Int8Name(byte[] b, Field init)
    {
        var tf = Fields(b, init.Start, init.Len);
        var name = tf.FirstOrDefault(f => f.No == 8 && f.Wire == 2);
        var type = tf.FirstOrDefault(f => f.No == 2 && f.Wire == 0);
        if (name.Len == 0 || type.Len != 1 || b[type.Start] != TensorInt8) return null;
        if (tf.Any(f => f.No is 4 or 6 or 7 or 10 or 11 or 13 or 14)) return null; // other storage (external data, ...)
        return Str(b, name);
    }

    /// <summary>An int8 tensor as uint8 raw_data (+128 each value); every other field kept.</summary>
    private static byte[] Uint8Tensor(byte[] b, Field init)
    {
        var tf = Fields(b, init.Start, init.Len);
        var values = new List<byte>();
        foreach (var f in tf)
        {
            if (f.No == 9 && f.Wire == 2)
                for (int i = f.Start; i < f.Start + f.Len; i++) values.Add((byte)(b[i] ^ 0x80)); // int8 v -> v + 128
            else if (f.No == 5 && f.Wire == 2) // packed int32_data
            {
                int p = f.Start;
                while (p < f.Start + f.Len) values.Add((byte)((sbyte)(int)Varint(b, ref p) + 128));
            }
            else if (f.No == 5 && f.Wire == 0)
            {
                int p = f.Start;
                values.Add((byte)((sbyte)(int)Varint(b, ref p) + 128));
            }
        }
        var output = new MemoryStream();
        int at = init.Start;
        foreach (var f in tf)
        {
            int fieldStart = at;
            at = f.Start + f.Len;
            if (f.No is 5 or 9) continue;
            if (f.No == 2 && f.Wire == 0) { WriteVarint(output, (2 << 3) | 0); WriteVarint(output, TensorUint8); continue; }
            output.Write(b, fieldStart, at - fieldStart);
        }
        WriteLen(output, 9, values.ToArray());
        return output.ToArray();
    }

    private static void WriteLen(Stream s, int no, byte[] value)
    {
        WriteVarint(s, (ulong)((no << 3) | 2));
        WriteVarint(s, (ulong)value.Length);
        s.Write(value, 0, value.Length);
    }

    private static void WriteVarint(Stream s, ulong v)
    {
        while (v >= 0x80) { s.WriteByte((byte)(v | 0x80)); v >>= 7; }
        s.WriteByte((byte)v);
    }

    /// <summary>Diagnostics: the graph's op types (count) and its initializers' data types (count).</summary>
    public static string Describe(byte[] model)
    {
        var graph = Fields(model, 0, model.Length).FirstOrDefault(f => f.No == 7 && f.Wire == 2);
        if (graph.Len == 0) return "no graph";
        var graphFields = Fields(model, graph.Start, graph.Len);
        var ops = new SortedDictionary<string, int>(StringComparer.Ordinal);
        foreach (var node in graphFields.Where(f => f.No == 1 && f.Wire == 2))
        {
            var op = Fields(model, node.Start, node.Len).FirstOrDefault(f => f.No == 4 && f.Wire == 2);
            string name = op.Len > 0 ? Str(model, op) : "?";
            ops[name] = ops.GetValueOrDefault(name) + 1;
        }
        var types = new SortedDictionary<string, int>(StringComparer.Ordinal);
        foreach (var init in graphFields.Where(f => f.No == 5 && f.Wire == 2))
        {
            var tf = Fields(model, init.Start, init.Len);
            var type = tf.FirstOrDefault(f => f.No == 2 && f.Wire == 0);
            bool raw = tf.Any(f => f.No == 9 && f.Wire == 2);
            int at = type.Start;
            string key = (type.Len > 0 ? Varint(model, ref at).ToString() : "?") + (raw ? "/raw" : "/typed");
            types[key] = types.GetValueOrDefault(key) + 1;
        }
        return "ops " + string.Join(", ", ops.Select(kv => $"{kv.Key} {kv.Value}"))
            + "; initializer types " + string.Join(", ", types.Select(kv => $"{kv.Key} {kv.Value}"));
    }

    private readonly record struct Field(int No, int Wire, int Start, int Len);

    /// <summary>A message's fields; a varint field's Start/Len is its encoded value.</summary>
    private static List<Field> Fields(byte[] b, int start, int len)
    {
        var fields = new List<Field>();
        int p = start, end = start + len;
        while (p < end)
        {
            ulong key = Varint(b, ref p);
            int no = (int)(key >> 3), wire = (int)(key & 7);
            switch (wire)
            {
                case 0: { int s = p; Varint(b, ref p); fields.Add(new Field(no, 0, s, p - s)); break; }
                case 1: fields.Add(new Field(no, 1, p, 8)); p += 8; break;
                case 2: { int n = checked((int)Varint(b, ref p)); fields.Add(new Field(no, 2, p, n)); p += n; break; }
                case 5: fields.Add(new Field(no, 5, p, 4)); p += 4; break;
                default: throw new InvalidDataException("ONNX model: unsupported protobuf wire type " + wire);
            }
        }
        if (p != end) throw new InvalidDataException("ONNX model: truncated message");
        return fields;
    }

    private static ulong Varint(byte[] b, ref int p)
    {
        ulong v = 0;
        for (int shift = 0; shift < 64; shift += 7)
        {
            byte x = b[p++];
            v |= (ulong)(x & 0x7F) << shift;
            if ((x & 0x80) == 0) return v;
        }
        throw new InvalidDataException("ONNX model: bad varint");
    }

    private static string Str(byte[] b, Field f) => Encoding.UTF8.GetString(b, f.Start, f.Len);
}
