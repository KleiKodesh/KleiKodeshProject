using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodesh.Core.Biographies
{
    /// <summary>
    /// Links people in Biographies.db to the books of the library they wrote, both ways, worked
    /// out per card when asked - nothing is held between calls. Two rules, measured on the
    /// Otzaria and Zayit libraries (2026-11-29):
    /// <list type="number">
    /// <item>The book's author is the person: the library's author name, or the nickname in its
    /// brackets ("[החיד"א]"), equals the person's name or another name once leading titles are
    /// dropped ("רבי", "רבינו", "ר'"...), and no other person has that name.</item>
    /// <item>The book is one of the person's works: its title (without a " (...)" edition note)
    /// equals a work title, and the library's author name shares a distinctive word with the
    /// person's names (titles and common first names do not count). About 27 of 30 right.</item>
    /// </list>
    /// Otzaria's library: 2868 books, 418 people; Zayit's: 659 books, 238 people.
    /// THINKING only: the SQL is in BiographiesDbQueries.cs and the seforim SQL files.
    /// </summary>
    public sealed partial class BiographyBookLinks
    {
        /// <summary>Words that tell people apart poorly: titles, "son of", lineage, honorifics and
        /// the commonest first names.</summary>
        private static readonly HashSet<string> CommonWords = new(StringComparer.Ordinal)
        {
            "רבי", "רב", "הרב", "רבינו", "רבנו", "הגאון", "מרן", "בן", "בר", "ב\"ר", "ר'", "מוהר\"ר", "האדמו\"ר",
            "הקדוש", "החסיד", "אבי", "הכהן", "הלוי", "כ\"ץ", "סג\"ל", "זצ\"ל", "אבן", "די", "דה",
            "ישראל", "יוסף", "אברהם", "משה", "יעקב", "יצחק", "דוד", "חיים", "שלמה", "שמואל", "מאיר",
            "אליהו", "מרדכי", "יהודה", "אהרן", "ברוך", "בנימין", "צבי", "מנחם", "נתן", "זאב", "אריה",
            "דב", "שמעון", "ראובן", "אליעזר", "אלעזר", "יחזקאל", "ישעיה", "מנשה", "עזרא", "פנחס",
            "נחמן", "חנוך", "זלמן", "לייב", "ליב", "ליבוש", "הירש", "מענדל", "בער", "העשיל", "יהושע",
            "יחיאל", "מיכל", "נח", "רפאל",
        };

        private readonly BiographiesDbQueries _biographies;
        private readonly SeforimDbQueries _seforim;

        public BiographyBookLinks(BiographiesDbQueries biographies, SeforimDbQueries seforim)
        {
            _biographies = biographies;
            _seforim = seforim;
        }

        /// <summary>Ids of the library's books by the person <paramref name="entryId"/>: by author
        /// first, then by work title; each once, by title within each rule.</summary>
        public List<int> BooksOf(int entryId)
        {
            var names = _biographies.NamesOf(entryId).Select(Clean).Where(n => n.Length > 0).ToHashSet(StringComparer.Ordinal);
            var books = new List<int>();
            if (names.Count == 0) return books;

            // Rule 1: authors named as this person, and as no one else.
            var myKeys = names.Select(NameKey).Where(k => k.Length > 0).ToHashSet(StringComparer.Ordinal);
            var ownKeys = myKeys.Where(k => PeopleWithKey(k).SequenceEqual(new[] { entryId })).ToHashSet(StringComparer.Ordinal);
            var authorIds = _seforim.GetAllAuthors()
                .Where(a => AuthorKeys(a.Name).Overlaps(ownKeys))
                .Select(a => a.Id)
                .ToList();
            books.AddRange(_seforim.GetBookIdsByAuthors(authorIds));

            // Rule 2: the person's works, when the book's author shares a distinctive word.
            var words = DistinctiveWords(names);
            var titles = _biographies.WorkTitlesOf(entryId).Select(Clean).Where(t => t.Length > 0).Distinct(StringComparer.Ordinal).ToList();
            var byTitle = _seforim.GetBooksByTitles(titles);
            if (byTitle.Count > 0 && words.Count > 0)
            {
                var authorsById = _seforim.GetBookSummaries(byTitle.Select(b => b.Id).ToList())
                    .ToDictionary(s => s.Id, s => s.Authors);
                foreach (var (id, _) in byTitle)
                    if (authorsById.TryGetValue(id, out string? authors) && SharesWord(authors, words)) books.Add(id);
            }
            return books.Distinct().ToList();
        }

        /// <summary>The person who wrote book <paramref name="bookId"/>, or null when no one is
        /// found for sure (no match, or more than one person).</summary>
        public int? AuthorOf(int bookId)
        {
            var summary = _seforim.GetBookSummaries(new List<int> { bookId }).FirstOrDefault();
            if (summary is null) return null;
            var authors = SplitAuthors(summary.Authors);

            // Rule 1: an author named as exactly one person.
            foreach (string author in authors)
                foreach (string key in AuthorKeys(author))
                {
                    var people = PeopleWithKey(key);
                    if (people.Count == 1) return people[0];
                }

            // Rule 2: exactly one person lists this title, and shares a word with the author.
            string title = Clean(summary.Title);
            if (title.Length == 0 || authors.Count == 0) return null;
            var candidates = _biographies.EntriesByWorkTitle(title)
                .Where(e => SharesWord(summary.Authors, DistinctiveWords(_biographies.NamesOf(e).Select(Clean))))
                .ToList();
            return candidates.Count == 1 ? candidates[0] : null;
        }

        /// <summary>A name or title without bracketed notes ("[החיד"א]", "(וילנא)"), Hebrew
        /// geresh / gershayim as ASCII, single-spaced.</summary>
        internal static string Clean(string text)
        {
            string s = BracketedNote().Replace(text, " ").Replace('״', '"').Replace('׳', '\'');
            return Spaces().Replace(s, " ").Trim();
        }

        /// <summary>The people having a name whose <see cref="NameKey"/> is <paramref name="key"/>:
        /// the name search narrows to the few containing it, their names decide.</summary>
        private List<int> PeopleWithKey(string key) =>
            _biographies.Search(key, null)
                .Where(id => _biographies.NamesOf(id).Any(n => string.Equals(NameKey(Clean(n)), key, StringComparison.Ordinal)))
                .ToList();

        /// <summary>A library author's name keys: the name without its notes, and each bracketed
        /// nickname ("רבי חיים יוסף דוד אזולאי [החיד"א]" -> the name, and "החיד"א").</summary>
        private static HashSet<string> AuthorKeys(string author)
        {
            var keys = new HashSet<string>(StringComparer.Ordinal) { NameKey(Clean(author)) };
            foreach (Match note in BracketedNote().Matches(author))
                keys.Add(NameKey(Clean(note.Value[1..^1])));
            keys.Remove("");
            return keys;
        }

        /// <summary>A cleaned name without its leading titles ("רבי", "רבינו", "ר'", "הרב"...), so
        /// "רבינו משה בן מימון" and "רבי משה בן מימון" are one name. A one-word acronym drops its
        /// article: "הרמב"ם" and "רמב"ם" are one name (Zayit's library writes them without it).</summary>
        internal static string NameKey(string cleanedName)
        {
            var words = cleanedName.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            int start = 0;
            while (start < words.Length - 1 && LeadingTitles.Contains(words[start])) start++;
            string key = string.Join(' ', words, start, words.Length - start);
            bool acronym = words.Length - start == 1 && key.Contains('"', StringComparison.Ordinal);
            return acronym && key.Length > 3 && key[0] == 'ה' ? key[1..] : key;
        }

        private static readonly HashSet<string> LeadingTitles = new(StringComparer.Ordinal)
        {
            "רבי", "רב", "הרב", "רבינו", "רבנו", "ר'", "הגאון", "מרן", "מוהר\"ר", "האדמו\"ר", "כמוהר\"ר", "הרה\"ק", "הרה\"ג",
        };

        private static List<string> SplitAuthors(string joined) =>
            joined.Split(", ", StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();

        private static HashSet<string> DistinctiveWords(IEnumerable<string> cleanedNames)
        {
            var words = new HashSet<string>(StringComparer.Ordinal);
            foreach (string name in cleanedNames)
                foreach (string word in name.Split(' ', StringSplitOptions.RemoveEmptyEntries))
                    if (word.Length > 1 && !CommonWords.Contains(word)) words.Add(word);
            return words;
        }

        private static bool SharesWord(string authors, HashSet<string> words) =>
            SplitAuthors(authors).Any(a => DistinctiveWords(new[] { Clean(a) }).Overlaps(words));

        [GeneratedRegex(@"\[[^\]]*\]|\([^)]*\)")]
        private static partial Regex BracketedNote();

        [GeneratedRegex(@"\s+")]
        private static partial Regex Spaces();
    }
}
