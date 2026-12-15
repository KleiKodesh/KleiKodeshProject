namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// One of Otzaria's query models this app searches with, and how its vectors are published. Otzaria keeps one vector
/// set at a time, of the model it uses; the set's identity tells which of <see cref="All"/> that is.
/// </summary>
public sealed class OtzariaSemanticModel
{
    public required string Name { get; init; }
    /// <summary>model.json: the identity the model's vectors are built with; an install refuses a release of another.</summary>
    public required string IdentityJson { get; init; }
    /// <summary>The manifest identity of the model's vectors; its first 8 hex digits are in the file names.</summary>
    public required string IdentityDigest { get; init; }
    public required string FamilyId { get; init; }
    public required string VectorsTagPrefix { get; init; }
    /// <summary>The model's folder beside seforim.db, as Otzaria names it.</summary>
    public required string FolderName { get; init; }
    public required string GraphFileName { get; init; }
    public required string BaseUrl { get; init; }
    /// <summary>The model release Otzaria installs (name, size, sha256).</summary>
    public required (string Name, long Size, string Sha256)[] Files { get; init; }

    public static readonly OtzariaSemanticModel Meivin = new()
    {
        Name = "Meivin",
        FamilyId = "otzaria/Meivin-Embed-QA491-native256",
        IdentityDigest = "a31f76271e9979e11f72685b9ced3287a6ddb2013f3c666f090ea71802d692cc",
        VectorsTagPrefix = "vectors-qa491-windows-",
        FolderName = "meivin-qa491-onnx",
        GraphFileName = "query.int8.onnx",
        BaseUrl = "https://github.com/Otzaria/otzaria-semantic-search/releases/download/model-meivin-qa491-int8-v1/",
        Files =
        [
            ("query.int8.onnx", 42625431, "82b87180616cee55357b90858f327f4d98b86b2e5589f6771d50b788ad383597"),
            ("tokenizer.json", 2191362, "0664287976ecb078bdfd8f5e5515dc87d8cb7f985a79a481aa1cdf7a7321c0e9"),
            ("model.json", 634, "58227b5df294a2c20a706482de5d431875941f22ee5007cf20ddc84536801fad"),
            ("LICENSE", 3992, "92267258dabd9077849cc5ab63a5b0b0b3ca9849e1112fd0d13d9691df7e0739"),
        ],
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

    /// <summary>Otzaria's newer model (its model catalog, profile daas-p256-e4l8-v2).</summary>
    public static readonly OtzariaSemanticModel Daas = new()
    {
        Name = "Daas",
        FamilyId = "otzaria/Daas-P256-v1",
        IdentityDigest = "bda2b58a580d1122ce519806aaf63b225ee907fc56fe4bb482321d7c71a898a8",
        VectorsTagPrefix = "vectors-daas-p256-windows-",
        FolderName = "semantic-catalog-daas-p256-e4l8-v2",
        GraphFileName = "model.onnx",
        BaseUrl = "https://github.com/Otzaria/otzaria-semantic-search/releases/download/model-daas-p256-e4l8-v2/",
        Files =
        [
            ("model.onnx", 146849632, "6eefb91b4a9f3f001a9e0ddeac021b03f6f12e26e559513711a8d8ff310797cf"),
            ("tokenizer.json", 3511582, "ad4573ad3076ecb58509d044a79578d05fa695f7ef32fcb287327e3586bff94b"),
            ("model.json", 618, "75c718d582312bd8b2397be50557e4fc5d2676eff6a63b0b51f39f3ac2fe9cb6"),
            ("LICENSE", 11558, "1eb85fc97224598dad1852b5d6483bbcf0aa8608790dcc657a5a2a761ae9c8c6"),
            ("NOTICE.md", 1386, "29cd003e76a3f270c0f2f42c91a5c812ba3458a61b54ae71a67f747ede5917fe"),
        ],
        IdentityJson = """
{
  "family_id": "otzaria/Daas-P256-v1",
  "tokenizer_checksum": "ad4573ad3076ecb58509d044a79578d05fa695f7ef32fcb287327e3586bff94b",
  "embedding_dim": 256,
  "pooling": "in-graph",
  "max_tokens": 512,
  "query_max_tokens": 128,
  "embedding_text_version": 3,
  "normalization_version": 4,
  "chunking_identity": 5649720201833056504,
  "query_packages": [
    {
      "checksum": "01fe459ce37d169522ac1d0eeee5f17b4e8c8fa199cf671607fa4730e58ba4a3",
      "quantization": "int8"
    },
    {
      "checksum": "42ef8fd6b4c75d5fae2831c7b685113809f660d33aba8be1326e0ed674864842",
      "quantization": "fp32"
    }
  ]
}
""",
    };

    /// <summary>In the order a fresh install prefers them: Meivin's download is the smaller one.</summary>
    public static readonly OtzariaSemanticModel[] All = [Meivin, Daas];
}
