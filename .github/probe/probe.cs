using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
using KitveiHakodesh.Core.LocalFiles;

char drive = args[0][0];
string first = args[1];
const ulong Number = 0x0000FFFFFFFFFFFF;
using SafeFileHandle volume = Native.CreateFileW($@"\\.\{drive}:", 0x80000000, 3, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
var data = new byte[128];
if (!Native.DeviceIoControl(volume, 0x00090064, null, 0, data, data.Length, out _, IntPtr.Zero)) throw new IOException("FSCTL_GET_NTFS_VOLUME_DATA");
ulong records = (ulong)(BitConverter.ToInt64(data, 56) / BitConverter.ToInt32(data, 48));
Console.WriteLine($"{drive}: {records:N0} file records; first: {first}");

if (first != "table") Lookups(10_000, first == "sorted", "cold");
var watch = Stopwatch.StartNew();
int paths = LocalFileIndexMftCrawler.EnumeratePaths(drive).Count();
Console.WriteLine($"the whole table read and its paths made ({(first == "table" ? "cold" : "after the lookups")}): {watch.Elapsed.TotalSeconds:0.00} s, {paths:N0} paths");
Lookups(10_000, true, "after the table");

// As the batch does it: numbers anywhere, then the folders above them, all of one depth together, each once.
void Lookups(int count, bool sorted, string when)
{
    var random = new Random(461);
    IEnumerable<ulong> InOrder(IEnumerable<ulong> numbers) => sorted ? numbers.OrderBy(n => n & Number) : numbers;
    using var entries = new LocalFileIndexNtfsEntries(drive);
    var numbers = new HashSet<ulong>();
    while (numbers.Count < count) numbers.Add((ulong)random.NextInt64(24, (long)records));
    var level = new List<ulong>();
    var record = new byte[16 + 4096];
    var all = Stopwatch.StartNew();
    foreach (ulong number in InOrder(numbers))
    {
        if (!Native.DeviceIoControl(volume, 0x00090068, BitConverter.GetBytes(number), 8, record, record.Length, out _, IntPtr.Zero)) continue;
        level.Add(BitConverter.ToUInt64(record, 0) & Number | (ulong)BitConverter.ToUInt16(record, 12 + 16) << 48);
    }
    Console.WriteLine($"  the records of {count:N0} numbers: {all.Elapsed.TotalSeconds:0.00} s");
    var seen = new HashSet<ulong>();
    for (int depth = 0; level.Count > 0; depth++)
    {
        var above = new List<ulong>();
        int here = 0;
        foreach (ulong frn in InOrder(level).Where(frn => (frn & Number) >= 24 && seen.Add(frn)))
        {
            here++;
            if (entries.Now(frn) is { } entry) above.Add(entry.Parent);
        }
        if (here > 0) Console.WriteLine($"  depth {depth}: {here:N0} looked up, {all.Elapsed.TotalSeconds:0.00} s so far");
        level = above;
    }
    Console.WriteLine($"{count:N0} anywhere with the folders above them, {(sorted ? "in the table's order" : "in no order")}, {when}: {all.Elapsed.TotalSeconds:0.00} s, {seen.Count:N0} lookups");
}

static class Native
{
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] public static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)] public static extern bool DeviceIoControl(SafeFileHandle device, uint code, byte[]? input, int inputSize, byte[] output, int outputSize, out int returned, IntPtr overlapped);
}
