using System.Globalization;
using System.Text;
using System.Text.Json;

namespace KitveiHakodesh.Semantic.Otzaria;

/// <summary>A JSON text serde_json (1.0, no preserve_order) would refuse to read.</summary>
internal sealed class SerdeJsonException(string message) : Exception(message);

/// <summary>
/// serde_json's <c>Value</c>, as the engine's install / compact read and write set.json, pointers, verdicts and
/// manifests: objects keep their keys sorted by UTF-8 bytes (serde_json's BTreeMap, last duplicate wins), an
/// integer is a u64 (non-negative) or i64 (negative), anything else a float; written exactly as serde_json writes
/// (compact or pretty, its escapes, ryu's float digits). A struct read through <see cref="JObj.Field"/> refuses a
/// duplicate field, as serde's derive does.
/// </summary>
internal abstract class JValue : IEquatable<JValue>
{
    public static readonly JValue Null = new JNull();

    public virtual string? AsStr => null;
    public virtual ulong? AsU64 => null;
    public bool IsNull => this is JNull;

    /// <summary>serde_json <c>Value::pointer</c>.</summary>
    public JValue? Pointer(string pointer)
    {
        if (pointer.Length == 0) return this;
        if (pointer[0] != '/') return null;
        JValue? at = this;
        foreach (var raw in pointer[1..].Split('/'))
        {
            string token = raw.Replace("~1", "/").Replace("~0", "~");
            at = at switch
            {
                JObj o => o.Get(token),
                JArr a => ParseIndex(token) is int i && i < a.Items.Count ? a.Items[i] : null,
                _ => null,
            };
            if (at == null) return null;
        }
        return at;
    }

    private static int? ParseIndex(string s)
    {
        if (s.Length == 0 || (s.Length > 1 && s[0] == '0') || s.Any(c => c is < '0' or > '9')) return null;
        return int.TryParse(s, NumberStyles.None, CultureInfo.InvariantCulture, out int i) ? i : null;
    }

    public JValue? Get(string key) => this is JObj o ? o.Get(key) : null;

    public abstract bool Equals(JValue? other);
    public override bool Equals(object? obj) => obj is JValue v && Equals(v);
    public override int GetHashCode() => 0;

    /// <summary>serde_json <c>to_string</c>.</summary>
    public override string ToString()
    {
        var sb = new StringBuilder();
        SerdeJson.Write(sb, this, pretty: false, 0);
        return sb.ToString();
    }
}

internal sealed class JNull : JValue
{
    public override bool Equals(JValue? other) => other is JNull;
}

internal sealed class JBool(bool value) : JValue
{
    public readonly bool Value = value;
    public override bool Equals(JValue? other) => other is JBool b && b.Value == Value;
}

/// <summary>serde_json's <c>Number</c>: PosInt, NegInt or Float (never equal across kinds).</summary>
internal sealed class JNum : JValue
{
    public enum K { Pos, Neg, Float }
    public readonly K Kind;
    public readonly ulong Pos;
    public readonly long Neg;
    public readonly double Float;
    public JNum(ulong v) { Kind = K.Pos; Pos = v; }
    public JNum(long v) { if (v >= 0) { Kind = K.Pos; Pos = (ulong)v; } else { Kind = K.Neg; Neg = v; } }
    public JNum(double v) { Kind = K.Float; Float = v; }
    public override ulong? AsU64 => Kind == K.Pos ? Pos : null;
    public override bool Equals(JValue? other) => other is JNum n && n.Kind == Kind && Kind switch
    {
        K.Pos => n.Pos == Pos,
        K.Neg => n.Neg == Neg,
        _ => n.Float == Float, // f64 PartialEq, as serde_json's
    };
}

internal sealed class JStr(string value) : JValue
{
    public readonly string Value = value;
    public override string? AsStr => Value;
    public override bool Equals(JValue? other) => other is JStr s && s.Value == Value;
}

internal sealed class JArr(List<JValue> items) : JValue
{
    public readonly List<JValue> Items = items;
    public override bool Equals(JValue? other) => other is JArr a && a.Items.Count == Items.Count && Items.SequenceEqual(a.Items);
}

