namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// One of Otzaria's query models this app searches with. Otzaria keeps one vector
/// set at a time, of the model it uses; the set's identity tells which of <see cref="All"/> that is.
/// </summary>
public sealed class OtzariaSemanticModel
{
    public required string Name { get; init; }
    /// <summary>model.json: the identity the model's vectors are built with.</summary>
    public required string IdentityJson { get; init; }
    public required string FamilyId { get; init; }
    /// <summary>The model's folder beside seforim.db, as Otzaria names it.</summary>
    public required string FolderName { get; init; }
    public required string GraphFileName { get; init; }

    public static readonly OtzariaSemanticModel Meivin = new()
    {
        Name = "Meivin",
        FamilyId = "otzaria/Meivin-Embed-QA491-native256",
        FolderName = "meivin-qa491-onnx",
        GraphFileName = "query.int8.onnx",
        IdentityJson = """
{
  "family_id": "otzaria/Meivin-Embed-QA491-native256",
  "tokenizer_checksum": "0664287976ecb078bdfd8f5e5515dc87d8cb7f985a79a481aa1cdf7a7321c0e9",
  "embedding_dim": 256,
  "pooling": "in-graph",
  "max_tokens": 256,
  "query_max_tokens": 128,
  "embedding_text_version": 2,
  "normalization_version": 1,
  "chunking_identity": 320260894818558297,
  "query_packages": [
    {
      "checksum": "e90a67be02c077990c7bc2a6485f6872769ac2a71eb9779d25ceb1fcd97ac9b3",
      "quantization": "int8"
    },
    {
      "checksum": "5f80c47d3310a21fcc0c2f541fbb5732ba254555ef45afc2712cab63c8a33059",
      "quantization": "fp32"
    }
  ]
}
""",
    };

    /// <summary>The catalog profile this model comes from; null for Meivin, built in.</summary>
    public string? CatalogId { get; init; }
    /// <summary>False when this app's query code cannot run the model's text recipe: it needs an app update.</summary>
    public bool Runnable { get; init; } = true;

    private static readonly Dictionary<string, OtzariaSemanticModel> FromCatalogById = new(StringComparer.Ordinal);

    /// <summary>A catalog profile as a model (one object per profile id, so models compare by reference).</summary>
    public static OtzariaSemanticModel FromCatalog(OtzariaSemanticCatalog.Profile p)
    {
        lock (FromCatalogById)
        {
            if (FromCatalogById.TryGetValue(p.Id, out var known)) return known;
            var m = new OtzariaSemanticModel
            {
                Name = p.Label, CatalogId = p.Id, FamilyId = p.FamilyId,
                FolderName = OtzariaSemanticCatalog.FolderPrefix + p.Id, GraphFileName = p.Graph.Name, IdentityJson = p.IdentityJson,
                Runnable = p.TextVersion is >= 1 and <= 3 && p.NormalizationVersion is 1 or 2 or 4,
            };
            FromCatalogById[p.Id] = m;
            return m;
        }
    }

    /// <summary>Otzaria's Daas model (catalog profile daas-p256-e4l8-v2, in the bundled catalog).</summary>
    public static OtzariaSemanticModel Daas => FromCatalog(OtzariaSemanticCatalog.Known.First(p => p.Id == "daas-p256-e4l8-v2"));

    /// <summary>Every model a set may be of: Meivin and every catalog profile ever seen.</summary>
    public static OtzariaSemanticModel[] All => [Meivin, .. OtzariaSemanticCatalog.Known.Select(FromCatalog)];
}
