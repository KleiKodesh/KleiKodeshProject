using KitveiHakodesh.Core.SeforimDb;
using Microsoft.Data.Sqlite;

namespace KitveiHakodeshService.Tests;

/// <summary>A category row as the old whole-catalog read returned it (test-local baseline).</summary>
internal sealed class CategoryRow
{
    public int Id { get; set; }
    public int? ParentId { get; set; }
    public string Title { get; set; } = "";
    public int Level { get; set; }
}

/// <summary>A book row as the old whole-catalog read returned it (test-local baseline).</summary>
internal sealed class BookRow
{
    public int Id { get; set; }
    public int CategoryId { get; set; }
    public string Title { get; set; } = "";
    public int? HasTeamim { get; set; }
    public string? Authors { get; set; }
    public int TreeOrder { get; set; }
}

/// <summary>
/// The whole catalog in memory, for the parity checks' OLD-side baselines only. Core no longer
/// has this read (the app loads the catalog per folder); the SQL here is the deleted
/// GetAllCategories / GetAllBooks, and the tree order is Core's one computation.
/// </summary>
internal static class TestCatalog
{
    private const string CategoriesWithOrderSql =
        "SELECT id, parentId, title, level FROM category ORDER BY level, CASE WHEN orderIndex < 0 THEN 1 ELSE 0 END, orderIndex";
    private const string CategoriesSql = "SELECT id, parentId, title, level FROM category ORDER BY level";
    private const string BooksSql = @"
        SELECT b.id, b.categoryId, b.title, b.hasTeamim, group_concat(a.name, ', ') AS authors
        FROM book b
        LEFT JOIN book_author ba ON ba.bookId = b.id
        LEFT JOIN author a ON a.id = ba.authorId
        GROUP BY b.id
        ORDER BY b.orderIndex";

    private static SqliteConnection Open(SeforimDbQueries db)
    {
        var conn = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = db.DatabasePath ?? throw new InvalidOperationException("no seforim database"),
            Mode = SqliteOpenMode.ReadOnly,
        }.ConnectionString);
        conn.Open();
        return conn;
    }

    public static List<CategoryRow> GetAllCategories(this SeforimDbQueries db)
    {
        var list = new List<CategoryRow>();
        using var conn = Open(db);
        using var cmd = conn.CreateCommand();
        cmd.CommandText = TreeOrderCheck.ColumnExists(conn, "category", "orderIndex") ? CategoriesWithOrderSql : CategoriesSql;
        using var r = cmd.ExecuteReader();
        while (r.Read())
            list.Add(new CategoryRow
            {
                Id = r.GetInt32(0),
                ParentId = r.IsDBNull(1) ? null : r.GetInt32(1),
                Title = r.IsDBNull(2) ? "" : r.GetString(2),
                Level = r.IsDBNull(3) ? 0 : r.GetInt32(3),
            });
        return list;
    }

    /// <summary>Every book, sorted by tree order (as the old read shipped them).</summary>
    public static List<BookRow> GetAllBooks(this SeforimDbQueries db)
    {
        var list = new List<BookRow>();
        using (var conn = Open(db))
        using (var cmd = conn.CreateCommand())
        {
            cmd.CommandText = BooksSql;
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add(new BookRow
                {
                    Id = r.GetInt32(0),
                    CategoryId = r.IsDBNull(1) ? 0 : r.GetInt32(1),
                    Title = r.IsDBNull(2) ? "" : r.GetString(2),
                    HasTeamim = r.IsDBNull(3) ? null : r.GetInt32(3),
                    Authors = r.IsDBNull(4) ? null : r.GetString(4),
                });
        }
        var treeOrder = TreeOrderOf(db);
        foreach (var row in list)
            row.TreeOrder = treeOrder.TryGetValue(row.Id, out int o) ? o : int.MaxValue;
        return list.OrderBy(b => b.TreeOrder).ToList();
    }

    /// <summary>bookId -> tree order, Core's computation over Core's input rows.</summary>
    public static Dictionary<int, int> TreeOrderOf(SeforimDbQueries db)
    {
        var (categories, books) = db.ReadBookTreeOrderInputs();
        return SeforimDbBookTreeOrder.Compute(categories, books);
    }
}