/// <summary>An object as read (every member, in order, duplicates kept) and as a Value sees it (sorted, last wins).</summary>
internal class JObj : JValue
{
    public readonly List<KeyValuePair<string, JValue>> Members;
    private SortedDictionary<string, JValue>? _map;

    public JObj(List<KeyValuePair<string, JValue>> members) { Members = members; }
    public JObj() { Members = []; }

    public SortedDictionary<string, JValue> Map
    {
        get
        {
            if (_map == null)
            {
                _map = new SortedDictionary<string, JValue>(Utf8Order.Instance);
                foreach (var m in Members) _map[m.Key] = m.Value;
            }
            return _map;
        }
    }

    public new JValue? Get(string key) => Map.TryGetValue(key, out var v) ? v : null;

    public JObj Add(string key, JValue value) { Members.Add(new(key, value)); _map = null; return this; }

    public JObj Without(string key)
    {
        var copy = new JObj();
        foreach (var kv in Map) if (kv.Key != key) copy.Members.Add(kv);
        return copy;
    }

    public JObj With(string key, JValue value)
    {
        var copy = new JObj();
        foreach (var kv in Map) copy.Members.Add(kv.Key == key ? new(key, value) : kv);
        return copy;
    }

    /// <summary>serde derive's field read: a duplicate is an error, a missing one null.</summary>
    public JValue? Field(string name)
    {
        JValue? found = null;
        foreach (var m in Members)
            if (m.Key == name)
            {
                if (found != null) throw new SerdeJsonException($"duplicate field `{name}`");
                found = m.Value;
            }
        return found;
    }

    public override bool Equals(JValue? other)
    {
        if (other is not JObj o || o.Map.Count != Map.Count) return false;
        foreach (var kv in Map)
            if (!o.Map.TryGetValue(kv.Key, out var v) || !v.Equals(kv.Value)) return false;
        return true;
    }
}

/// <summary>Rust's <c>String</c> order: UTF-8 bytes.</summary>
internal sealed class Utf8Order : IComparer<string>
{
    public static readonly Utf8Order Instance = new();
    public int Compare(string? a, string? b) => Oxv.CompareOrdinalUtf8(a!, b!);
}

internal static class SerdeJson
{
    // ---- reading ----

    public static JValue Parse(ReadOnlySpan<byte> utf8)
    {
        if (utf8.Length >= 3 && utf8[0] == 0xEF && utf8[1] == 0xBB && utf8[2] == 0xBF)
            throw new SerdeJsonException("expected value at line 1 column 1");
        var reader = new Utf8JsonReader(utf8, new JsonReaderOptions { CommentHandling = JsonCommentHandling.Disallow, MaxDepth = 128 });
        try
        {
            if (!reader.Read()) throw new SerdeJsonException("EOF while parsing a value");
            var v = ReadValue(ref reader);
            if (reader.Read()) throw new SerdeJsonException("trailing characters");
            return v;
        }
        catch (JsonException e) { throw new SerdeJsonException(e.Message); }
        catch (InvalidOperationException e) { throw new SerdeJsonException(e.Message); }
    }

    public static JValue Parse(string text) => Parse(Encoding.UTF8.GetBytes(text));

    private static JValue ReadValue(ref Utf8JsonReader r)
    {
        switch (r.TokenType)
        {
            case JsonTokenType.Null: return JValue.Null;
            case JsonTokenType.True: return new JBool(true);
            case JsonTokenType.False: return new JBool(false);
            case JsonTokenType.String: return new JStr(r.GetString()!);
            case JsonTokenType.Number: return ReadNumber(r.HasValueSequence ? System.Buffers.BuffersExtensions.ToArray(r.ValueSequence) : r.ValueSpan);
            case JsonTokenType.StartArray:
                {
                    var items = new List<JValue>();
                    while (r.Read() && r.TokenType != JsonTokenType.EndArray) items.Add(ReadValue(ref r));
                    return new JArr(items);
                }
            case JsonTokenType.StartObject:
                {
                    var members = new List<KeyValuePair<string, JValue>>();
                    while (r.Read() && r.TokenType != JsonTokenType.EndObject)
                    {
                        string key = r.GetString()!;
                        r.Read();
                        members.Add(new(key, ReadValue(ref r)));
                    }
                    return new JObj(members);
                }
            default: throw new SerdeJsonException($"unexpected {r.TokenType}");
        }
    }

