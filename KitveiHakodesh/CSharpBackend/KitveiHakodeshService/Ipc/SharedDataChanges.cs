using System.Collections.Concurrent;
using System.Threading.Channels;

namespace KitveiHakodeshService.Ipc;

/// <summary>
/// Tells every open page (the Word panes and the desktop app) that one of them saved something they share, so the others
/// read it again. The data itself never passes here: only its name. A page registers by opening
/// <c>sharedDataChangesStream</c> and announces with <c>announceSharedDataChange</c>.
///
/// Nothing is lost: a page's first frame has an empty name ("read everything again": it may have missed changes before it
/// registered), and changes a slow page has not taken yet wait for it, each name and sender once, so they never pile up.
/// </summary>
public static class SharedDataChanges
{
    private sealed class Page
    {
        private readonly HashSet<(string Name, string Sender)> _waiting = [];
        private readonly Channel<bool> _signal = Channel.CreateBounded<bool>(new BoundedChannelOptions(1) { FullMode = BoundedChannelFullMode.DropWrite });

        public void Add(string name, string sender)
        {
            lock (_waiting) _waiting.Add((name, sender));
            _signal.Writer.TryWrite(true);
        }

        public async Task<(string Name, string Sender)[]> TakeAsync(CancellationToken ct)
        {
            await _signal.Reader.ReadAsync(ct);
            lock (_waiting)
            {
                var taken = _waiting.ToArray();
                _waiting.Clear();
                return taken;
            }
        }
    }

    private static readonly ConcurrentDictionary<Page, byte> Pages = new();

    /// <summary>Passes the change on to every registered page, the sender's own included (it knows its own id and skips it).</summary>
    public static void Announce(string name, string sender)
    {
        if (name.Length == 0) return;
        foreach (var page in Pages.Keys) page.Add(name, sender);
    }

    /// <summary>Registers a page and writes it a frame per change until it goes away (its write then fails) or the service stops.</summary>
    public static async Task StreamAsync(Func<SharedDataChange, Task> write, CancellationToken ct)
    {
        var page = new Page();
        Pages[page] = 0;   // registered BEFORE the first frame: a change made while the page reads everything again still reaches it
        try
        {
            await write(new SharedDataChange());
            while (!ct.IsCancellationRequested)
                foreach (var (name, sender) in await page.TakeAsync(ct))
                    await write(new SharedDataChange { Name = name, Sender = sender });
        }
        catch (OperationCanceledException) { /* the service is stopping */ }
        finally { Pages.TryRemove(page, out _); }
    }
}

/// <summary>Args of <c>announceSharedDataChange</c> and a frame of <c>sharedDataChangesStream</c> (Name "" = read everything again).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class SharedDataChange
{
    public string Name { get; set; } = "";
    /// <summary>The announcing page's own random id.</summary>
    public string Sender { get; set; } = "";
}
