using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Full-text corpus parity rig: runs every public read of <see cref="SeforimDbFtsCorpus"/> over
/// the real library and prints one SHA-256 per read (the full result-order stream, plus a
/// deterministic sample of ids for the per-id fetches). Run it at two commits on the same
/// library and diff the output: any differing line names the read whose answer changed.
/// It uses only the corpus's public surface, so the same file builds at an older commit.
///
///   dotnet run -p:CoreDir=&lt;commit&gt;/KitveiHakodesh/CSharpBackend/KitveiHakodesh.Core -- &lt;seforim.db&gt; &lt;out.txt&gt;
/// </summary>
internal static class FtsCorpusParity
{
    public static int Main(string[] args) => Run(args[0], args[1]);

    private const int SampleEvery = 997;    // ~1 id per 1000 lines of the stream
    private const int SampleMax = 6000;

    public static int Run(string dbPath, string outFile)
    {
        var lines = new List<string>();
        void Put(string name, string value)
        {
            lines.Add(name + "\t" + value);
            Console.WriteLine(name + "\t" + value);
        }

        using var corpus = new SeforimDbFtsCorpus(dbPath);
        Put("CountDocuments", corpus.CountDocuments().ToString());

        var blocks = corpus.BlocksInResultOrder();
        Put("BlocksInResultOrder", Hash(blocks.Select(b => b.BlockId + ":" + b.Count)) + " n=" + blocks.Count);

        var ranges = corpus.BookPositionRanges();
        Put("BookPositionRanges", Hash(ranges.OrderBy(r => r.Key).Select(r => r.Key + ":" + r.Value.First + ":" + r.Value.Count)));

        // The build's stream: every document, in result order.
        var sample = new List<long>();
        long n = 0;
        using (var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256))
        {
            foreach (var (id, text) in corpus.ReadDocumentsInResultOrder(0))
            {
                sha.AppendData(Encoding.UTF8.GetBytes(id + "\u0001" + text + "\u0002"));
                if (n % SampleEvery == 0 && sample.Count < SampleMax) sample.Add(id);
                n++;
            }
            Put("ReadDocumentsInResultOrder(0)", Convert.ToHexString(sha.GetHashAndReset()) + " n=" + n);
        }
        long skip = n / 3;
        Put("ReadDocumentsInResultOrder(skip)", Hash(corpus.ReadDocumentsInResultOrder(skip).Take(5000).Select(d => d.Id + ":" + d.Text)));
        Put("SampleIds", Hash(sample.Select(x => x.ToString())) + " n=" + sample.Count);

        Put("ReadDocuments(5000)", Hash(corpus.ReadDocuments(5000).Select(d => d.Id + ":" + d.Text)));
        long realMid = sample.Where(id => id > 0).OrderBy(x => x).ElementAtOrDefault(sample.Count / 2);
        Put("ReadDocumentsAfter", Hash(corpus.ReadDocumentsAfter(realMid, 5000).Select(d => d.Id + ":" + d.Text)));
        Put("CountDocumentsUpTo", corpus.CountDocumentsUpTo(realMid).ToString());

        Put("GetDocumentText", Hash(sample.Take(300).Select(id => id + ":" + (corpus.GetDocumentText(id) ?? "<null>"))));
        Put("FetchDocuments", Hash(corpus.FetchDocuments(sample).Select(d => d.Id + ":" + d.Text + ":" + d.Title)));
        Put("FetchPlacements", Hash(corpus.FetchPlacements(sample).OrderBy(p => p.Key).Select(p => p.Key + ":" + p.Value.BookId + ":" + p.Value.LineIndex)));
        Put("FetchPlacedDocuments", Hash(corpus.FetchPlacedDocuments(sample).Select(d => d.Id + ":" + d.Text + ":" + d.Placement.BookId + ":" + d.Placement.LineIndex)));

        var shortIds = sample.Where((_, i) => i % 2 == 0).ToList();
        Put("FetchSnippetTexts", Hash(corpus.FetchSnippetTexts(sample, shortIds).OrderBy(s => s.LineId)
            .Select(s => s.LineId + ":" + s.Text + "|" + s.Before + "|" + s.After + "|" + s.Unreadable)));
        Put("FetchNeighbourText", Hash(corpus.FetchNeighbourText(sample, 2).OrderBy(e => e.Key)
            .Select(e => e.Key + ":" + e.Value.Previous + "|" + e.Value.Next)));

        Put("PositionOfLine", Hash(sample.Take(500).Select(id => id + ":" + (corpus.PositionOfLine(id, ranges)?.ToString() ?? "null"))));

        File.WriteAllLines(outFile, lines, new UTF8Encoding(false));
        return 0;
    }

    private static string Hash(IEnumerable<string> items)
    {
        using var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        int count = 0;
        foreach (var s in items) { sha.AppendData(Encoding.UTF8.GetBytes(s + "\u0002")); count++; }
        return Convert.ToHexString(sha.GetHashAndReset()) + " n=" + count;
    }
}