    /// <summary>serde_json's number classes: an integer that fits u64 / i64, else f64 (-0 is a float).</summary>
    private static JNum ReadNumber(ReadOnlySpan<byte> raw)
    {
        string s = Encoding.ASCII.GetString(raw);
        bool integer = s.IndexOfAny(['.', 'e', 'E']) < 0;
        if (integer)
        {
            if (s[0] != '-' && ulong.TryParse(s, NumberStyles.None, CultureInfo.InvariantCulture, out ulong u)) return new JNum(u);
            if (s[0] == '-' && long.TryParse(s, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out long l) && l != 0) return new JNum(l);
        }
        double d = double.Parse(s, NumberStyles.Float, CultureInfo.InvariantCulture);
        if (double.IsInfinity(d)) throw new SerdeJsonException("number out of range");
        return new JNum(d);
    }

    // ---- typed reads (serde derive's strictness) ----

    public static JObj Obj(JValue? v, string what) => v as JObj ?? throw new SerdeJsonException($"invalid type: expected struct {what}");

    public static string Str(JObj o, string name) =>
        (o.Field(name) ?? throw new SerdeJsonException($"missing field `{name}`")) is JStr s ? s.Value
        : throw new SerdeJsonException($"invalid type for `{name}`: expected a string");

    public static ulong U64(JObj o, string name) =>
        (o.Field(name) ?? throw new SerdeJsonException($"missing field `{name}`")).AsU64
        ?? throw new SerdeJsonException($"invalid type for `{name}`: expected u64");

    public static uint U32(JObj o, string name)
    {
        ulong v = U64(o, name);
        return v <= uint.MaxValue ? (uint)v : throw new SerdeJsonException($"invalid value for `{name}`: expected u32");
    }

    /// <summary>A u64 field with <c>#[serde(default)]</c>.</summary>
    public static ulong U64Or0(JObj o, string name) => o.Field(name) is { } v
        ? v.AsU64 ?? throw new SerdeJsonException($"invalid type for `{name}`: expected u64") : 0;

    public static uint U32Or0(JObj o, string name)
    {
        ulong v = U64Or0(o, name);
        return v <= uint.MaxValue ? (uint)v : throw new SerdeJsonException($"invalid value for `{name}`: expected u32");
    }

    /// <summary>An <c>Option&lt;String&gt;</c>: missing or null = none.</summary>
    public static string? OptStr(JObj o, string name) => o.Field(name) switch
    {
        null or JNull => null,
        JStr s => s.Value,
        _ => throw new SerdeJsonException($"invalid type for `{name}`: expected a string"),
    };

    /// <summary>A <c>Value</c> field with <c>#[serde(default)]</c>: missing = null.</summary>
    public static JValue Val(JObj o, string name) => o.Field(name) ?? JValue.Null;

    /// <summary>A <c>Value</c> field without a default: missing is an error (serde's <c>missing field</c>), an explicit null
    /// is null.</summary>
    public static JValue ReqVal(JObj o, string name) => o.Field(name) ?? throw new SerdeJsonException($"missing field `{name}`");

    // ---- writing ----

    public static byte[] ToVec(JValue v) => Encoding.UTF8.GetBytes(v.ToString());

    public static byte[] ToVecPretty(JValue v)
    {
        var sb = new StringBuilder();
        Write(sb, v, pretty: true, 0);
        return Encoding.UTF8.GetBytes(sb.ToString());
    }

