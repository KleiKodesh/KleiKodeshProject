// Throwaway (branch wip/journal-probe): what one lookup in an NTFS drive's file table costs, and whether the change journal is
// readable as soon as a change is visible. Run as administrator: dotnet run -- <drive letter> <drive letter> ...
// The first drive ("V") is a test drive of its own: 55,000 files are made on it and 50,000 deleted again.
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

foreach (string arg in args) new Probe(char.ToUpperInvariant(arg[0]), own: arg == args[0]).Run();
return Probe.Wrong == 0 ? 0 : 1;

sealed class Probe(char drive, bool own)
{
    public static int Wrong;

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool DeviceIoControl(IntPtr device, uint code, byte[]? input, int inputSize, byte[] output, int outputSize, out int returned, IntPtr overlapped);
    [StructLayout(LayoutKind.Sequential)] struct FileId { public uint Size, Type; public ulong Id; public ulong Padding; }
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenFileById(IntPtr hint, ref FileId id, uint access, uint share, IntPtr security, uint flags);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern uint GetFinalPathNameByHandleW(IntPtr handle, [Out] char[] path, uint size, uint flags);

    const uint EnumUsnData = 0x000900B3, ReadUsnJournal = 0x000900BB, QueryUsnJournal = 0x000900F4, VolumeData = 0x00090064, GetFileRecord = 0x00090068;
    const uint Created = 0x100, Deleted = 0x200, RenamedOld = 0x1000, RenamedNew = 0x2000;
    const ulong Ordinal = 0x0000FFFFFFFFFFFF;
    static readonly IntPtr Invalid = new(-1);

    readonly record struct Entry(ulong Frn, ulong Parent, string Name, uint Reason, long Usn);

    IntPtr _volume, _hint;
    string _base = "";
    readonly Random _random = new(461);
    readonly byte[] _enumInput = new byte[24];

    void Say(string line) => Console.WriteLine($"[{drive}:] {line}");
    void Check(bool ok, string line) { if (!ok) Wrong++; Say((ok ? "ok    " : "WRONG ") + line); }

    static string Times(List<double> microseconds)
    {
        if (microseconds.Count == 0) return "none";
        microseconds.Sort();
        double At(double share) => microseconds[Math.Min(microseconds.Count - 1, (int)(microseconds.Count * share))];
        return $"median {At(0.5):0.0} us, 99% {At(0.99):0.0} us, longest {microseconds[^1]:0.0} us, mean {microseconds.Average():0.0} us ({microseconds.Count})";
    }

    static List<Entry> Parse(byte[] output, int returned)
    {
        var entries = new List<Entry>();
        for (int at = 8; at + 60 <= returned;)
        {
            int length = BitConverter.ToInt32(output, at);
            if (length < 60) break;
            int nameLength = BitConverter.ToUInt16(output, at + 56), nameAt = BitConverter.ToUInt16(output, at + 58);
            entries.Add(new Entry(BitConverter.ToUInt64(output, at + 8), BitConverter.ToUInt64(output, at + 16),
                Encoding.Unicode.GetString(output, at + nameAt, nameLength), BitConverter.ToUInt32(output, at + 40), BitConverter.ToInt64(output, at + 24)));
            at += length;
        }
        return entries;
    }

    /// <summary>One FSCTL_ENUM_USN_DATA from this number on; null = the call failed (error holds why).</summary>
    List<Entry>? From(ulong frn, byte[] buffer, out int error, byte[]? input = null)
    {
        input ??= _enumInput;
        BitConverter.TryWriteBytes(input.AsSpan(0), frn);
        BitConverter.TryWriteBytes(input.AsSpan(8), 0L);
        BitConverter.TryWriteBytes(input.AsSpan(16), long.MaxValue);
        bool ok = DeviceIoControl(_volume, EnumUsnData, input, 24, buffer, buffer.Length, out int returned, IntPtr.Zero);
        error = ok ? 0 : Marshal.GetLastWin32Error();
        return ok ? Parse(buffer, returned) : null;
    }

    Entry? Lookup(ulong frn, byte[] buffer, byte[]? input = null)
        => From(frn, buffer, out _, input) is { Count: > 0 } found && found[0].Frn == frn ? found[0] : null;

