using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Port of vue-frontend/src/features/full-text-search/chronology/index.test.ts
/// for Core's SeforimDbChronology. Returns the failure count (0 = all ok).
/// </summary>
public static class ChronologyCheck
{
    private const int Unknown = SeforimDbChronology.YearUnknown;
    private const string LateAuthor = "יהודה אריה ליב אלתר"; // d. 1905
    private const string EarlyAuthor = "ר' משה הדרשן"; // d. 1050

    public static int Run()
    {
        int failures = 0;
        void Expect(bool ok, string what)
        {
            if (!ok) { failures++; Console.Error.WriteLine("  FAIL: " + what); }
            else Console.WriteLine("  ok:   " + what);
        }
        static (int Year, int Precision) K(string? period, string? authors, string? title = null, string? parentPath = null)
            => SeforimDbChronology.Key(title, authors, parentPath, period);
        static int Y(string title) => K(null, null, title).Year;

        // Author year is the primary key.
        foreach (var p in new string?[] { "חסידות", "קבלה", "הלכה", "תנ\"ך", null })
            Expect(K(p, LateAuthor).Year == 1905, "author year ignores shelf " + (p ?? "null"));
        Expect(K(null, LateAuthor).Precision == 0, "exact author year precision 0");
        Expect(K("תנ\"ך", LateAuthor).Year < K("תנ\"ך", null).Year && K("תנ\"ך", null).Year == Unknown, "dated book under biblical root keeps its year");
        Expect(K("מדרש", LateAuthor + ", " + EarlyAuthor).Year == 1050, "earliest year of author list");
        Expect(K(null, "יְהוּדָה אַרְיֵה לֵיב אַלְתֵּר").Year == 1905, "nikud stripped");
        Expect(SeforimDbChronology.AuthorYear("‎יהודה אריה ליב אלתר‏") == 1905, "directional marks stripped");

        // Era fallback.
        int Era(string p) => K(p, null).Year;
        Expect(Era("ראשונים") < Era("אחרונים") && Era("אחרונים") < Era("מחברי זמננו") && Era("מחברי זמננו") < Unknown, "era order");
        Expect(K("אחרונים", null).Precision == 1 && K(null, LateAuthor).Precision < 1, "era precision 1");
        foreach (var label in new[] { "הלכה", "קבלה", "שו\"ת", "מדרש", "תלמוד בבלי", "תלמוד ירושלמי", "תנ\"ך", "חסידות", "חברותא", "מפרשים על משנה תורה", "אחר" })
            Expect(K(label, null).Year == Unknown, "topical label unknown: " + label);

        // Unknowns last.
        Expect(K(null, null) == (Unknown, 2), "unknown sentinel + precision 2");
        int u = K("הלכה", null).Year;
        Expect(u > K(null, EarlyAuthor).Year && u > K(null, LateAuthor).Year && u > K("מחברי זמננו", null).Year, "unknown sorts last");

        // Canonical works.
        Expect(Y("בראשית") == -1312 && Y("בראשית") < Y("משנה ברכות"), "Torah at Sinai");
        Expect(Y("משנה ברכות") < Y("תוספתא ברכות") && Y("תוספתא ברכות") < Y("תלמוד ירושלמי בבא בתרא") && Y("תלמוד ירושלמי בבא בתרא") < Y("בבא בתרא"), "classic strata order");
        Expect(Y("ישעיהו") < Y("משנה ברכות") && Y("תרגום יונתן על יחזקאל") < Y("משנה ברכות") && Y("תרגום יונתן על יחזקאל") < Y("תרגום יונתן על דברים"), "traditional attribution");
        Expect(Y("בראשית רבה") < Y("במדבר רבה") && Y("במדבר רבה") - Y("בראשית רבה") > 500, "Midrash Rabbah per book");
        Expect(Y("ילקוט שמעוני על התורה") > Y("בראשית רבה") && Y("ילקוט שמעוני על התורה") > Y("בבא בתרא"), "Yalkut Shimoni late");
        Expect(K(null, null, "משנה ברכות").Precision == 0, "canonical precision 0");
        Expect(Y("בתי מדרשות -מדרשים קצרים") == Unknown && Y("עין יעקב (מאת שמואל צבי גליק)") == Unknown, "liturgy/anthologies undated");
        Expect(K(null, LateAuthor, "משנה ברכות").Year == 1905, "author outranks canonical");

        // Work stems.
        var a = K(null, null, "ברכות", "תלמוד / ירושלמי / מפרשים / נועם ירושלמי / סדר זרעים");
        var b = K(null, null, "שבת", "תלמוד ירושלמי / מפרשים / נועם ירושלמי / סדר מועד");
        Expect(a.Year == 1873 && b.Year == 1873 && a.Precision == 0, "stem dates all volumes");
        Expect(K(null, LateAuthor, "ברכות", "תלמוד / ירושלמי / מפרשים / נועם ירושלמי").Year == 1905, "author outranks stem");
        Expect(K(null, null, "ספר המדע", "הלכה / משנה תורה / מפרשים / יד דוד").Year == Unknown, "Yad David undated");
        Expect(K(null, null, "ברכות", "תלמוד / ירושלמי / מפרשים / ככר לאדן").Year == 1806, "Kikar LaAden by publisher");

        // AuthorYear.
        Expect(SeforimDbChronology.AuthorYear(null) is null && SeforimDbChronology.AuthorYear("") is null && SeforimDbChronology.AuthorYear("מחבר שאינו במפה") is null, "AuthorYear null cases");
        Expect(SeforimDbChronology.AuthorYear("משה סופר") == 1839, "Chatam Sofer");
        Expect(SeforimDbChronology.AuthorYear("חיים בן יצחק מוולוזין") == 1821, "Chaim of Volozhin");

        Console.WriteLine(failures == 0 ? "chronology: all ok" : $"chronology: {failures} failure(s)");
        return failures;
    }
}
