using MessagePack;

namespace KitveiHakodesh.Core.PdfText;

/// <summary>The page's request for the TOC paths of pages of one PDF (the folder search's PDF rows on screen).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfTocPathsRequest
{
    public string Path { get; set; } = "";
    /// <summary>The 1-based pages.</summary>
    public int[] Pages { get; set; } = [];
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfTocPathsResult
{
    /// <summary>Per page asked, in order: its outline entries from the top down (the path a result header shows); empty when the
    /// file has no outline, or none of its entries comes at or before the page.</summary>
    public string[][] Paths { get; set; } = [];
}

/// <summary>
/// A PDF's table of contents (its outline / bookmarks, read with PDFium) as the path of entries over a page: the folder search's PDF
/// rows show it in their header, as the library search shows a line's TOC path. FAST: the outline is read once per file version
/// (a few ms, through the file the strips keep open, <see cref="PdfiumOpenFiles"/>) and kept for the last files asked; a page's
/// path is then a lookup.
/// </summary>
public static class PdfiumOutline
{
    /// <summary>Most outline entries read from one file (a broken outline can loop).</summary>
    private const int MaxEntries = 100_000;
    private const int MaxDepth = 64;
    private const int KeptFiles = 16;

    /// <summary>One outline entry in document order: its 0-based page (-1 = none), title and parent's index (-1 = top level).</summary>
    private readonly record struct Entry(int Page, string Title, int Parent);

    /// <summary>A file's outline, and its entries with a page in (page, document order) order: a page's entry is a binary search.</summary>
    private sealed record Outline(string Stamp, Entry[] Entries, int[] ByPage);

    private static readonly Dictionary<string, Outline> Kept = new(StringComparer.OrdinalIgnoreCase);
    private static readonly LinkedList<string> Order = new();
    private static readonly object KeptLock = new();
    /// <summary>When each kept outline was last asked for (Environment.TickCount64): unused past <see cref="IdleMs"/> it is
    /// dropped, so no outline stays in memory after the reader stops looking.</summary>
    private static readonly Dictionary<string, long> LastUsed = new(StringComparer.OrdinalIgnoreCase);
    private static Timer? _idle;
    private const int IdleMs = 60_000;

    public static PdfTocPathsResult Run(PdfTocPathsRequest request)
    {
        var result = new PdfTocPathsResult { Paths = new string[request.Pages.Length][] };
        Outline? outline;
        try { outline = OutlineOf(request.Path); }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            // gone, locked or unreadable: the rows show their page numbers
            Common.HandledErrorLog.Report($"The outline of {request.Path} could not be read", exception);
            outline = null;
        }
        for (int i = 0; i < request.Pages.Length; i++) result.Paths[i] = outline is null ? [] : PathOf(outline, request.Pages[i] - 1);
        return result;
    }

    /// <summary>The entries over a 0-based page: of the entries pointing at it or before, the one at the latest page (the last in
    /// document order there), and its parents. FAST: a binary search in <see cref="Outline.ByPage"/>.</summary>
    private static string[] PathOf(Outline outline, int page)
    {
        Entry[] entries = outline.Entries;
        int[] byPage = outline.ByPage;
        int lo = 0, hi = byPage.Length;   // the first sorted entry past the page
        while (lo < hi)
        {
            int mid = (lo + hi) >>> 1;
            if (entries[byPage[mid]].Page <= page) lo = mid + 1; else hi = mid;
        }
        if (lo == 0) return [];
        int best = byPage[lo - 1];
        var path = new List<string>();
        for (int at = best; at >= 0 && path.Count < MaxDepth; at = entries[at].Parent) path.Add(entries[at].Title);
        path.Reverse();
        return path.ToArray();
    }

    private static Outline OutlineOf(string path)
    {
        var file = new FileInfo(path);
        if (!file.Exists) throw new FileNotFoundException("The PDF is gone", path);
        string stamp = $"{file.Length}:{file.LastWriteTimeUtc.Ticks}";
        lock (KeptLock)
        {
            if (Kept.TryGetValue(path, out Outline? kept) && kept.Stamp == stamp)
            {
                Order.Remove(path);
                Order.AddFirst(path);
                LastUsed[path] = Environment.TickCount64;
                return kept;
            }
        }
        Entry[] entries = PdfiumOpenFiles.UseOnce(path, ReadLocked);   // read once per version: takes none of the page images' open-file places
        int[] byPage = Enumerable.Range(0, entries.Length).Where(i => entries[i].Page >= 0).OrderBy(i => entries[i].Page).ThenBy(i => i).ToArray();
        var outline = new Outline(stamp, entries, byPage);
        lock (KeptLock)
        {
            Kept[path] = outline;
            LastUsed[path] = Environment.TickCount64;
            Order.Remove(path);
            Order.AddFirst(path);
            while (Order.Count > KeptFiles) { Forget(Order.Last!.Value); }
            _idle ??= new Timer(_ => DropIdle(), null, IdleMs, IdleMs);
        }
        return outline;
    }

    private static void DropIdle()
    {
        lock (KeptLock)
        {
            long now = Environment.TickCount64;
            foreach (string path in LastUsed.Where(p => now - p.Value >= IdleMs).Select(p => p.Key).ToList()) Forget(path);
            if (Kept.Count == 0) { _idle?.Dispose(); _idle = null; }
        }
    }

    /// <summary>Drops a kept outline (under <see cref="KeptLock"/>).</summary>
    private static void Forget(string path)
    {
        Kept.Remove(path);
        LastUsed.Remove(path);
        Order.Remove(path);
    }

    private static Entry[] ReadLocked(nint document)
    {
        var entries = new List<Entry>();
        var seen = new HashSet<nint>();
        void Walk(nint parentBookmark, int parent, int depth)
        {
            if (depth >= MaxDepth) return;
            for (nint bookmark = PdfiumNative.BookmarkGetFirstChild(document, parentBookmark);
                 bookmark != 0 && entries.Count < MaxEntries && seen.Add(bookmark);
                 bookmark = PdfiumNative.BookmarkGetNextSibling(document, bookmark))
            {
                int index = entries.Count;
                entries.Add(new Entry(PageOf(document, bookmark), TitleOf(bookmark), parent));
                Walk(bookmark, index, depth + 1);
            }
        }
        Walk(0, -1, 0);
        return entries.ToArray();
    }

    private static int PageOf(nint document, nint bookmark)
    {
        nint dest = PdfiumNative.BookmarkGetDest(document, bookmark);
        if (dest == 0 && PdfiumNative.BookmarkGetAction(bookmark) is var action and not 0) dest = PdfiumNative.ActionGetDest(document, action);
        return dest == 0 ? -1 : PdfiumNative.DestGetPageIndex(document, dest);
    }

    private static unsafe string TitleOf(nint bookmark)
    {
        uint bytes = PdfiumNative.BookmarkGetTitle(bookmark, null, 0);
        if (bytes <= 2) return "";
        char[] buffer = new char[bytes / 2];
        fixed (char* p = buffer) PdfiumNative.BookmarkGetTitle(bookmark, p, bytes);
        return new string(buffer, 0, buffer.Length - 1).Trim();
    }
}
