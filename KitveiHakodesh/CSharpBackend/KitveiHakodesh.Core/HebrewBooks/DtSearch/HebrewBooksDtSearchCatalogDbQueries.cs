using System.Text;
using Microsoft.Data.Sqlite;

namespace KitveiHakodesh.Core.HebrewBooks.DtSearch;

/// <summary>
/// Reads the folder of HebrewBooks PDFs from the catalog of the library hbsearch serves: &lt;root&gt;\App\Katalog.db (Y-PLONI's,
/// read-only to us; hbsearch itself may be writing it). A PDF is &lt;root&gt;\Books\&lt;Folder&gt;\&lt;FileID&gt;.pdf.
/// </summary>
internal static class HebrewBooksDtSearchCatalogDbQueries
{
    public const string CatalogRelativePath = "App\\Katalog.db";

    // Batched: one query per stream batch, bound as numbered parameters.
    private const string FoldersOfFileIdsSqlHead = "SELECT FileID, Folder FROM Katalog WHERE FileID IN (";

    /// <summary>FileID -> Folder ("" when the row has none) for the ids found in the catalog.</summary>
    public static Dictionary<long, string> FoldersOf(string dataRoot, IReadOnlyCollection<long> fileIds)
    {
        var folders = new Dictionary<long, string>();
        if (fileIds.Count == 0) return folders;
        string db = Path.Combine(dataRoot, CatalogRelativePath);
        var connectionString = new SqliteConnectionStringBuilder
        {
            DataSource = db, Mode = SqliteOpenMode.ReadOnly, Pooling = false, DefaultTimeout = 5,
        }.ConnectionString;
        using var connection = new SqliteConnection(connectionString);
        connection.Open();
        using var command = connection.CreateCommand();
        var sql = new StringBuilder(FoldersOfFileIdsSqlHead);
        int i = 0;
        foreach (long id in fileIds)
        {
            if (i > 0) sql.Append(',');
            string name = "@p" + i.ToString(System.Globalization.CultureInfo.InvariantCulture);
            sql.Append(name);
            command.Parameters.AddWithValue(name, id);
            i++;
        }
        sql.Append(')');
        command.CommandText = sql.ToString();
        using var reader = command.ExecuteReader();
        while (reader.Read())
            folders[reader.GetInt64(0)] = reader.IsDBNull(1) ? "" : reader.GetString(1);
        return folders;
    }
}
