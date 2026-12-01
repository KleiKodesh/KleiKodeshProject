using KitveiHakodesh.Core.LocalFiles.ToratEmet;

namespace KitveiHakodesh.Core.FastDocView;

/// <summary>
/// Where a Torat Emet cross-book reference leads ("{דברים ו-ז}" -> the book titled "דברים"): the book of the same Torat Emet install as the
/// book the link is in, looked up in the built-in title table (ToratEmetNames, from the program's own BooksConfig.txt) - instant, no file is
/// read and nothing is kept. As the program's exported pages link them: the book itself, never its combined view ("דברים" -> a05_Deuteronomy,
/// not z_Interleave). The file must exist (an install may lack a book).
/// </summary>
public static class ToratEmetLinkTargets
{
    /// <summary>The file of the book named <paramref name="bookName"/> in the install of <paramref name="fromFile"/>; null when there is none.</summary>
    public static string? Find(string fromFile, string bookName) =>
        ToratEmetNames.BookPathByTitle(fromFile, bookName) is { } path && File.Exists(path) ? path : null;

    /// <summary>The book with this UniqueId ("#torat-emet-id:&lt;UniqueId&gt;/&lt;anchor&gt;" links) in the install of <paramref name="fromFile"/>; null when there is none.</summary>
    public static string? FindById(string fromFile, int uniqueId) => ToratEmetInstallResources.BookPathByUniqueId(fromFile, uniqueId);
}
