using System.Collections.Concurrent;
using KitveiHakodeshService.Ipc;

namespace KitveiHakodeshService.Tests;

/// <summary>--shared-data-selftest: a change one page announces reaches every registered page; a slow page gets each once; a gone page is dropped.</summary>
internal static class SharedDataChangesCheck
{
    public static int Run()
    {
        int failed = 0;
        void Check(string what, bool ok) { Console.WriteLine($"{(ok ? "ok  " : "FAIL")} {what}"); if (!ok) failed++; }
        bool Until(Func<bool> done) => SpinWait.SpinUntil(done, 5000);

        using var stop = new CancellationTokenSource();
        var word = new ConcurrentQueue<SharedDataChange>();
        var app = new ConcurrentQueue<SharedDataChange>();
        var gate = new SemaphoreSlim(0);
        Task wordStream = SharedDataChanges.StreamAsync(f => { word.Enqueue(f); return Task.CompletedTask; }, stop.Token);
        // The app's page is slow: every frame waits for the gate.
        Task appStream = SharedDataChanges.StreamAsync(async f => { await gate.WaitAsync(); app.Enqueue(f); }, stop.Token);
        Check("first frame says: read everything again", Until(() => word.Count == 1) && word.First().Name == "");

        SharedDataChanges.Announce("folders", "app");
        Check("a change reaches the other page with its name and sender", Until(() => word.Count == 2) && word.Last() is { Name: "folders", Sender: "app" });

        for (int i = 0; i < 1000; i++) SharedDataChanges.Announce("folders", "word");
        SharedDataChanges.Announce("shortcuts", "word");
        gate.Release(100);
        Check("a slow page gets each waiting change once", Until(() => app.Count == 4)
            && app.Select(f => f.Name + "/" + f.Sender).Order(StringComparer.Ordinal).SequenceEqual(["/", "folders/app", "folders/word", "shortcuts/word"]));

        int goneWrites = 0;
        Task gone = SharedDataChanges.StreamAsync(_ => ++goneWrites == 1 ? Task.CompletedTask : throw new IOException("closed"), stop.Token);
        SharedDataChanges.Announce("folders", "word");
        Check("a page that went away ends its stream", Until(() => gone.IsFaulted));
        SharedDataChanges.Announce("folders", "word");
        Thread.Sleep(50);
        Check("and is written to no more", goneWrites == 2);

        stop.Cancel();
        Check("streams end with the service", Task.WaitAll([wordStream, appStream], 5000));
        return failed;
    }
}
