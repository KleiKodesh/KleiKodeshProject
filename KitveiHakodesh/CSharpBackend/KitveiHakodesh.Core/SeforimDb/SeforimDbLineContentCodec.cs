using System;
using System.Buffers;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Data.Common;
using System.Globalization;
using System.IO;
using System.Text;
using ZstdSharp;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// Turns a raw `content` value read from the seforim database into text.
    ///
    /// From SeforimLibrary schema 6 on, line content is zstd-compressed with a PREBUILT
    /// DICTIONARY that ships inside the database itself (table `zstd_dict`). Older Otzaria
    /// databases, and every Zayit database, store the same column as plain text. One codec
    /// covers all of them, because it dispatches on the RUNTIME TYPE of the value rather
    /// than on the declared column type:
    ///
    ///     NULL    -> null          (the caller decides what absence means; see the note
    ///                               on version lines in SeforimDbSqlStrings)
    ///     string  -> itself        (legacy database, or a schema-6 column that happens
    ///                               to hold text)
    ///     byte[]  -> decompressed  (a zstd frame built with one of the database's
    ///                               dictionaries)
    ///
    /// WHY NOT SNIFF THE COLUMN TYPE: schema 6 declares `line_content.content` as TEXT and
    /// stores BLOBs in it. SQLite allows that - affinity is a hint, not a constraint - so a
    /// `PRAGMA table_info` check would report TEXT and be wrong. The value's own type is the
    /// only honest signal, and it is the same signal Otzaria itself branches on.
    ///
    /// WHY NOT SNIFF THE ZSTD MAGIC: a plain-text line could in principle begin with those
    /// four bytes, and a truncated frame would not. Type dispatch has neither failure mode.
    ///
    /// NOT THREAD-SAFE. The decompressor holds a reusable buffer, so each connection gets
    /// its own codec (see <see cref="SeforimDbSchema"/>). Sharing one across threads
    /// corrupts output rather than throwing.
    /// </summary>
    public sealed class SeforimDbLineContentCodec : IDisposable
    {
        /// <summary>
        /// The codec for a database that stores content as plain text: every value passes
        /// through untouched. Shared and immutable - it holds no decompression state.
        /// </summary>
        public static readonly SeforimDbLineContentCodec Plain = new SeforimDbLineContentCodec();

        /// <summary>
        /// Upper bound on a decompressed line, as a guard against a corrupt frame header
        /// asking us to allocate an absurd buffer. The largest real line in the library is
        /// around 1.3 MB, so 16 MB is far above anything legitimate while still bounded.
        /// Matches the limit Otzaria applies.
        /// </summary>
        private const int MaximumLineBytes = 16 * 1024 * 1024;

        /// <summary>
        /// One decompressor per dictionary, keyed by the dictionary id that zstd embeds in
        /// both the dictionary and every frame built from it. The schema permits several
        /// dictionaries; today the library ships exactly one (id 32768). Null on the plain
        /// codec.
        /// </summary>
        private readonly Dictionary<uint, Decompressor>? _decompressorsByDictionaryId;

        /// <summary>
        /// Re-reads `zstd_dict` from the connection this codec belongs to (issue #8): a writer in
        /// WAL mode can append a dictionary without touching the main file, so a frame naming an
        /// id this codec lacks triggers ONE re-read and a retry, as Otzaria does. Null on the
        /// plain codec.
        /// </summary>
        private readonly Func<byte[][]>? _reloadDictionaries;

        private bool _isDisposed;

        private SeforimDbLineContentCodec()
        {
            _decompressorsByDictionaryId = null;
        }

        private SeforimDbLineContentCodec(
            Dictionary<uint, Decompressor> decompressorsByDictionaryId, Func<byte[][]>? reloadDictionaries,
            string? poolKey)
        {
            _decompressorsByDictionaryId = decompressorsByDictionaryId;
            _reloadDictionaries = reloadDictionaries;
            _poolKey = poolKey;
        }

        /// <summary>The <see cref="CacheKeyFor"/> key this codec's decompressors go back to on
        /// Dispose; null = not pooled (in-memory database).</summary>
        private readonly string? _poolKey;

        /// <summary>
        /// Built decompressor sets kept for reuse, per database file (same key as the bytes
        /// cache). Loading the 2 MB dictionary into a decompressor costs milliseconds and every
        /// book read / search builds a codec, so finished codecs park theirs here instead of
        /// throwing them away. A set is used by ONE codec at a time (decompressors are not
        /// thread-safe), and at most <see cref="MaxPooledDecompressorSets"/> are kept per file:
        /// each holds a dictionary copy plus its tables (~4-5 MB), so the cap is the RAM bound.
        /// Guarded by <see cref="DecompressorPoolLock"/>.
        /// </summary>
        private static readonly Dictionary<string, Stack<Dictionary<uint, Decompressor>>> PooledDecompressorSets =
            new Dictionary<string, Stack<Dictionary<uint, Decompressor>>>(StringComparer.OrdinalIgnoreCase);
        private static readonly object DecompressorPoolLock = new object();
        private const int MaxPooledDecompressorSets = 2;

        private static Dictionary<uint, Decompressor>? TakePooledSet(string cacheKey)
        {
            lock (DecompressorPoolLock)
            {
                if (!PooledDecompressorSets.TryGetValue(cacheKey, out var stack))
                {
                    // Created here so Dispose knows the key is current; a cleared or evicted
                    // key has no entry and its sets are simply disposed.
                    PooledDecompressorSets[cacheKey] = new Stack<Dictionary<uint, Decompressor>>();
                    return null;
                }
                return stack.Count > 0 ? stack.Pop() : null;
            }
        }

        /// <summary>Parks a set for reuse; false when the pool is full or the key is gone
        /// (the caller then disposes it).</summary>
        private static bool TryReturnPooledSet(string cacheKey, Dictionary<uint, Decompressor> set)
        {
            lock (DecompressorPoolLock)
            {
                if (!PooledDecompressorSets.TryGetValue(cacheKey, out var stack)
                    || stack.Count >= MaxPooledDecompressorSets) return false;
                stack.Push(set);
                return true;
            }
        }

        /// <summary>Drops (and disposes) the pooled sets of every key <paramref name="evict"/> matches.</summary>
        private static void EvictPooledSets(Func<string, bool> evict)
        {
            var dropped = new List<Dictionary<uint, Decompressor>>();
            lock (DecompressorPoolLock)
            {
                foreach (var key in new List<string>(PooledDecompressorSets.Keys))
                {
                    if (!evict(key)) continue;
                    dropped.AddRange(PooledDecompressorSets[key]);
                    PooledDecompressorSets.Remove(key);
                }
            }
            foreach (var set in dropped)
                foreach (var decompressor in set.Values) decompressor.Dispose();
        }

        /// <summary>True when this database compresses line content.</summary>
        public bool IsCompressed => _decompressorsByDictionaryId != null;

        /// <summary>
        /// The dictionary BYTES of each database that has them, so the `zstd_dict` read happens
        /// once per database file rather than once per connection.
        ///
        /// Bytes, not decompressors: a `Decompressor` holds a reusable working buffer and must
        /// stay with the one codec that owns it, but the dictionary it is loaded from is
        /// immutable and costs a table read and a multi-megabyte copy to fetch. Caching that
        /// half is safe to share. Building a decompressor from the bytes still costs ~3 ms (2 MB
        /// dictionary, measured), which is what PooledDecompressorSets saves. An empty array marks a database with no
        /// `zstd_dict` table, so repeat opens of a legacy file skip the probe too.
        ///
        /// The key carries the file's write time and length as well as its path, so a library
        /// update that replaces the database IN PLACE misses the cache instead of decoding new
        /// frames with the old dictionary. Nothing has to remember to invalidate.
        /// </summary>
        private static readonly ConcurrentDictionary<string, byte[][]> DictionaryBytesByDatabase =
            new ConcurrentDictionary<string, byte[][]>(StringComparer.OrdinalIgnoreCase);

        /// <summary>
        /// Builds the codec for an open connection: loads every dictionary from `zstd_dict`,
        /// or returns <see cref="Plain"/> when the table is absent (legacy Otzaria, Zayit).
        ///
        /// Call this once per connection, at creation, rather than lazily at the first
        /// compressed line: the dictionaries are what every later read depends on, and
        /// discovering a broken `zstd_dict` table mid-page would surface as a half-rendered
        /// book instead of a failed open.
        /// </summary>
        public static SeforimDbLineContentCodec Create(DbConnection connection)
        {
            if (connection == null) throw new ArgumentNullException(nameof(connection));

            string? cacheKey = CacheKeyFor(connection);
            var dictionaries = DictionariesFor(connection, cacheKey);
            if (dictionaries.Length == 0) return Plain;

            var pooled = cacheKey != null ? TakePooledSet(cacheKey) : null;
            if (pooled != null)
                return new SeforimDbLineContentCodec(pooled, () => RereadDictionaries(connection), cacheKey);

            var decompressorsByDictionaryId = new Dictionary<uint, Decompressor>();
            try
            {
                foreach (var dictionaryBytes in dictionaries)
                {
                    // The id the frames reference is the one zstd stamped into the
                    // dictionary, NOT the table's `id` column - which is just a
                    // primary key and is never mentioned by a frame.
                    uint dictionaryId = ReadDictionaryId(dictionaryBytes);

                    var decompressor = new Decompressor();
                    decompressor.LoadDictionary(dictionaryBytes);
                    decompressorsByDictionaryId[dictionaryId] = decompressor;
                }
            }
            catch
            {
                foreach (var decompressor in decompressorsByDictionaryId.Values) decompressor.Dispose();
                throw;
            }

            return new SeforimDbLineContentCodec(decompressorsByDictionaryId, () => RereadDictionaries(connection), cacheKey);
        }

        /// <summary>
        /// Reads `zstd_dict` again, bypassing the cache, and refreshes the cache entry of the
        /// file, so the next codec built for it starts with the new dictionaries too.
        /// </summary>
        private static byte[][] RereadDictionaries(DbConnection connection)
        {
            var dictionaries = ReadDictionaries(connection);
            string? cacheKey = CacheKeyFor(connection);
            if (cacheKey != null) DictionaryBytesByDatabase[cacheKey] = dictionaries;
            return dictionaries;
        }

        /// <summary>
        /// Loads the dictionaries `zstd_dict` holds now that this codec does not have yet. True
        /// when at least one was added (the caller retries its frame once).
        /// </summary>
        private bool TryLoadNewDictionaries()
        {
            var decompressorsByDictionaryId = _decompressorsByDictionaryId;
            if (_reloadDictionaries == null || decompressorsByDictionaryId == null || _isDisposed) return false;

            bool added = false;
            foreach (var dictionaryBytes in _reloadDictionaries())
            {
                uint dictionaryId = ReadDictionaryId(dictionaryBytes);
                if (decompressorsByDictionaryId.ContainsKey(dictionaryId)) continue;
                var decompressor = new Decompressor();
                try
                {
                    decompressor.LoadDictionary(dictionaryBytes);
                }
                catch
                {
                    decompressor.Dispose();
                    throw;
                }
                decompressorsByDictionaryId[dictionaryId] = decompressor;
                added = true;
            }
            return added;
        }

        /// <summary>
        /// Every dictionary in the database behind <paramref name="connection"/>, read once per
        /// file and cached. An empty array means the database stores plain text.
        /// </summary>
        private static byte[][] DictionariesFor(DbConnection connection, string? cacheKey)
        {
            // An in-memory database has no file to key on (null key), and two of them share a
            // connection string while holding different data - so never cache one.
            if (cacheKey != null && DictionaryBytesByDatabase.TryGetValue(cacheKey, out var cached))
                return cached;

            var dictionaries = ReadDictionaries(connection);
            if (cacheKey != null)
            {
                // Evict the entries of the SAME file under an older write time / length (a
                // library update replaced it in place): they can never be hit again, and each
                // holds megabytes of dictionary bytes.
                string filePrefix = cacheKey.Substring(0, cacheKey.IndexOf('|') + 1);
                foreach (var key in DictionaryBytesByDatabase.Keys)
                {
                    if (key.StartsWith(filePrefix, StringComparison.OrdinalIgnoreCase)
                        && !string.Equals(key, cacheKey, StringComparison.OrdinalIgnoreCase))
                        DictionaryBytesByDatabase.TryRemove(key, out _);
                }
                EvictPooledSets(key => key.StartsWith(filePrefix, StringComparison.OrdinalIgnoreCase)
                    && !string.Equals(key, cacheKey, StringComparison.OrdinalIgnoreCase));
                DictionaryBytesByDatabase[cacheKey] = dictionaries;
            }
            return dictionaries;
        }

        /// <summary>
        /// Idle memory release: forgets every cached dictionary (multi-megabyte arrays, often on
        /// the LOH). Thread-safe: codecs already built keep their own decompressors, and the next
        /// <see cref="Create"/> simply re-reads `zstd_dict` once and re-caches it.
        /// </summary>
        public static void ClearDictionaryCache()
        {
            DictionaryBytesByDatabase.Clear();
            EvictPooledSets(_ => true);
        }

        private static byte[][] ReadDictionaries(DbConnection connection)
        {
            if (!SeforimDbSchema.TableExists(connection, "zstd_dict")) return Array.Empty<byte[]>();

            var dictionaries = SeforimDbQueries.ReadZstdDictionaries(connection);

            // A `zstd_dict` table with no usable rows is a broken database, not a plain one:
            // the content column will still hold frames that nothing can decode.
            if (dictionaries.Count == 0)
                throw new SeforimDbContentCodecException(
                    "The database has a zstd_dict table but no dictionaries in it, so its " +
                    "compressed line content cannot be decoded.");

            return dictionaries.ToArray();
        }

        /// <summary>
        /// A cache key identifying both the database file and its current contents, or null
        /// when there is no file to key on (an in-memory database, or a provider that does not
        /// name its source).
        ///
        /// Write time and length are part of the key, not just the path: a library update
        /// replaces `seforim.db` in place, and new frames decoded with the previous file's
        /// dictionary would be garbage. Keying on what the file IS rather than where it sits
        /// means a replaced database simply misses the cache.
        /// </summary>
        private static string? CacheKeyFor(DbConnection connection)
        {
            string? dataSource = connection.DataSource;
            if (string.IsNullOrWhiteSpace(dataSource)) return null;
            if (string.Equals(dataSource, ":memory:", StringComparison.OrdinalIgnoreCase)) return null;

            try
            {
                var file = new FileInfo(dataSource!);
                if (!file.Exists) return null;

                return file.FullName
                     + "|" + file.LastWriteTimeUtc.Ticks.ToString(CultureInfo.InvariantCulture)
                     + "|" + file.Length.ToString(CultureInfo.InvariantCulture);
            }
            catch
            {
                // Not a usable path - a URI source, or characters the path API rejects. Skip
                // the cache rather than keying on something that could collide.
                return null;
            }
        }

        /// <summary>
        /// The text of a `content` value, or null when the value is NULL.
        ///
        /// Throws rather than guessing when a value cannot be decoded. A silent fallback here
        /// would surface as mojibake or as blank lines in the reader's text, which is far
        /// harder to trace back than an exception naming the database.
        /// </summary>
        public string? Decode(object? value) => Decode(value, -1);

        /// <summary>
        /// <see cref="Decode(object)"/> for the line <paramref name="lineId"/>: a value that
        /// cannot be decoded raises an error naming that line (issue #8). A negative id names
        /// no line.
        /// </summary>
        public string? Decode(object? value, long lineId)
        {
            try
            {
                return StripBom(DecodeValue(value));
            }
            catch (SeforimDbContentCodecException exception) when (lineId >= 0)
            {
                throw new SeforimDbContentCodecException("Line " + lineId + ": " + exception.Message);
            }
        }

        /// <summary>The content as stored, decoded but with a leading BOM KEPT (Otzaria's semantic
        /// chunker reads it so); null for NULL. Throws like <see cref="Decode(object?, long)"/>.</summary>
        public string? DecodeAsStored(object? value, long lineId)
        {
            try
            {
                return DecodeValue(value);
            }
            catch (SeforimDbContentCodecException exception) when (lineId >= 0)
            {
                throw new SeforimDbContentCodecException("Line " + lineId + ": " + exception.Message);
            }
        }

        /// <summary>Drops one leading U+FEFF (byte order mark) a row may carry (issue #13), so
        /// it neither reaches the index nor shifts the offsets the page reads.</summary>
        private static string? StripBom(string? text)
            => text != null && text.Length > 0 && text[0] == '\uFEFF' ? text.Substring(1) : text;

        private string? DecodeValue(object? value)
        {
            if (value == null || value == DBNull.Value) return null;

            if (value is string text)
            {
                // A compressed database legitimately holds plain text in this column too, so
                // a string is not wrong by itself - most of them ARE the line. But some rows
                // in the shipped library hold the frame as BASE64 TEXT rather than as a blob,
                // and returning one verbatim prints base64 in the middle of the page. Recover
                // those (valid base64 AND a valid zstd frame header); anything else is the text
                // it claims to be. A real frame that fails to decode throws (issue #8).
                if (_decompressorsByDictionaryId != null && TryDecodeBase64Frame(text, out var recovered))
                    return recovered;

                return text;
            }

            if (value is byte[] frame)
            {
                if (_decompressorsByDictionaryId == null)
                    throw new SeforimDbContentCodecException(
                        "A line holds compressed content but the database has no zstd_dict " +
                        "table, so no dictionary is available to decode it.");

                return DecodeFrame(frame);
            }

            throw new SeforimDbContentCodecException(
                "A line's content column holds " + value.GetType().Name +
                ", which is neither text nor a compressed frame.");
        }

        /// <summary>
        /// Reads column <paramref name="ordinal"/> as decoded text. The common path for query
        /// code, which would otherwise repeat the GetValue/Decode pair at every call site.
        /// </summary>
        public string? DecodeColumn(DbDataReader reader, int ordinal) => DecodeColumn(reader, ordinal, -1);

        /// <summary><see cref="DecodeColumn(DbDataReader, int)"/> for the line
        /// <paramref name="lineId"/>, named by the error a bad value raises.</summary>
        public string? DecodeColumn(DbDataReader reader, int ordinal, long lineId)
        {
            if (reader == null) throw new ArgumentNullException(nameof(reader));
            // GetValue is the cheapest read Microsoft.Data.Sqlite offers for a blob: one copy
            // out of SQLite's buffer. GetBytes/GetStream go through the same cached copy
            // (then copy again) unless the blob table's own rowid is in the SELECT, which the
            // sidecar join does not have. The decode below is what no longer copies: it
            // decompresses into a pooled buffer and builds the string straight from it.
            return reader.IsDBNull(ordinal) ? null : Decode(reader.GetValue(ordinal), lineId);
        }

        /// <summary>
        /// Reads column <paramref name="ordinal"/> as decoded text, mapping NULL to empty.
        /// For base line content, where a missing row and an empty line read the same way.
        /// Version lines must NOT use this - see SeforimDbSqlStrings for why NULL there is
        /// a meaningful value rather than an absence.
        /// </summary>
        public string DecodeColumnOrEmpty(DbDataReader reader, int ordinal)
            => DecodeColumn(reader, ordinal, -1) ?? string.Empty;

        /// <summary><see cref="DecodeColumnOrEmpty(DbDataReader, int)"/> for the line
        /// <paramref name="lineId"/>, named by the error a bad value raises.</summary>
        public string DecodeColumnOrEmpty(DbDataReader reader, int ordinal, long lineId)
            => DecodeColumn(reader, ordinal, lineId) ?? string.Empty;

        /// <summary>Decodes one frame. Only reachable on a compressed codec. The decompressed
        /// bytes live in a pooled buffer only as long as it takes to build the string.</summary>
        private string DecodeFrame(ReadOnlySpan<byte> frame)
        {
            var decompressorsByDictionaryId = _decompressorsByDictionaryId
                ?? throw new SeforimDbContentCodecException(
                    "A line holds compressed content but no dictionary is loaded.");
            // After Dispose the set may already belong to another codec (pooled): a late call
            // here would drive the same decompressor from two places.
            if (_isDisposed) throw new ObjectDisposedException(nameof(SeforimDbLineContentCodec));

            uint dictionaryId = ReadFrameDictionaryId(frame);

            // A dictionary appended since this codec was built (WAL writer): re-read once, retry.
            if (!decompressorsByDictionaryId.TryGetValue(dictionaryId, out var decompressor)
                && !(TryLoadNewDictionaries() && decompressorsByDictionaryId.TryGetValue(dictionaryId, out decompressor)))
                throw new SeforimDbContentCodecException(
                    "A line was compressed with dictionary " + dictionaryId +
                    ", which is not present in the database's zstd_dict table.");

            // The frame header's content size is a CAPACITY HINT, not a promise. For a frame
            // written in one shot - which is every frame the library ships - it is the exact
            // decompressed length. For a frame written as a stream it is an estimated window
            // size instead, which is LARGER than the real content. Treating it as exact would
            // reject such a frame as corrupt even though it decodes perfectly, so the number
            // of bytes actually written is what counts.
            ulong declaredSize;
            try
            {
                declaredSize = Decompressor.GetDecompressedSize(frame);
            }
            catch (Exception exception)
            {
                // A malformed frame throws out of the size read. Translate it, so a caller
                // only ever has to catch this file's own exception type.
                throw new SeforimDbContentCodecException(
                    "A line's compressed content could not be read as a zstd frame: " +
                    exception.Message);
            }

            if (declaredSize == 0) return string.Empty;
            if (declaredSize > MaximumLineBytes)
                throw new SeforimDbContentCodecException(
                    "A line declares a decompressed size of " + declaredSize +
                    " bytes, beyond the " + MaximumLineBytes + "-byte limit for a single line.");

            int capacity = (int)declaredSize;
            byte[] destination = ArrayPool<byte>.Shared.Rent(capacity);
            try
            {
                int written;
                try
                {
                    written = decompressor.Unwrap(frame, destination.AsSpan(0, capacity));
                }
                catch (Exception exception)
                {
                    throw new SeforimDbContentCodecException(
                        "A line's compressed content could not be decompressed: " + exception.Message);
                }

                if (written < 0 || written > capacity)
                    throw new SeforimDbContentCodecException(
                        "A line decompressed to " + written + " bytes, which does not fit the " +
                        capacity + " bytes its frame header allowed for.");

                return Encoding.UTF8.GetString(destination.AsSpan(0, written));
            }
            finally
            {
                ArrayPool<byte>.Shared.Return(destination);
            }
        }

        /// <summary>
        /// Recovers a frame stored as base64 TEXT instead of as a blob, which some rows of the
        /// shipped library do.
        ///
        /// WHY THIS IS SAFE RATHER THAN A GUESS: the test is not "does this look like base64"
        /// - plenty of short strings do. It is that the string decodes to bytes whose first
        /// four are the zstd frame magic AND that those bytes then decompress with one of this
        /// database's own dictionaries. Hebrew line text cannot satisfy that by accident, and
        /// a string that fails any step is returned untouched as the text it claims to be.
        ///
        /// The prefix check runs first and rejects every ordinary line on its first character,
        /// so the cost on the common path is one comparison.
        /// </summary>
        private bool TryDecodeBase64Frame(string text, out string? decoded)
        {
            decoded = null;

            // Base64 of the frame magic 28 B5 2F FD always begins "KLUv", whatever follows.
            if (text.Length < 8 || !text.StartsWith("KLUv", StringComparison.Ordinal)) return false;

            // Base64 decodes to at most 3 bytes per 4 characters; a pooled buffer of that
            // size holds the frame for exactly as long as the decode takes.
            byte[] frame = ArrayPool<byte>.Shared.Rent(text.Length / 4 * 3 + 3);
            try
            {
                if (!Convert.TryFromBase64String(text, frame, out int frameLength))
                {
                    // Begins with those four characters but is not base64 - genuinely just text.
                    return false;
                }

                // Valid base64 but no valid zstd frame header: genuinely text.
                if (!HasFrameHeader(frame.AsSpan(0, frameLength))) return false;

                // A real frame: decode it, and let a failure (missing dictionary, bad data)
                // raise instead of printing base64 as the line's text (issue #8).
                decoded = DecodeFrame(frame.AsSpan(0, frameLength));
                return true;
            }
            finally
            {
                ArrayPool<byte>.Shared.Return(frame);
            }
        }

        /// <summary>True when <paramref name="bytes"/> start with a valid zstd frame header
        /// carrying a dictionary id (the base64 test of issue #8).</summary>
        private static bool HasFrameHeader(ReadOnlySpan<byte> bytes)
        {
            try
            {
                ReadFrameDictionaryId(bytes);
                return true;
            }
            catch (SeforimDbContentCodecException)
            {
                return false;
            }
        }

        /// <summary>
        /// The dictionary id stamped in a dictionary's own header: magic 0xEC30A437 followed
        /// by the id, both little-endian.
        /// </summary>
        private static uint ReadDictionaryId(byte[] dictionaryBytes)
        {
            const uint DictionaryMagic = 0xEC30A437;

            if (dictionaryBytes == null || dictionaryBytes.Length < 8)
                throw new SeforimDbContentCodecException(
                    "A row in zstd_dict is too short to be a zstd dictionary.");

            uint magic = (uint)(dictionaryBytes[0]
                              | (dictionaryBytes[1] << 8)
                              | (dictionaryBytes[2] << 16)
                              | (dictionaryBytes[3] << 24));

            if (magic != DictionaryMagic)
                throw new SeforimDbContentCodecException(
                    "A row in zstd_dict does not start with the zstd dictionary magic.");

            return (uint)(dictionaryBytes[4]
                        | (dictionaryBytes[5] << 8)
                        | (dictionaryBytes[6] << 16)
                        | (dictionaryBytes[7] << 24));
        }

        /// <summary>
        /// The dictionary id a frame was built with, read from the frame header.
        ///
        /// Layout: 4-byte magic 0xFD2FB528, then the Frame Header Descriptor, whose low two
        /// bits say how wide the dictionary id field is (0 = absent, 1 = one byte, 2 = two
        /// bytes, 3 = four bytes). The library's frames use the two-byte form.
        /// </summary>
        private static uint ReadFrameDictionaryId(ReadOnlySpan<byte> frame)
        {
            const uint FrameMagic = 0xFD2FB528;

            if (frame.Length < 5)
                throw new SeforimDbContentCodecException(
                    "A line's compressed content is too short to be a zstd frame.");

            uint magic = (uint)(frame[0] | (frame[1] << 8) | (frame[2] << 16) | (frame[3] << 24));
            if (magic != FrameMagic)
                throw new SeforimDbContentCodecException(
                    "A line's content is a blob but does not start with the zstd frame magic.");

            int frameHeaderDescriptor = frame[4];

            int dictionaryIdFieldWidth = frameHeaderDescriptor & 0x03;
            if (dictionaryIdFieldWidth == 3) dictionaryIdFieldWidth = 4;

            if (dictionaryIdFieldWidth == 0)
                throw new SeforimDbContentCodecException(
                    "A line's frame carries no dictionary id, so the dictionary that built " +
                    "it cannot be identified.");

            // The dictionary id follows the descriptor, but a Window Descriptor byte sits
            // between them UNLESS the Single Segment flag (bit 5) is set. Every frame the
            // library ships today is single-segment, so this is always 5 in practice - but
            // reading the flag rather than assuming it costs nothing, and assuming it would
            // silently decode the wrong bytes as a dictionary id if that ever changed.
            bool isSingleSegment = (frameHeaderDescriptor & 0x20) != 0;
            int offset = isSingleSegment ? 5 : 6;
            if (frame.Length < offset + dictionaryIdFieldWidth)
                throw new SeforimDbContentCodecException(
                    "A line's frame header is truncated before its dictionary id.");

            uint dictionaryId = 0;
            for (int byteIndex = 0; byteIndex < dictionaryIdFieldWidth; byteIndex++)
                dictionaryId |= (uint)frame[offset + byteIndex] << (8 * byteIndex);

            return dictionaryId;
        }

        /// <summary>
        /// Releases this codec's dictionaries.
        ///
        /// Disposing the shared <see cref="Plain"/> codec does nothing, deliberately: callers
        /// wrap whatever <see cref="Create"/> hands them in a `using` without knowing which
        /// codec they got, and a legacy database gets the singleton. Marking the singleton
        /// disposed would let one `using` block on one connection poison every other legacy
        /// connection in the process.
        /// </summary>
        public void Dispose()
        {
            // The plain codec owns nothing and is shared process-wide - never mark it used up.
            if (_decompressorsByDictionaryId == null) return;
            if (_isDisposed) return;
            _isDisposed = true;
            // Reuse the loaded decompressors (see PooledDecompressorSets); the set is handed
            // over, never shared - this codec is done with it.
            if (_poolKey != null && TryReturnPooledSet(_poolKey, _decompressorsByDictionaryId)) return;
            foreach (var decompressor in _decompressorsByDictionaryId.Values) decompressor.Dispose();
            _decompressorsByDictionaryId.Clear();
        }
    }

    /// <summary>
    /// A line's stored content could not be turned into text. Always a problem with the
    /// database file or with which database was opened, never with the query.
    /// </summary>
    public sealed class SeforimDbContentCodecException : Exception
    {
        public SeforimDbContentCodecException(string message) : base(message) { }
    }
}
