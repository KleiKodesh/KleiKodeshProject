using KitveiHakodesh.Core.Settings;

namespace KitveiHakodeshLib
{
    /// <summary>
    /// Every user-facing text the C# host shows (message boxes, file dialogs, window
    /// chrome, errors sent to the page), in Hebrew and English. Follows the app's
    /// Appearance/UiLanguage setting, read on each use, so a switch applies right away.
    /// Translating the host means editing this file only.
    /// </summary>
    internal static class HostText
    {
        internal static bool English => AppSettingsRegistry.GetUiLanguage() == "en";

        private static string T(string he, string en) => English ? en : he;

        // ── Window chrome (ChromeTabsMirror) ──
        public static string AppTitle => T("כתבי הקודש", "Kitvei Hakodesh");
        public static string OpenTabsHeader => T("לשוניות פתוחות", "Open tabs");
        public static string Minimize => T("מזער", "Minimize");
        public static string Maximize => T("הגדל", "Maximize");
        public static string Restore => T("שחזר", "Restore");
        public static string Close => T("סגור", "Close");
        public static string Fullscreen => T("מסך מלא", "Full screen");
        public static string MoreWindowCommands => T("עוד", "More");
        public static string MinimizeAllWindows => T("מזער הכל", "Minimize all");
        public static string CloseAllWindows => T("סגור את כל החלונות", "Close all windows");
        public static string CloseTab => T("סגור לשונית זו", "Close tab");
        public static string CloseOtherTabs => T("סגור את כל הלשוניות האחרות", "Close other tabs");
        public static string CloseTabsToTheLeft => T("סגור את כל הלשוניות שמשמאל", "Close tabs to the left");
        public static string CloseTabsToTheRight => T("סגור את כל הלשוניות שמימין", "Close tabs to the right");

        // ── Startup errors (AppViewer) ──
        public static string ErrorBoxTitle => AppTitle;
        public static string InitFailed => T("שגיאה באתחול האפליקציה:", "Error starting the app:");
        public static string WebView2TooOld(string installed, int minimum) => installed == null
            ? T("במחשב הזה לא מותקן הרכיב WebView2 של מיקרוסופט, שהתוכנה צריכה כדי לפעול.",
                "Microsoft WebView2, which this program needs, is not installed on this computer.")
            : T("הרכיב WebView2 של מיקרוסופט במחשב הזה ישן מדי (גרסה " + installed + "). התוכנה צריכה גרסה " + minimum + " ומעלה.",
                "Microsoft WebView2 on this computer is too old (version " + installed + "). This program needs version " + minimum + " or newer.");
        public static string WebView2Download => T(
            "לחצו כאן להורדת העדכון, הריצו אותו ופתחו שוב את התוכנה",
            "Click here to download the update, run it, then open the program again");
        public static string WebView2Offline => T(
            "אין אינטרנט במחשב הזה? הורידו במחשב אחר את הקובץ מהכתובת הזו, העתיקו אותו לכאן והריצו:",
            "No internet on this computer? On another one, download the file from this address, copy it here and run it:");
        public static string EnvironmentDetails => T("── פרטי סביבה ──", "── Environment details ──");
        public static string OtherWordDifferentElevation => T(
            "לא ניתן לפתוח את כתבי הקודש כאן, כי הוא כבר פתוח בתוכנה אחרת (וורד או התוכנה עצמה) בהגדרות שונות, למשל אחד מהם רץ כמנהל.\n" +
            "סגרו את כל חלונות וורד ואת כתבי הקודש, ופתחו שוב באופן רגיל (לא כמנהל).",
            "Kitvei Hakodesh can't open here because it is already open in another program (Word or the app) " +
            "with different settings, for example one of them runs as administrator.\n" +
            "Close all Word windows and Kitvei Hakodesh, then open again normally (not as administrator).");
        public static string ThisWordIsAdminReopen => T(
            "וורד זה רץ כמנהל, ולכן לא ניתן לפתוח בו את החלונית כל עוד וורד רגיל פתוח.\n" +
            "לפתוח את המסמך הזה מחדש בוורד רגיל? (וורד יבקש לשמור שינויים קודם.)",
            "This Word is running as administrator, so the pane can't open here while a normal Word is open.\n" +
            "Reopen this document in a normal Word? (Word will ask to save changes first.)");