    ulong FrnOf(string path)
    {
        IntPtr handle = CreateFileW(path, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
        if (handle == Invalid) throw new IOException(path + ": " + Marshal.GetLastWin32Error());
        // FSCTL_READ_FILE_USN_DATA: the file's own record
        var output = new byte[1024];
        bool ok = DeviceIoControl(handle, 0x000900EB, null, 0, output, output.Length, out _, IntPtr.Zero);
        int error = Marshal.GetLastWin32Error();
        CloseHandle(handle);
        if (!ok) throw new IOException($"FSCTL_READ_FILE_USN_DATA {path}: {error}");
        return BitConverter.ToUInt64(output, 8);
    }

    double Timed(Action action)
    {
        long start = Stopwatch.GetTimestamp();
        action();
        return Stopwatch.GetElapsedTime(start).TotalMicroseconds;
    }

    public void Run()
    {
        _volume = CreateFileW($@"\\.\{drive}:", 0x80000000, 3, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
        _hint = CreateFileW($@"{drive}:\", 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
        if (_volume == Invalid || _hint == Invalid) throw new IOException($"{drive}: cannot be opened: {Marshal.GetLastWin32Error()}");
        var watch = Stopwatch.StartNew();
        _base = $@"{drive}:\kkprobe-{Guid.NewGuid():N}";
        var volume = new byte[128];
        if (!DeviceIoControl(_volume, VolumeData, null, 0, volume, volume.Length, out _, IntPtr.Zero)) throw new IOException("FSCTL_GET_NTFS_VOLUME_DATA");
        int recordBytes = BitConverter.ToInt32(volume, 48);
        ulong records = (ulong)(BitConverter.ToInt64(volume, 56) / recordBytes);
        Say($"{records:N0} file records of {recordBytes} bytes in the table");

        // before anything else reads the table: a number anywhere in it (cold on a fresh runner), as a lookup reads it
        var present = new List<Entry>();
        if (!own)
        {
            var small = new byte[1024];
            var cold = new List<double>();
            for (int i = 0; i < 1000; i++)
            {
                ulong at = (ulong)_random.NextInt64((long)records);
                List<Entry>? found = null;
                cold.Add(Timed(() => found = From(at, small, out _)));
                if (found is { Count: > 0 }) present.Add(found[0]);
            }
            Say("first reads at numbers anywhere, 1 KB buffer: " + Times(cold));
        }

        Directory.CreateDirectory(_base);
        try
        {
            string longName = new string('n', 251) + ".txt";
            File.WriteAllText($@"\\?\{_base}\{longName}", "");
            ulong longFrn = FrnOf($@"\\?\{_base}\{longName}");
            if (own) present = Fill();
            Lookups(present, longFrn);
            if (own) Gone(recordBytes);
            Journal();
        }
        finally
        {
            try { Directory.Delete($@"\\?\{_base}", true); } catch (Exception exception) { Say("not cleaned up: " + exception.Message); }
            CloseHandle(_volume);
            CloseHandle(_hint);
        }
        Say($"done in {watch.Elapsed.TotalSeconds:0.0} s");
    }

    // ── the test drive's files: 5,000 that stay, 50,000 in a row that go, 100 after them ──

    readonly List<string> _going = new();
    readonly List<Entry> _goingEntries = new();

    List<Entry> Fill()
    {
        var watch = Stopwatch.StartNew();
        for (int i = 0; i < 55_100; i++)
        {
            string folder = $@"{_base}\one\two\three\{(i < 5000 ? "stay" : i < 55_000 ? "go" : "after")}\{i / 1000}";
            if (i % 1000 == 0) Directory.CreateDirectory(folder);
            string path = $@"{folder}\file {i}.txt";
            using (File.Create(path, 1)) { }
            if (i is >= 5000 and < 55_000) _going.Add(path);
        }
        Say($"55,100 files made in {watch.Elapsed.TotalSeconds:0.0} s");
        // the whole table: what every lookup must agree with
        watch.Restart();
        var all = new List<Entry>();
        var buffer = new byte[512 * 1024];
        for (ulong next = 0; ;)
        {
            BitConverter.TryWriteBytes(_enumInput.AsSpan(0), next);
            BitConverter.TryWriteBytes(_enumInput.AsSpan(8), 0L);
            BitConverter.TryWriteBytes(_enumInput.AsSpan(16), long.MaxValue);
            if (!DeviceIoControl(_volume, EnumUsnData, _enumInput, 24, buffer, buffer.Length, out int returned, IntPtr.Zero))
            {
                int error = Marshal.GetLastWin32Error();
                if (error == 38) break;
                throw new IOException("FSCTL_ENUM_USN_DATA " + error);
            }
            if (returned <= 8) break;
            next = BitConverter.ToUInt64(buffer, 0);
            all.AddRange(Parse(buffer, returned));
        }
        Say($"the whole table read in {watch.Elapsed.TotalMilliseconds:0} ms: {all.Count:N0} entries");
        var going = _going.Select(Path.GetFileName).ToHashSet();
        _goingEntries.AddRange(all.Where(e => going.Contains(e.Name)).OrderBy(e => e.Frn & Ordinal));
        return all;
    }

    // ── a file or folder that is there ──

    void Lookups(List<Entry> present, ulong longFrn)
    {
        var sample = Enumerable.Range(0, 2000).Select(_ => present[_random.Next(present.Count)]).ToList();
        foreach (int size in new[] { 64 * 1024, 16 * 1024, 4096, 2048, 1024, 600, 584, 578, 256, 128, 80 })
        {
            var buffer = new byte[size];
            var times = new List<double>();
            var errors = new Dictionary<int, int>();
            int right = 0, other = 0, returnedRecords = 0;
            foreach (Entry expected in sample)
            {
                List<Entry>? found = null;
                int error = 0;
                times.Add(Timed(() => found = From(expected.Frn, buffer, out error)));
                if (found is null) errors[error] = errors.GetValueOrDefault(error) + 1;
                else if (found.Count > 0 && found[0].Frn == expected.Frn && found[0].Name == expected.Name && found[0].Parent == expected.Parent) { right++; returnedRecords += found.Count; }
                else other++;
            }
            var longEntry = From(longFrn, buffer, out int longError);
            string longSaid = longEntry is null ? "error " + longError : longEntry.Count == 0 ? "nothing" : longEntry[0].Frn == longFrn && longEntry[0].Name.Length == 255 ? "right" : "another entry";
            string line = $"lookup, buffer {size}: {right} right, {other} not, errors {string.Join(", ", errors.Select(e => $"{e.Key} x{e.Value}"))}; {(right > 0 ? (double)returnedRecords / right : 0):0.0} entries a call; a name of 255: {longSaid}; {Times(times)}";
            if (size >= 1024 && own) Check(right == sample.Count && longSaid == "right", line); else Say(line);
        }
        // the number without its sequence part (the high 16 bits), as our code keeps it today
        var one = new byte[1024];
        int without = sample.Count(e => From(e.Frn & Ordinal, one, out _) is { Count: > 0 } found && found[0].Frn == e.Frn);
        Say($"lookup by the number without its sequence: the same entry for {without} of {sample.Count}");

        // the other calls, for comparison
        var byRecord = new List<double>();
        var recordOutput = new byte[8192];
        int recordRight = 0;
        foreach (Entry e in sample)
        {
            bool ok = false;
            byRecord.Add(Timed(() => ok = DeviceIoControl(_volume, GetFileRecord, BitConverter.GetBytes(e.Frn), 8, recordOutput, recordOutput.Length, out _, IntPtr.Zero)));
            if (ok && (BitConverter.ToUInt64(recordOutput, 0) & Ordinal) == (e.Frn & Ordinal)) recordRight++;
        }
        Say($"FSCTL_GET_NTFS_FILE_RECORD: {recordRight} of {sample.Count}; {Times(byRecord)}");
        var byOpen = new List<double>();
        int opened = 0;
        var path = new char[33_000];
        foreach (Entry e in sample)
            byOpen.Add(Timed(() =>
            {
                var id = new FileId { Size = 24, Id = e.Frn };
                IntPtr handle = OpenFileById(_hint, ref id, 0x80, 7, IntPtr.Zero, 0x02000000);
                if (handle == Invalid) return;
                if (GetFinalPathNameByHandleW(handle, path, (uint)path.Length, 0) > 0) opened++;
                CloseHandle(handle);
            }));
        Say($"OpenFileById + GetFinalPathNameByHandle: {opened} of {sample.Count}; {Times(byOpen)}");

        // whole paths: each folder on the way looked up
        var paths = new List<double>();
        int steps = 0, whole = 0;
        foreach (Entry e in sample)
            paths.Add(Timed(() =>
            {
                ulong at = e.Frn;
                for (int i = 0; i < 1000; i++)
                {
                    if ((at & Ordinal) == 5) { whole++; return; }
                    steps++;
                    if (Lookup(at, one) is not { } entry) return;
                    at = entry.Parent;
                }
            }));
        Say($"a whole path by lookups up to record 5: {whole} of {sample.Count}, {(double)steps / sample.Count:0.0} lookups a path; {Times(paths)}");
        Say($"the root by its number: {(From(5, one, out int rootError) is { Count: > 0 } root ? $"entry {root[0].Frn & Ordinal} \"{root[0].Name}\"" : "error " + rootError)}");
    }

    // ── a number that is gone, with 50,000 unused ones after it ──

    void Gone(int recordBytes)
    {
        var watch = Stopwatch.StartNew();
        foreach (string path in _going) File.Delete(path);
        long run = (long)((_goingEntries[^1].Frn & Ordinal) - (_goingEntries[0].Frn & Ordinal)) + 1;
        Say($"{_going.Count:N0} files deleted in {watch.Elapsed.TotalSeconds:0.0} s; their numbers span {run:N0}");
        foreach (int size in new[] { 16 * 1024, 1024 })
            foreach (var (what, index) in new[] { ("the first", 0), ("one in the middle", _goingEntries.Count / 2), ("the last", _goingEntries.Count - 1) })
            {
                var buffer = new byte[size];
                var times = new List<double>();
                ulong frn = _goingEntries[index].Frn;
                string said = "";
                bool same = false;
                for (int i = 0; i < 20; i++)
                {
                    List<Entry>? found = null;
                    int error = 0;
                    times.Add(Timed(() => found = From(frn, buffer, out error)));
                    same |= found is { Count: > 0 } && found[0].Frn == frn;
                    said = found is null ? "error " + error : found.Count == 0 ? "nothing" : $"the entry {(long)(found[0].Frn & Ordinal) - (long)(frn & Ordinal):N0} numbers on";
                }
                double first = times[0];
                Check(!same, $"gone, buffer {size}, {what}: {said}; first {first:0.0} us, {Times(times)}");
            }
        var output = new byte[16 + recordBytes];
        foreach (int index in new[] { 0, _goingEntries.Count / 2, _goingEntries.Count - 1 })
        {
            ulong frn = _goingEntries[index].Frn;
            var times = new List<double>();
            for (int i = 0; i < 20; i++) times.Add(Timed(() => DeviceIoControl(_volume, GetFileRecord, BitConverter.GetBytes(frn), 8, output, output.Length, out _, IntPtr.Zero)));
            Say($"gone, FSCTL_GET_NTFS_FILE_RECORD: the record {(long)(BitConverter.ToUInt64(output, 0) & Ordinal) - (long)(frn & Ordinal):N0} numbers on; {Times(times)}");
        }
        // numbers used again: another sequence, so the old number must not be found
        var old = _goingEntries.Select(e => e.Frn).ToHashSet();
        var again = Directory.CreateDirectory($@"{_base}\again").FullName;
        for (int i = 0; i < 2000; i++) using (File.Create($@"{again}\new {i}.txt", 1)) { }
        var usedAgain = Enumerable.Range(0, 2000).Select(i => FrnOf($@"{again}\new {i}.txt") & Ordinal).ToHashSet();
        var reused = _goingEntries.Where(e => usedAgain.Contains(e.Frn & Ordinal)).ToList();
        var one = new byte[1024];
        Check(reused.All(e => Lookup(e.Frn, one) is null), $"a number used again by a new file: the old one is not found ({reused.Count} of them)");
    }

    // ── is the record readable when the change is visible? ──

    (ulong Id, long Next) JournalEnd()
    {
        var output = new byte[80];
        if (!DeviceIoControl(_volume, QueryUsnJournal, null, 0, output, output.Length, out _, IntPtr.Zero)) throw new IOException("FSCTL_QUERY_USN_JOURNAL " + Marshal.GetLastWin32Error());
        return (BitConverter.ToUInt64(output, 0), BitConverter.ToInt64(output, 16));
    }

    List<Entry> ReadJournal(ulong id, ref long usn, byte[] buffer, byte[] input)
    {
        var all = new List<Entry>();
        while (true)
        {
            BitConverter.TryWriteBytes(input.AsSpan(0), usn);
            BitConverter.TryWriteBytes(input.AsSpan(8), Created | Deleted | RenamedOld | RenamedNew);
            BitConverter.TryWriteBytes(input.AsSpan(32), id);
            if (!DeviceIoControl(_volume, ReadUsnJournal, input, 40, buffer, buffer.Length, out int returned, IntPtr.Zero)) throw new IOException("FSCTL_READ_USN_JOURNAL " + Marshal.GetLastWin32Error());
            if (returned <= 8) return all;
            usn = BitConverter.ToInt64(buffer, 0);
            all.AddRange(Parse(buffer, returned));
        }
    }

    /// <summary>One thread changes a folder, another looks it up without a pause; the moment it sees the change it reads the journal.</summary>
    void Journal()
    {
        const int Rounds = 10_000;
        var (id, usn) = JournalEnd();
        string work = Directory.CreateDirectory($@"{_base}\journal").FullName;
        byte[] lookup = new byte[1024], input = new byte[24], records = new byte[64 * 1024], journalInput = new byte[40];
        foreach (bool deleting in new[] { false, true })
        {
            string current = $@"{work}\d";
            ulong frn = 0;
            int go = -1, seen = -1;
            Exception? fault = null;
            if (!deleting) { Directory.CreateDirectory(current); frn = FrnOf(current); }
            var watch = Stopwatch.StartNew();
            var writer = new Thread(() =>
            {
                try
                {
                    for (int i = 0; i < Rounds; i++)
                    {
                        string? next = null;
                        if (deleting) { current = $@"{work}\x{i}"; Directory.CreateDirectory(current); Volatile.Write(ref frn, FrnOf(current)); }
                        else next = $@"{work}\r{i}";
                        Volatile.Write(ref go, i);
                        if (deleting) Directory.Delete(current); else { Directory.Move(current, next!); current = next!; }
                        while (Volatile.Read(ref seen) < i && fault is null) Thread.SpinWait(20);
                    }
                }
                catch (Exception exception) { fault = exception; }
            });
            writer.Start();
            int late = 0, never = 0, looked = 0, done = 0;
            var delays = new List<double>();
            for (int i = 0; i < Rounds && fault is null; i++)
            {
                while (Volatile.Read(ref go) < i && fault is null) Thread.SpinWait(20);
                ulong mine = Volatile.Read(ref frn);
                string name = "r" + i;
                while (fault is null)
                {
                    looked++;
                    Entry? now = Lookup(mine, lookup, input);
                    if (deleting ? now is null : now?.Name == name) break;
                }
                bool Holds() => ReadJournal(id, ref usn, records, journalInput).Any(r => r.Frn == mine && (deleting ? (r.Reason & Deleted) != 0 : (r.Reason & RenamedNew) != 0 && r.Name == name));
                if (!Holds())
                {
                    late++;
                    long start = Stopwatch.GetTimestamp();
                    bool came = false;
                    while (!came && Stopwatch.GetElapsedTime(start).TotalMilliseconds < 200) came = Holds();
                    if (came) delays.Add(Stopwatch.GetElapsedTime(start).TotalMicroseconds); else never++;
                }
                done++;
                Volatile.Write(ref seen, i);
            }
            writer.Join(5000);
            if (fault is not null) Check(false, "the changing thread: " + fault);
            // not a failure of the probe: a late record is an answer
            Say($"{(deleting ? "deleted" : "renamed")} folder seen in the table, then the journal read: record there at once {done - late:N0} of {done:N0}, late {late:N0}, not within 200 ms {never:N0}"
                + $"{(delays.Count > 0 ? "; late by " + Times(delays) : "")}; {(double)looked / Math.Max(1, done):0.0} lookups a round; {watch.Elapsed.TotalSeconds:0.0} s");
        }
    }
}
