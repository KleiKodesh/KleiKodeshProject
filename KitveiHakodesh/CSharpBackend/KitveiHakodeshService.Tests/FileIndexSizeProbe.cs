using System.Diagnostics;
using System.Reflection;
using global::KitveiHakodesh.Core.LocalFiles;

namespace KitveiHakodeshService.Tests;

/// <summary>Throwaway (branch wip/journal-probe): --file-index-size-probe FOLDER: what one small change costs the file index's engine
/// (update, commit, refresh, a folder's range query, the count) with 2,000 and with 200,000 paths in it. The files are not there.</summary>
internal static class FileIndexSizeProbe
{
    public static int Run(string folder)
    {
        foreach (int paths in new[] { 2_000, 200_000 })
        {
            string at = Path.Combine(folder, paths.ToString());
            using var index = new LocalFileIndex(at);
            object Private(string name) => typeof(LocalFileIndex).GetField(name, BindingFlags.Instance | BindingFlags.NonPublic)?.GetValue(index)
                ?? typeof(LocalFileIndex).GetProperty(name, BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(index)!;
            var writer = (LocalFileIndex.EngineWriter)Private("_writer");
            var view = (LocalFileIndex.EngineSearchView)Private("_view");
            // folders of 20 files, 500 of them (10,000 files) in each "shelf"
            string PathOf(int i) => $@"q:\documents\shelf {i / 10_000}\folder {i / 20}\document {i}.docx";
            var watch = Stopwatch.StartNew();
            index.RebuildFrom(Enumerable.Range(0, paths).Select(PathOf));
            Console.WriteLine($"{at}: {index.Count():N0} paths written in {watch.Elapsed.TotalSeconds:0.0} s");

            void Measure(string what, int times, Func<int, string> action)
            {
                var each = new List<double>();
                string said = "";
                for (int i = 0; i < times; i++)
                {
                    long start = Stopwatch.GetTimestamp();
                    said = action(i);
                    each.Add(Stopwatch.GetElapsedTime(start).TotalMilliseconds);
                }
                double first = each[0];
                each.Sort();
                Console.WriteLine($"  {what}: first {first:0.00} ms, median {each[each.Count / 2]:0.00}, longest {each[^1]:0.00} ({times}){(said == "" ? "" : "; " + said)}");
            }
            string Found(string query) { using var found = view.Index.Search(query); return found.Count + " found"; }

            Measure("a range query, a folder that is not there", 200, i => Found(LocalFileIndex.FolderRangeQuery($@"q:\documents\none {i}")));
            Measure("a range query, a folder of 20", 100, i => Found(LocalFileIndex.FolderRangeQuery($@"q:\documents\shelf 0\folder {i}")));
            Measure("a range query, a shelf of up to 10,000", 10, _ => Found(LocalFileIndex.FolderRangeQuery(@"q:\documents\shelf 0")));
            Measure("one path's query", 200, i => Found(LocalFileIndex.EnginePathTermQuery(PathOf(i * 7))));
            Measure("the count", 20, _ => index.Count().ToString());
            Measure("a commit with nothing new", 20, _ => { writer.Commit(); return ""; });
            Measure("a refresh with nothing new", 20, _ => { view.RefreshBlocking(); return ""; });
            var commits = new List<double>();
            var refreshes = new List<double>();
            Measure("one path updated, committed, refreshed", 100, i =>
            {
                string path = PathOf(i * 13);
                writer.UpdateDocument(path, LocalFileIndex.DocumentParts.Of(path, null!));
                long start = Stopwatch.GetTimestamp();
                writer.Commit();
                commits.Add(Stopwatch.GetElapsedTime(start).TotalMilliseconds);
                start = Stopwatch.GetTimestamp();
                view.RefreshBlocking();
                refreshes.Add(Stopwatch.GetElapsedTime(start).TotalMilliseconds);
                return "";
            });
            commits.Sort(); refreshes.Sort();
            Console.WriteLine($"    of it: commit median {commits[50]:0.00} ms, longest {commits[^1]:0.00}; refresh median {refreshes[50]:0.00} ms, longest {refreshes[^1]:0.00}");
            Measure("a folder of 20 deleted by its range, committed, refreshed", 50, i =>
            {
                writer.DeleteQuery(LocalFileIndex.FolderRangeQuery($@"q:\documents\shelf 0\folder {i + 20}"));
                writer.Commit();
                view.RefreshBlocking();
                return "";
            });
            Measure("one path updated after all that, committed, refreshed", 20, i => { index.AddOrUpdate(PathOf(i * 17)); return ""; });
        }
        return 0;
    }
}