    internal static void Write(StringBuilder sb, JValue v, bool pretty, int depth)
    {
        switch (v)
        {
            case JNull: sb.Append("null"); break;
            case JBool b: sb.Append(b.Value ? "true" : "false"); break;
            case JNum n:
                if (n.Kind == JNum.K.Pos) sb.Append(n.Pos.ToString(CultureInfo.InvariantCulture));
                else if (n.Kind == JNum.K.Neg) sb.Append(n.Neg.ToString(CultureInfo.InvariantCulture));
                else sb.Append(Ryu(n.Float));
                break;
            case JStr s: WriteString(sb, s.Value); break;
            case JArr a:
                if (a.Items.Count == 0) { sb.Append("[]"); break; }
                sb.Append('[');
                for (int i = 0; i < a.Items.Count; i++)
                {
                    if (i > 0) sb.Append(',');
                    if (pretty) { sb.Append('\n'); sb.Append(' ', 2 * (depth + 1)); }
                    Write(sb, a.Items[i], pretty, depth + 1);
                }
                if (pretty) { sb.Append('\n'); sb.Append(' ', 2 * depth); }
                sb.Append(']');
                break;
            case JObj o:
                // A struct (built by the writer, in field order) or a Value map (sorted): Members as they stand
                // when built by Struct(), Map (sorted, deduplicated) for anything read.
                IEnumerable<KeyValuePair<string, JValue>> members = o is JStruct ? o.Members : o.Map;
                bool first = true;
                foreach (var kv in members)
                {
                    sb.Append(first ? "{" : ",");
                    first = false;
                    if (pretty) { sb.Append('\n'); sb.Append(' ', 2 * (depth + 1)); }
                    WriteString(sb, kv.Key);
                    sb.Append(pretty ? ": " : ":");
                    Write(sb, kv.Value, pretty, depth + 1);
                }
                if (first) { sb.Append("{}"); break; }
                if (pretty) { sb.Append('\n'); sb.Append(' ', 2 * depth); }
                sb.Append('}');
                break;
        }
    }

    private static void WriteString(StringBuilder sb, string s)
    {
        sb.Append('"');
        foreach (char c in s)
        {
            switch (c)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\b': sb.Append("\\b"); break;
                case '\f': sb.Append("\\f"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < 0x20) sb.Append("\\u00").Append(((int)c).ToString("x2", CultureInfo.InvariantCulture));
                    else sb.Append(c);
                    break;
            }
        }
        sb.Append('"');
    }

    /// <summary>ryu's <c>format64</c> (serde_json's float text) from .NET's shortest round-trip digits.</summary>
    internal static string Ryu(double d)
    {
        if (!double.IsFinite(d)) return "null";
        if (d == 0) return double.IsNegative(d) ? "-0.0" : "0.0";
        string r = Math.Abs(d).ToString("R", CultureInfo.InvariantCulture);
        int exp = 0;
        int e = r.IndexOfAny(['E', 'e']);
        if (e >= 0) { exp = int.Parse(r[(e + 1)..], NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture); r = r[..e]; }
        int dot = r.IndexOf('.');
        string intPart = dot < 0 ? r : r[..dot], frac = dot < 0 ? "" : r[(dot + 1)..];
        string digits = (intPart + frac).TrimStart('0');
        int lead = (intPart + frac).Length - digits.Length;
        // value = 0.digits... : point after intPart.Length digits of (intPart+frac); shift by the zeros trimmed
        int kk = intPart.Length - lead + exp; // position of the decimal point relative to the first significant digit
        digits = digits.TrimEnd('0');
        if (digits.Length == 0) digits = "0";
        int length = digits.Length;
        int k = kk - length;
        var sb = new StringBuilder();
        if (d < 0) sb.Append('-');
        if (0 <= k && kk <= 16) { sb.Append(digits).Append('0', k).Append(".0"); }
        else if (0 < kk && kk <= 16) { sb.Append(digits, 0, kk).Append('.').Append(digits, kk, length - kk); }
        else if (-5 < kk && kk <= 0) { sb.Append("0.").Append('0', -kk).Append(digits); }
        else if (length == 1) { sb.Append(digits).Append('e').Append((kk - 1).ToString(CultureInfo.InvariantCulture)); }
        else { sb.Append(digits[0]).Append('.').Append(digits, 1, length - 1).Append('e').Append((kk - 1).ToString(CultureInfo.InvariantCulture)); }
        return sb.ToString();
    }

    public static JStruct Struct() => new();
}

/// <summary>A struct being written: members in field order, as serde's derive serializes them.</summary>
internal sealed class JStruct : JObj
{
    public JStruct F(string name, JValue value) { Add(name, value); return this; }
    public JStruct F(string name, string value) => F(name, new JStr(value));
    public JStruct F(string name, ulong value) => F(name, new JNum(value));
}
