using System.Text.Json;
using System.Text.Json.Nodes;
using KitveiHakodesh.Core.SemanticSearch;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Catalog parity (--semantic-catalog-parity [cases.json]): the shared Otzaria catalog cases (golden/semantic-catalog-
/// parity-cases.json; the engine's semantic/fixtures/catalog-parity/cases.json until engine 3b4b27e removed its old semantic
/// code, its expectations from the Dart reader's catalog_parity_test.dart, kept on the engine's branch old-semantic) read by
/// the app's <see cref="OtzariaSemanticCatalog.Parse"/>: the same profiles and files for a good catalog, a refusal for a
/// broken one. Also: the case file's Otzaria catalog is the one the app bundles.
/// Returns the failure count.
/// </summary>
internal static class SemanticCatalogParityCheck
{
    public const string DefaultCases = "KitveiHakodesh/CSharpBackend/KitveiHakodeshService.Tests/golden/semantic-catalog-parity-cases.json";

    public static int Run(string path)
    {
        int failures = 0, good = 0, refused = 0;
        var doc = JsonNode.Parse(File.ReadAllText(path))!.AsObject();
        if (doc["bundled"]!.GetValue<string>().ReplaceLineEndings("\n").Trim() != OtzariaSemanticCatalog.Bundled.ReplaceLineEndings("\n").Trim())
        {
            failures++;
            Console.Error.WriteLine("  FAIL the cases' Otzaria catalog is not the one the app bundles");
        }
        foreach (var k in doc["cases"]!.AsArray())
        {
            string name = k!["name"]!.GetValue<string>();
            JsonNode? got;
            try { got = Summary(OtzariaSemanticCatalog.Parse(k["catalog"]!.GetValue<string>())); good++; }
            // As Dart's read(), which catches only FormatException: JsonException is C#'s bad-JSON FormatException; any other
            // exception is a crash where Otzaria would refuse, so it fails the check instead of passing as a refusal.
            catch (Exception e) when (e is FormatException or JsonException) { got = JsonValue.Create("reject"); refused++; }
            bool ok = JsonNode.DeepEquals(got, k["expect"]);
            if (ok) Console.WriteLine("  PASS " + name);
            else
            {
                failures++;
                Console.Error.WriteLine($"  FAIL {name}\n    C#:   {got?.ToJsonString()}\n    Dart: {k["expect"]?.ToJsonString()}");
            }
        }
        if (good < 4 || refused < 10) { failures++; Console.Error.WriteLine($"  FAIL too few cases: {good} good, {refused} refused"); }
        Console.WriteLine($"catalog parity: {good} good, {refused} refused, {failures} failures");
        return failures;
    }

    private static JsonObject Summary(OtzariaSemanticCatalog.Catalog c)
    {
        static JsonObject FileNode((string Name, long Size, string Sha256) f) => new() { ["name"] = f.Name, ["size"] = f.Size, ["sha256"] = f.Sha256 };
        var profiles = new JsonArray();
        foreach (var p in c.Profiles.Values.OrderBy(p => p.Id, StringComparer.Ordinal))
        {
            var files = new JsonArray();
            foreach (var f in p.Files) files.Add(FileNode(f));
            profiles.Add(new JsonObject
            {
                ["id"] = p.Id,
                ["label"] = p.Label,
                ["familyId"] = p.FamilyId,
                ["vectorsTagPrefix"] = p.VectorsTagPrefix,
                ["baseUrl"] = p.BaseUrl.TrimEnd('/'),
                ["normalizationVersion"] = p.NormalizationVersion,
                ["textVersion"] = p.TextVersion,
                ["files"] = files,
            });
        }
        return new JsonObject
        {
            ["revision"] = c.Revision,
            ["recommended"] = c.Recommended,
            ["replaceLegacySelection"] = c.ReplaceLegacySelection,
            ["profiles"] = profiles,
        };
    }
}