        // ── File dialogs ──
        public static string AllFiles => T("כל הקבצים", "All files");
        public static string PickDatabaseTitle => T("בחר קובץ מסד נתונים", "Choose a database file");
        public static string DatabaseFiles => T("מסד נתונים", "Database");
        public static string PickLibraryArchiveTitle => T("בחר את קובץ מאגר הספרים שהורד", "Choose the downloaded book library file");
        public static string LibraryArchiveFiles => T("מאגר ספרים", "Book library");
        public static string PickHbsearchExeTitle => T("בחר את hbsearch.exe (חיפוש DT של היברו-בוקס)", "Choose hbsearch.exe (the HebrewBooks DT search)");
        public static string Programs => T("תוכניות", "Programs");
        public static string PickLocalBooksFolder => T("בחר תיקיית ספרים מקומית", "Choose a local books folder");
        public static string OpenFileTitle => T("פתח קובץ", "Open file");
        public static string Documents => T("מסמכים", "Documents");
        public static string SaveBookTitle => T("שמור ספר", "Save book");
        /// <summary>The suggested name of a problem report's log file, before the date.</summary>
        public static string LogFileName => T("לוג", "log");
        public static string TextFiles => T("קובץ טקסט", "Text file");
        public static string SaveFileTitle => T("שמירת קובץ", "Save file");

        // ── Local files ──
        public static string FileNotFound => T("הקובץ לא נמצא", "File not found");
        public static string NoFreeHtmlPageOrigin => T("יותר מדי תיקיות של דפי HTML פתוחות כעת. סגור חלק מהן ונסה שוב", "Too many HTML page folders are open right now. Close some of them and try again");
        public static string FileTypeNotSupported => T("סוג קובץ זה אינו נתמך", "This file type is not supported");
        public static string NotAWordXmlFile => T("קובץ ה-XML הזה אינו מסמך Word", "This XML file is not a Word document");
        public static string CannotConvertFile => T("לא ניתן להמיר את הקובץ", "The file could not be converted");
        public static string MakeSureWordInstalled => T("ודא ש-Microsoft Word מותקן.", "Make sure Microsoft Word is installed.");

        // ── HebrewBooks ──
        public static string NoLocalFolderConfigured => T("לא הוגדרה תיקיית שמירה", "No save folder is set");

        // ── Closing the app with unsaved PDF edits (AppViewer.CloseAfterPersistenceFlush) ──
        public static string UnsavedPdfQuitQuestion => T("\u05d9\u05e9 \u05e9\u05d9\u05e0\u05d5\u05d9\u05d9\u05dd \u05e9\u05dc\u05d0 \u05e0\u05e9\u05de\u05e8\u05d5 \u05d1\u05e7\u05d5\u05d1\u05e5 PDF. \u05dc\u05e1\u05d2\u05d5\u05e8 \u05e7\u05d1\u05d5\u05e2 \u05d5\u05dc\u05d0\u05d1\u05d3 \u05d0\u05d5\u05ea\u05dd?",
            "There are unsaved changes in a PDF. Close anyway and lose them?");

        // ── Word export / paste ──
        public static string BusyPaste => T("פעולת הדבקה אחרת מתבצעת כעת.", "Another paste is in progress.");
        public static string BusyExport => T("פעולת ייצוא אחרת מתבצעת כעת.", "Another export is in progress.");
        public static string WordBusy => T("וורד עסוק כעת ואינו מגיב. סגור תיבת דו-שיח פתוחה ונסה שוב.",
            "Word is busy and not responding. Close any open dialog and try again.");
        public static string WordConnectionLost => T("החיבור לוורד אבד. נסה שוב.", "The connection to Word was lost. Try again.");
    }
}
