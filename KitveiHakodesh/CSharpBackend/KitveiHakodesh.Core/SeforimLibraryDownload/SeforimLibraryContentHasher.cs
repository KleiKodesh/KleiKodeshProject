using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodesh.Core.SeforimLibraryDownload
{
    /// <summary>
    /// The logical content hash a patch manifest is verified against: a SHA-256 over every
    /// table's rows, byte-for-byte the stream SeforimLibrary's LogicalContentHasher.kt writes.
    /// Port of otzaria_library_updater services/logical_content_hasher.dart.
    ///
    /// THE STREAM — a fixed contract, change nothing:
    ///   per table, in hash order:  " table:&lt;name&gt; "                (even when the table is missing)
    ///   if the table exists:        "cols:&lt;sorted,names&gt;" 0x00
    ///   per row (before schema 7: ORDER BY id, else every sorted column;
    ///            schema 7 on: ORDER BY the table's primary key):
    ///     per cell: tag + payload + 0x1F
    ///       NULL 0x00 | BLOB 0x01 + bytes | number 0x02 + decimal text | TEXT 0x03 + raw UTF-8
    ///     then 0xFF
    /// A table's own hash is the SHA-256 of exactly its segment of that stream.
    /// </summary>
    public static class SeforimLibraryContentHasher
    {
        private const byte NullTag = 0x00, BlobTag = 0x01, NumberTag = 0x02, TextTag = 0x03;
        private const byte UnitSeparator = 0x1F, RowSeparator = 0xFF;
        private const int ColumnsPerMask = 20;

        /// <summary>The SHA-256 of each table in <paramref name="tables"/>, lower-case hex.</summary>
        /// <param name="rowOrder">Each table's row order (schema 7 on: its primary key), or null
        /// for the older order — by id, or by every column. <see cref="SeforimLibraryPatchTables.RowOrder"/>.</param>
        public static Dictionary<string, string> HashTables(
            string databasePath, IEnumerable<string> tables, IReadOnlyDictionary<string, string[]>? rowOrder)
        {
            using var db = SeforimDbQueries.OpenLibraryForReading(databasePath);
            return HashTables(db, tables, rowOrder);
        }

        /// <summary><see cref="HashTables(string, IEnumerable{string}, IReadOnlyDictionary{string, string[]}?)"/>
        /// on an open library (the patch applier's, inside its transaction).</summary>
        internal static Dictionary<string, string> HashTables(
            SeforimDbQueries.LibraryFileSession connection, IEnumerable<string> tables, IReadOnlyDictionary<string, string[]>? rowOrder)
        {
            var hashes = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (string table in tables)
            {
                using var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
                var sink = new HashSink(sha);
                HashTable(connection, table, rowOrder, sink);
                sink.Flush();
                hashes[table] = Convert.ToHexString(sha.GetHashAndReset()).ToLowerInvariant();
            }
            return hashes;
        }

        /// <summary>The whole-database hash (a manifest's toContentHash): every table of
        /// <paramref name="tableOrder"/>, one stream.</summary>
        public static string HashWhole(
            string databasePath, IReadOnlyList<string> tableOrder, IReadOnlyDictionary<string, string[]>? rowOrder)
        {
            using var db = SeforimDbQueries.OpenLibraryForReading(databasePath);
            return HashWhole(db, tableOrder, rowOrder);
        }

        internal static string HashWhole(
            SeforimDbQueries.LibraryFileSession connection, IReadOnlyList<string> tableOrder, IReadOnlyDictionary<string, string[]>? rowOrder)
        {
            using var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            var sink = new HashSink(sha);
            foreach (string table in tableOrder) HashTable(connection, table, rowOrder, sink);
            sink.Flush();
            return Convert.ToHexString(sha.GetHashAndReset()).ToLowerInvariant();
        }

        private static void HashTable(SeforimDbQueries.LibraryFileSession connection, string table, IReadOnlyDictionary<string, string[]>? rowOrder, HashSink sink)
        {
            sink.Add(Encoding.UTF8.GetBytes(" table:" + table + " "));
            List<string> columns = connection.ReadTableColumns(table);
            if (columns.Count == 0) return;
            columns.Sort(StringComparer.Ordinal);

            sink.Add(Encoding.UTF8.GetBytes("cols:" + string.Join(",", columns)));
            sink.Add(NullTag);

            int maskCount = (columns.Count + ColumnsPerMask - 1) / ColumnsPerMask;
            connection.ReadContentHashRows(table, columns, OrderBy(table, columns, rowOrder), ColumnsPerMask, row =>
            {
                for (int i = 0; i < columns.Count; i++)
                {
                    object? value = row[maskCount + i];
                    if (value is null)
                    {
                        sink.Add(NullTag);
                    }
                    else if (value is byte[] bytes)
                    {
                        long mask = Convert.ToInt64(row[i / ColumnsPerMask], CultureInfo.InvariantCulture);
                        sink.Add(((mask >> (i % ColumnsPerMask)) & 1) == 1 ? BlobTag : TextTag);
                        sink.Add(bytes);
                    }
                    else
                    {
                        sink.Add(NumberTag);
                        sink.Add(Encoding.ASCII.GetBytes(NumberText(value)));
                    }
                    sink.Add(UnitSeparator);
                }
                sink.Add(RowSeparator);
            });
        }

        /// <summary>hashOrderByClause: the table's primary key from schema 7 on; before it, id
        /// when the table has one, else every column.</summary>
        private static IReadOnlyList<string> OrderBy(string table, List<string> columns, IReadOnlyDictionary<string, string[]>? rowOrder)
        {
            if (rowOrder == null)
                return columns.Contains("id") ? new[] { "id" } : columns;
            if (!rowOrder.TryGetValue(table, out var key) || !key.All(columns.Contains))
                throw new InvalidOperationException($"no row order for table {table}");
            return key;
        }

        private static string NumberText(object value) => value switch
        {
            long l => l.ToString(CultureInfo.InvariantCulture),
            double d => JavaDoubleToString(d),
            _ => Convert.ToString(value, CultureInfo.InvariantCulture) ?? "",
        };

        /// <summary>Java's Double.toString — what the producer writes for a REAL:
        /// "1.0E-4" and "1.0E7" where .NET writes "0.0001" and "10000000".</summary>
        internal static string JavaDoubleToString(double value)
        {
            if (double.IsNaN(value)) return "NaN";
            if (double.IsPositiveInfinity(value)) return "Infinity";
            if (double.IsNegativeInfinity(value)) return "-Infinity";
            if (value == 0) return "0.0";

            // Shortest round-trip digits and the exponent of the first one.
            string shortest = Math.Abs(value).ToString("R", CultureInfo.InvariantCulture);
            (string digits, int exp) = DigitsAndExponent(shortest);

            string body;
            if (exp >= 0 && exp < 7)
            {
                int intLen = exp + 1;
                body = digits.Length > intLen
                    ? digits.Substring(0, intLen) + "." + digits.Substring(intLen)
                    : digits.PadRight(intLen, '0') + ".0";
            }
            else if (exp < 0 && exp >= -3)
            {
                body = "0." + new string('0', -exp - 1) + digits;
            }
            else
            {
                string frac = digits.Length > 1 ? digits.Substring(1) : "0";
                body = digits[0] + "." + frac + "E" + exp.ToString(CultureInfo.InvariantCulture);
            }
            return value < 0 ? "-" + body : body;
        }

        /// <summary>"123.45" -> ("12345", 2); "1E-05" -> ("1", -5). Trailing zeros dropped.</summary>
        private static (string Digits, int Exponent) DigitsAndExponent(string text)
        {
            int e = text.IndexOfAny(new[] { 'E', 'e' });
            int exp10 = e >= 0 ? int.Parse(text.Substring(e + 1), CultureInfo.InvariantCulture) : 0;
            string mantissa = e >= 0 ? text.Substring(0, e) : text;
            int dot = mantissa.IndexOf('.');
            int intDigits = dot >= 0 ? dot : mantissa.Length;
            string all = mantissa.Replace(".", "");
            int lead = 0;
            while (lead < all.Length - 1 && all[lead] == '0') lead++;
            string digits = all.Substring(lead).TrimEnd('0');
            if (digits.Length == 0) digits = "0";
            return (digits, intDigits - 1 - lead + exp10);
        }


        /// <summary>Batches the many tiny writes into ~1 MB hash updates. SHA-256 does not
        /// depend on chunk boundaries, so batching does not change the result.</summary>
        private sealed class HashSink
        {
            private readonly IncrementalHash _sha;
            private readonly byte[] _buffer = new byte[1 << 20];
            private int _length;

            public HashSink(IncrementalHash sha) { _sha = sha; }

            public void Add(byte value)
            {
                if (_length == _buffer.Length) Flush();
                _buffer[_length++] = value;
            }

            public void Add(byte[] bytes)
            {
                if (bytes.Length >= _buffer.Length)
                {
                    Flush();
                    _sha.AppendData(bytes);
                    return;
                }
                if (_length + bytes.Length > _buffer.Length) Flush();
                Buffer.BlockCopy(bytes, 0, _buffer, _length, bytes.Length);
                _length += bytes.Length;
            }

            public void Flush()
            {
                if (_length == 0) return;
                _sha.AppendData(_buffer, 0, _length);
                _length = 0;
            }
        }
    }
}
