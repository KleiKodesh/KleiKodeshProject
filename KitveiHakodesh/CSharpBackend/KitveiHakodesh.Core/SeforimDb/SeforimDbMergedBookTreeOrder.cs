using System.Collections.Generic;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The precedence order of EVERY book of the merged catalog - the main library's and each extra
    /// library's - as ONE number per book (global book ids). It is <see cref="SeforimDbBookTreeOrder"/>
    /// run over the merged folder tree (<see cref="SeforimDbCategoryGraph"/>): a folder a library
    /// shares with the main library (same full path) is one folder, its books main first then the
    /// library's, so a full-text search lists results in the order the catalog shows. The main
    /// library's books keep their relative order exactly.
    /// THINKING only: the rows come from the existing readers.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>Global book id -> order (0-based) over the merged catalog; just the main library's order
        /// when no extra library is configured. A library that does not open is left out.</summary>
        public Dictionary<int, int> GetMergedBookTreeOrder()
        {
            var libraries = SeforimDbAdditionalLibraries.GetAll();
            var main = ReadBookTreeOrderInputs();
            if (libraries.Count == 0) return SeforimDbBookTreeOrder.Compute(main.Categories, main.Books);

            var graph = CategoryGraphFor(libraries);

            // The folders, parents before children, siblings in the merged tree's order.
            var categories = new List<SeforimDbBookTreeOrder.CategoryInput>();
            void Walk(int? parentId)
            {
                var children = graph.ChildFolders(parentId);
                if (children == null) return;
                foreach (var (id, title, _, _) in children)
                {
                    categories.Add(new SeforimDbBookTreeOrder.CategoryInput(id, parentId, title));
                    Walk(id);
                }
            }
            Walk(null);

            // The books: the main library's (their folders keep their ids in the merged tree), then each
            // library's, under the merged folder their own folder joined.
            var books = new List<SeforimDbBookTreeOrder.BookInput>(main.Books);
            foreach (var library in libraries)
            {
                if (graph.SkippedSlots.Contains(library.Slot)) continue;
                var reader = ReaderOfLibrary(library.Slot);
                if (reader == null) continue;
                foreach (var book in reader.ReadBookTreeOrderInputs().Books)
                {
                    int merged = graph.ChainIds(library.Slot, book.CategoryId) is { Count: > 0 } chain ? chain[chain.Count - 1] : 0;
                    books.Add(book with { Id = SeforimDbLibraryId.ToGlobalSmall(library.Slot, book.Id), CategoryId = merged });
                }
            }
            return SeforimDbBookTreeOrder.Compute(categories, books);
        }

        /// <summary>
        /// The main-work tier (2 base text, 1 own work, 0 commentary / targum) of the books of every extra library,
        /// by GLOBAL book id, with the reason. A library that carries the flags (isBaseBook, dependenceType) keeps its
        /// own. A library WITHOUT them is judged from the merged catalog: a book whose title says it is "on" another
        /// ("... על ...") or that sits under a commentary folder ("מפרשים", "על ...") is 0; a book in a folder whose
        /// main-library books are ALL base texts is a base text too (2); any other is 1.
        /// </summary>
        public Dictionary<int, (int Tier, string Why)> GetLibraryBookTiers()
        {
            var tiers = new Dictionary<int, (int, string)>();
            var libraries = SeforimDbAdditionalLibraries.GetAll();
            if (libraries.Count == 0) return tiers;
            var graph = CategoryGraphFor(libraries);
            var main = ReadBookTreeOrderInputs();

            // What the main library's books under each folder (every level below it) are: base texts,
            // commentaries (dependent, not base), or other works. A folder with enough books and an
            // overwhelming share one way tells what a library book filed there is.
            var mainBooksIn = new Dictionary<int, (int Total, int Base, int Dependent)>();
            foreach (var book in main.Books)
            {
                if (graph.ChainOf(book.CategoryId) is not { } mainChain) continue;
                foreach (var step in mainChain)
                {
                    mainBooksIn.TryGetValue(step.Id, out var counts);
                    mainBooksIn[step.Id] = (counts.Total + 1, counts.Base + (book.IsBaseBook ? 1 : 0), counts.Dependent + (!book.IsBaseBook && book.IsDependent ? 1 : 0));
                }
            }

            foreach (var library in libraries)
            {
                if (graph.SkippedSlots.Contains(library.Slot)) continue;
                var reader = ReaderOfLibrary(library.Slot);
                if (reader == null) continue;
                var inputs = reader.ReadBookTreeOrderInputs().Books;
                bool hasFlags = inputs.Exists(b => b.IsBaseBook || b.IsDependent);
                foreach (var book in inputs)
                {
                    int global = SeforimDbLibraryId.ToGlobalSmall(library.Slot, book.Id);
                    if (hasFlags)
                    {
                        tiers[global] = (book.IsBaseBook ? 2 : book.IsDependent ? 0 : 1, "its own flags");
                        continue;
                    }
                    var chain = graph.ChainIds(library.Slot, book.CategoryId);
                    int folder = chain is { Count: > 0 } ? chain[chain.Count - 1] : 0;
                    var chainTitles = folder != 0 ? graph.ChainOf(folder) : null;
                    if (IsOnAnotherBook(book.Title)) { tiers[global] = (0, "title says it is on another book"); continue; }
                    if (chainTitles != null && chainTitles.Exists(step => IsCommentaryFolder(step.Title))) { tiers[global] = (0, "under a commentary folder"); continue; }
                    if (chainTitles != null && IsOnBaseCorpusByPeriod(chainTitles)) { tiers[global] = (0, "filed by period or as a translation under a base corpus"); continue; }
                    // The nearest folder, this one or above, with enough main-library books to judge by: when
                    // nine in ten of them (all levels below it) are base texts the book is one too, when nine in
                    // ten are commentaries it is a commentary; a folder that is mixed gives no verdict.
                    string verdictBy = "its folder";
                    int verdict = -1;
                    if (chainTitles != null)
                        for (int up = chainTitles.Count - 1; up >= 0; up--)
                        {
                            if (!mainBooksIn.TryGetValue(chainTitles[up].Id, out var inFolder) || inFolder.Total < MinBooksToJudgeFolder) continue;
                            verdictBy = up == chainTitles.Count - 1 ? "its folder" : "the folder '" + chainTitles[up].Title + "'";
                            if (inFolder.Base * 10 >= inFolder.Total * 9) verdict = 2;
                            else if (inFolder.Dependent * 10 >= inFolder.Total * 9) verdict = 0;
                            break;
                        }
                    tiers[global] = verdict == 2 ? (2, verdictBy + " is made of base texts in the main library")
                                  : verdict == 0 ? (0, verdictBy + " is made of commentaries in the main library")
                                  : (1, "no evidence either way");
                }
            }
            return tiers;
        }

        private const int MinBooksToJudgeFolder = 5;

        /// <summary>The root folders of the base corpora, and the period / translation folders under them that
        /// hold the works ON the corpus (Rishonim, Acharonim, Geonim, our contemporaries, translations, masorah).
        /// The path is the signal: a flag count cannot tell them, a folder such as Talmud > Acharonim mixes
        /// flagged commentaries with works that carry no flag.</summary>
        private static readonly string[] BaseCorpusRoots = { "תנ\"ך", "תנ״ך", "משנה", "תוספתא", "תלמוד" };
        private static readonly string[] OnTheCorpusFolders = { "ראשונים", "אחרונים", "גאונים", "מחברי זמננו", "תרגומים", "תרגום", "מסורה", "מפרשים" };

        private static bool IsOnBaseCorpusByPeriod(List<(int Id, string Title)> chain)
        {
            if (chain.Count < 2) return false;
            string root = chain[0].Title ?? "";
            if (!System.Array.Exists(BaseCorpusRoots, r => root.StartsWith(r, System.StringComparison.Ordinal))) return false;
            for (int i = 1; i < chain.Count; i++)
                if (System.Array.IndexOf(OnTheCorpusFolders, (chain[i].Title ?? "").Trim()) >= 0) return true;
            return false;
        }

        private static readonly System.Text.RegularExpressions.Regex OnAnotherBook =
            new(@"(^|[\s(\-])על\s", System.Text.RegularExpressions.RegexOptions.CultureInvariant);   // " על " as a word

        /// <summary>The title says "... על X": a work on another book.</summary>
        private static bool IsOnAnotherBook(string title) => OnAnotherBook.IsMatch(title ?? "");

        /// <summary>A folder of commentaries: "מפרשים", or a name starting "על " ("על התנ״ך", "על הש״ס").</summary>
        private static bool IsCommentaryFolder(string title)
        {
            title = (title ?? "").Trim();
            return title.Contains("מפרשים") || title.StartsWith("על ", System.StringComparison.Ordinal);
        }
    }
}
