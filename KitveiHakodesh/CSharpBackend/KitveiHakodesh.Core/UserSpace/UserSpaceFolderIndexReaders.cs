namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// How many files the folder indexes read at once, of every type and every index TOGETHER: half the logical CPUs, at most 4. A PDF
/// read in a helper process (<see cref="PdfText.PdfTextWorkers"/>) and a file read by the pass's chain
/// (<see cref="UserSpaceFolderIndexReadChain"/>) each take one place for the length of the file.
/// </summary>
internal static class UserSpaceFolderIndexReaders
{
    public static readonly int Count = Math.Clamp(Environment.ProcessorCount / 2, 1, 4);
    public static readonly SemaphoreSlim Free = new(Count);
}
