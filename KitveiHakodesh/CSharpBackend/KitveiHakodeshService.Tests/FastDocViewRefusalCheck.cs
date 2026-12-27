using System.Reflection;
using FastDocView.Docx;
using KitveiHakodesh.Core.FastDocView;

namespace KitveiHakodeshService.Tests;

/// <summary>
///   --fastdocview-refusal-selftest: what FastDocView refuses, as the page gets it (<see cref="FastDocViewEditRefusedException"/>): its code, its reason, its block, and
///   for a file changed on disk where the edits are kept.
/// </summary>
public static class FastDocViewRefusalCheck
{
    public static int Run()
    {
        int failures = 0;
        void Expect(bool ok, string what)
        {
            if (!ok) failures++;
            Console.WriteLine((ok ? "  ok:   " : "  FAIL: ") + what);
        }
        string Data(DocxEditRefusedException refused)
        {
            var typed = new FastDocViewEditRefusedException(refused);
            return typed.ErrorCode + " " + string.Join(" ", typed.ErrorData.OrderBy(entry => entry.Key, StringComparer.Ordinal).Select(entry => entry.Key + "=" + entry.Value));
        }
        const string journal = @"C:\books\journal";
        var changed = new DocxEditRefusedException("changed", DocxEditRefusal.ChangedOutside) { KeptAt = journal };
        // (as Replace All tells the paragraph that refused: internal to FastDocView)
        MethodInfo atBlock = typeof(DocxEditRefusedException).GetMethod("AtBlock", BindingFlags.Instance | BindingFlags.NonPublic)!;
        Expect(Data(changed) == $"FastDocViewEditRefused block=-1 keptAt={journal} reason=ChangedOutside", $"changed on disk, where the edits are kept: {Data(changed)}");
        string told = Data((DocxEditRefusedException)atBlock.Invoke(changed, [7])!);
        Expect(told == $"FastDocViewEditRefused block=7 keptAt={journal} reason=ChangedOutside", $"the same, told with its block: {told}");
        string indexing = Data(new DocxEditRefusedException("indexing", DocxEditRefusal.Indexing));
        Expect(indexing == "FastDocViewEditRefused block=-1 reason=Indexing", $"still indexed, nothing kept anywhere: {indexing}");
        Console.WriteLine(failures == 0 ? "ALL PASSED" : $"{failures} FAILURE(S)");
        return failures == 0 ? 0 : 1;
    }
}
