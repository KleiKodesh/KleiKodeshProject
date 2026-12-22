using System.Text.Json;
using System.Text.Json.Nodes;
using KitveiHakodesh.Core.SemanticSearch;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Semantic pack location (--semantic-pack-selftest): which library kind a seforim.db is (Otzaria / Pardes / Zayit),
/// Pardes packs beside the library (tandem) or in our folder (standalone) and whose they are, Otzaria vector sets
/// (whose they are, of which model, refused when Otzaria's) and the bundled Otzaria catalog. Fake folders only, under
/// the test's own output folder; no network, no model run. Returns the failure count.
/// </summary>
internal static class SemanticPackCheck
{
    private static int _failures;

    private static void Check(bool ok, string name)
    {
        if (ok) Console.WriteLine("  PASS " + name);
        else { _failures++; Console.Error.WriteLine("  FAIL " + name); }
    }

    public static int Run()
    {
        _failures = 0;
        string root = Path.Combine(AppContext.BaseDirectory, "semantic-pack-selftest");
        if (Directory.Exists(root)) Directory.Delete(root, true);
        Directory.CreateDirectory(root);
        try
        {
            Console.WriteLine("== Library kinds");
            Kinds(root);
            Console.WriteLine("== Pardes packs (tandem / standalone)");
            Pardes(root);
            Console.WriteLine("== Otzaria vector sets");
            Otzaria(root);
            Console.WriteLine("== Otzaria catalog");
            Catalog(root);
            Console.WriteLine("== Install from a folder (Otzaria mirror)");
            FolderInstall(root);
        }
        finally { try { Directory.Delete(root, true); } catch (IOException) { } }
        Console.WriteLine(_failures == 0 ? "SEMANTIC-PACK: PASS" : $"SEMANTIC-PACK: FAIL ({_failures})");
        return _failures;
    }

    private static string Db(string dir, string? release = null)
    {
        Directory.CreateDirectory(dir);
        if (release != null) File.WriteAllText(Path.Combine(dir, "release_info.txt"), release);
        return Path.Combine(dir, "seforim.db");
    }

    /// <summary>Writes Otzaria's library version stamp into the library file.</summary>
    private static string OtzariaVersioned(string db)
    {
        using var c = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={db};Pooling=False");
        c.Open();
        using var cmd = c.CreateCommand();
        cmd.CommandText = "CREATE TABLE schema_meta(key TEXT PRIMARY KEY, value TEXT); INSERT INTO schema_meta VALUES('db_version', '12')";
        cmd.ExecuteNonQuery();
        return db;
    }

    private static void Kinds(string root)
    {
        // Otzaria by its library (db_version), wherever the user keeps it; a folder that is only named otzaria is not Otzaria's.
        string moved = OtzariaVersioned(Db(Path.Combine(root, "my library")));
        Check(SemanticSearchLibrary.LibraryKind(moved) == "otzaria", "an Otzaria library in a folder of the user's = otzaria");
        // A library in Zayit's / Pardes's own folder is theirs, also with a version stamp and no release stamp.
        string zayitNoStamp = OtzariaVersioned(Db(Path.Combine(root, "io.github.kdroidfilter.seforimapp", "databases")));
        Check(SemanticSearchLibrary.LibraryKind(zayitNoStamp) == "zayit" && !SemanticSearchLibrary.IsOtzariaLibrary(zayitNoStamp),
            "Zayit's folder, version stamp, no release stamp = zayit, not Otzaria's");
        string pardesNoStamp = OtzariaVersioned(Db(Path.Combine(root, "io.github.efrul.pardes")));
        Check(SemanticSearchLibrary.LibraryKind(pardesNoStamp) == "pardes" && !SemanticSearchLibrary.IsOtzariaLibrary(pardesNoStamp),
            "Pardes's folder, version stamp, no release stamp = pardes, not Otzaria's");
        Check(SemanticSearchLibrary.LibraryKind("") == "other" && !SemanticSearchLibrary.IsOtzariaLibrary(""), "no library = other");
        Check(SemanticSearchLibrary.LibraryKind(Db(Path.Combine(root, "otzaria", "zayit-copy"), "v3-20261012193827")) == "zayit",
            "a Zayit library in a folder named otzaria = zayit");
        Check(SemanticSearchLibrary.LibraryKind(Path.Combine(root, "otzaria", "books", "seforim.db")) == "otzaria",
            "an otzaria folder, no release stamp = otzaria (an older Otzaria library)");
        Check(SemanticSearchLibrary.LibraryKind(Path.Combine(root, "io.github.efrul.pardes", "seforim.db")) == "pardes", "pardes path");
        Check(SemanticSearchLibrary.LibraryKind(Path.Combine(root, "io.github.kdroidfilter.seforimapp", "databases", "seforim.db")) == "zayit", "zayit path");
        Check(SemanticSearchLibrary.LibraryKind(Db(Path.Combine(root, "kind-release"), "v3-20261012193827")) == "zayit",
            "a SeforimLibrary release elsewhere = zayit (searched with the Pardes pack)");
        Check(SemanticSearchLibrary.LibraryKind(Db(Path.Combine(root, "kind-plain"))) == "other", "no release = other");
    }

    private static void Pardes(string root)
    {
        Check(SemanticPackLocation.LibraryKey("v3-20261012193827") == "20261012193827", "library key");
        Check(SemanticPackLocation.SameLibrary("v3-20261012193827", "20261012193827"), "same library");
        Check(!SemanticPackLocation.SameLibrary("", ""), "empty is no library");

        string marked = Path.Combine(root, "m1");
        Directory.CreateDirectory(marked);
        File.WriteAllText(Path.Combine(marked, SemanticPackLocation.InstalledByAppMarkName), "");
        Check(SemanticPackLocation.IsInstalledByApp(marked), "our mark = ours");
        string pardesOwn = Path.Combine(root, "m2");
        Directory.CreateDirectory(pardesOwn);
        File.WriteAllText(Path.Combine(pardesOwn, SemanticPackLocation.PackInfoName), """{"pack":3,"model":"x"}""");
        Check(!SemanticPackLocation.IsInstalledByApp(pardesOwn), "pack info with model = Pardes's");
        string oldOurs = Path.Combine(root, "m3");
        Directory.CreateDirectory(oldOurs);
        File.WriteAllText(Path.Combine(oldOurs, SemanticPackLocation.PackInfoName), """{"pack":3}""");
        Check(SemanticPackLocation.IsInstalledByApp(oldOurs), "pack info without model = ours (before the mark)");

        // Tandem: Pardes's pack beside its library is used in place and is not ours.
        string lib = Path.Combine(root, "pardes-lib");
        string db = Db(lib, "v3-20261012193827");
        string model = Path.Combine(lib, SemanticPackLocation.ModelDirName);
        Directory.CreateDirectory(model);
        Directory.CreateDirectory(Path.Combine(lib, SemanticPackLocation.IndexDirName));
        File.WriteAllText(Path.Combine(model, SemanticPackLocation.PackInfoName), """{"pack":3,"model":"x"}""");
        File.WriteAllText(Path.Combine(model, SemanticQueryModel.ManifestFileName), "{}");
        Check(SemanticPackLocation.HoldsAnotherAppsPack(lib), "Pardes's pack beside the library is another app's");
        string empty = Path.Combine(root, "app-empty");
        Directory.CreateDirectory(empty);
        var s = SemanticPackLocation.Find(db, empty);
        Check(s.Installed && s.Source == "library" && s.IndexDir == Path.Combine(lib, SemanticPackLocation.IndexDirName) && !s.InstalledByApp,
            "tandem: the pack beside the library is found in place, not ours");
        Check(!s.Fits && s.Problem != null, "a broken pack is reported, not used");

        // Standalone: nothing beside the library -> nothing installed; our folder is where it goes.
        string bare = Path.Combine(root, "bare-lib");
        var none = SemanticPackLocation.Find(Db(bare, "v3-20261012193827"), empty);
        Check(!none.Installed && none.DbLibrary == "v3-20261012193827", "standalone: no pack yet, library release read");
        Check(!SemanticPackLocation.HoldsAnotherAppsPack(bare), "empty library folder holds no other app's pack");
    }

    private static void Otzaria(string root)
    {
        string books = Path.Combine(root, "otzaria", "books");
        string db = Db(books);
        Check(OtzariaSemanticPack.IsOurs(db) && OtzariaSemanticPack.InstalledVectors(db) == (0, null), "no set: ours to install");
        var st = OtzariaSemanticPack.Status(db);
        Check(!st.Installed && st.ProblemCode == null && st.Kind == OtzariaSemanticPack.Kind, "no set: not installed, no problem");

        string vectors = OtzariaSemanticPack.VectorsDir(db);
        Directory.CreateDirectory(vectors);
        void WriteSet(JsonNode modelIdentity, int version)
        {
            File.WriteAllText(Path.Combine(vectors, "set.json"), new JsonObject
            {
                ["library_version"] = version,
                ["identity"] = new JsonObject { ["model"] = modelIdentity },
            }.ToJsonString());
            File.WriteAllText(Path.Combine(vectors, "CURRENT"), """{"set":"set.json"}""");
        }

        // A set of a model this app does not know: Otzaria's, reported, never replaced.
        WriteSet(new JsonObject { ["name"] = "unknown-model" }, 12);
        Check(OtzariaSemanticPack.HoldsAnotherAppsSet(db), "unknown model = another app's set");
        Check(!OtzariaSemanticPack.IsOurs(db), "Otzaria's set is not ours");
        bool refused = false;
        try { OtzariaSemanticPack.RefuseAnotherAppsSet(db); } catch (InvalidOperationException) { refused = true; }
        Check(refused, "install over Otzaria's set is refused");
        Check(OtzariaSemanticPack.Status(db).ProblemCode == OtzariaSemanticPack.OtherModelCode, "status code: other model");

        // A Meivin set Otzaria installed: its own model is the one wanted (Otzaria updates it).
        WriteSet(JsonNode.Parse(OtzariaSemanticModel.Meivin.IdentityJson)!, 12);
        var (version, of) = OtzariaSemanticPack.InstalledVectors(db);
        Check(version == 12 && of == OtzariaSemanticModel.Meivin, "Meivin set recognised");
        Check(!OtzariaSemanticPack.HoldsAnotherAppsSet(db), "a known model's set is not another app's");
        Check(OtzariaSemanticPack.WantedModels(db) is [var w] && w == OtzariaSemanticModel.Meivin, "Otzaria's set: its own model wanted");

        // The same set marked as installed by this app: ours, and the catalog's model is wanted (model switch).
        File.WriteAllText(Path.Combine(vectors, OtzariaSemanticPack.OwnerMarkName), OtzariaSemanticPack.SetStamp(db));
        Check(OtzariaSemanticPack.IsOurs(db), "our mark matching CURRENT = ours");
        Check(OtzariaSemanticPack.WantedModels(db) is [var p] && p == OtzariaSemanticModel.Preferred, "ours: the catalog's model wanted");
        // Otzaria then installs its own set (new CURRENT): no longer ours.
        File.WriteAllText(Path.Combine(vectors, "CURRENT"), """{"set":"set.json","by":"otzaria"}""");
        Check(!OtzariaSemanticPack.IsOurs(db), "a new CURRENT by Otzaria = Otzaria's again");
    }

    private static void Catalog(string root)
    {
        var c = OtzariaSemanticCatalog.Parse(OtzariaSemanticCatalog.Bundled);
        Check(c.Revision >= 1 && c.Profiles.Count > 0, "bundled catalog parses");
        Check(c.Recommended == null || c.Preferred != null, "recommended profile exists");
        Check(c.Profiles.Values.Any(p => OtzariaSemanticModel.FromCatalog(p).Runnable), "a bundled profile is runnable");
        Check(OtzariaSemanticModel.Preferred.Runnable, "the preferred model is runnable");
        static bool Rejects(string json)
        {
            try { OtzariaSemanticCatalog.Parse(json); return false; }
            catch (Exception e) when (e is FormatException or JsonException or InvalidOperationException or KeyNotFoundException) { return true; }
        }
        var bad = JsonNode.Parse(OtzariaSemanticCatalog.Bundled)!.AsObject();
        bad["schemaVersion"] = 2;
        Check(Rejects(bad.ToJsonString()), "schema version 2 rejected");
        var unknownRec = JsonNode.Parse(OtzariaSemanticCatalog.Bundled)!.AsObject();
        unknownRec["recommended"] = "no-such-profile";
        Check(Rejects(unknownRec.ToJsonString()), "unknown recommended profile rejected");

        // Model switching: a profile whose text recipe this app does not know is refused (needs an app update).
        var unknownRecipe = JsonNode.Parse(OtzariaSemanticCatalog.Bundled)!.AsObject();
        var profile = unknownRecipe["profiles"]!.AsArray()[0]!.AsObject();
        var identity = JsonNode.Parse(profile["identityJson"]!.GetValue<string>())!.AsObject();
        identity["chunking_identity"] = 1;
        profile["identityJson"] = identity.ToJsonString();
        Check(Rejects(unknownRecipe.ToJsonString()), "unknown chunking recipe rejected");
        var known = c.Profiles.Values.First();
        var newer = known with { Id = known.Id + "-selftest-newer", TextVersion = 9 };
        Check(!OtzariaSemanticModel.FromCatalog(newer).Runnable, "unknown text version = not runnable (app update)");
        Check(OtzariaSemanticModel.RecommendedNeedingUpdate(c) == null, "bundled catalog: recommended model runnable, no update asked");
        // The catalog recommends a model this app cannot run: search stays on the runnable model, the tab asks for an app update.
        var ahead = new OtzariaSemanticCatalog.Catalog(c.Revision + 1, newer.Id, c.ReplaceLegacySelection,
            new Dictionary<string, OtzariaSemanticCatalog.Profile>(c.Profiles) { [newer.Id] = newer }, c.RawJson);
        Check(OtzariaSemanticModel.RecommendedNeedingUpdate(ahead) == OtzariaSemanticModel.FromCatalog(newer), "unrunnable recommended model detected");
        string aheadDb = Db(Path.Combine(root, "otzaria-ahead", "books"));
        var noSet = OtzariaSemanticPack.Status(aheadDb, ahead);
        Check(!noSet.Installed && noSet.ProblemCode == null, "no set: not installed is the reason, no app-update notice over it");
        // A runnable Meivin set and its model in place: search works, and the notice is shown beside it.
        string vectors = OtzariaSemanticPack.VectorsDir(aheadDb);
        Directory.CreateDirectory(vectors);
        File.WriteAllText(Path.Combine(vectors, "set.json"), new JsonObject
        {
            ["library_version"] = 12,
            ["identity"] = new JsonObject { ["model"] = JsonNode.Parse(OtzariaSemanticModel.Meivin.IdentityJson) },
        }.ToJsonString());
        File.WriteAllText(Path.Combine(vectors, "CURRENT"), """{"set":"set.json"}""");
        string modelDir = OtzariaSemanticPack.ModelDir(aheadDb, OtzariaSemanticModel.Meivin);
        Directory.CreateDirectory(modelDir);
        foreach (var f in new[] { OtzariaSemanticModel.Meivin.GraphFileName, "tokenizer.json", "model.json" })
            File.WriteAllText(Path.Combine(modelDir, f), "");
        var plain = OtzariaSemanticPack.Status(aheadDb, c);
        Check(plain.Installed && plain.Fits && plain.ProblemCode == null, "Meivin set in place, bundled catalog: searches, no problem");
        var notice = OtzariaSemanticPack.Status(aheadDb, ahead);
        Check(notice.ProblemCode == OtzariaSemanticPack.NeedsAppUpdateCode && notice.Installed && notice.Fits
              && notice.ModelId == OtzariaSemanticModel.Meivin.FamilyId,
            "recommended model not runnable: app-update notice, Meivin still searches");
        Check(OtzariaSemanticModel.FromCatalog(known) == OtzariaSemanticModel.FromCatalog(known), "one model object per profile id");
    }

    /// <summary>Install from a mirror folder (SemanticFolderInstall): the guards before the engine (no mirror, not an
    /// Otzaria library, a tandem target), then the engine's check-only and install on a stand-in mirror that lists
    /// nothing: a clear error code, nothing written.</summary>
    private static void FolderInstall(string root)
    {
        string db = OtzariaVersioned(Db(Path.Combine(root, "folder", "otzaria-lib", "books")));
        string target = Path.Combine(root, "folder", "app", SemanticFolderInstall.FolderName);
        string empty = Path.Combine(root, "folder", "not-a-mirror");
        Directory.CreateDirectory(empty);
        var p = SemanticFolderInstall.Check(db, empty, target);
        Check(!p.Ok && p.ErrorCode == "noMirror", "a folder without otzaria-mirror-api.json -> noMirror (" + p.ErrorCode + ")");

        string mirror = Path.Combine(root, "folder", "mirror");
        Directory.CreateDirectory(mirror);
        File.WriteAllText(Path.Combine(mirror, SemanticFolderInstall.MirrorIndexName),
            """{"formatVersion":1,"repositories":{},"files":{}}""");
        string pardes = Db(Path.Combine(root, "folder", "io.github.efrul.pardes"));
        p = SemanticFolderInstall.Check(pardes, mirror, target);
        Check(!p.Ok && p.ErrorCode == "notOtzariaLibrary", "a Pardes library -> notOtzariaLibrary (" + p.ErrorCode + ")");
        p = SemanticFolderInstall.Check("", mirror, target);
        Check(!p.Ok && p.ErrorCode == "noLibrary", "no library -> noLibrary (" + p.ErrorCode + ")");

        // Never into Otzaria's own vectors folder, nor into the mirror itself.
        p = SemanticFolderInstall.Check(db, mirror, OtzariaSemanticPack.VectorsDir(db));
        Check(!p.Ok && p.ErrorCode == "tandem", "target = Otzaria's vectors folder -> tandem (" + p.ErrorCode + ")");
        p = SemanticFolderInstall.Check(db, mirror, mirror);
        Check(!p.Ok && p.ErrorCode == "tandem", "target = the mirror folder -> tandem (" + p.ErrorCode + ")");
        Check(!Directory.Exists(OtzariaSemanticPack.VectorsDir(db)), "nothing written into Otzaria's folder");

        // The engine on a mirror that lists nothing: a plan error (never the network), no exception, nothing written.
        p = SemanticFolderInstall.Check(db, mirror, target);
        Console.WriteLine($"    engine check: ok={p.Ok} code={p.ErrorCode} error={p.Error}");
        Check(!p.Ok && p.ErrorCode != null, "an empty mirror -> the check fails with a code");
        Check(!Directory.Exists(target), "check only: nothing written");
        var phases = new List<SemanticPackProgress>();
        SemanticFolderInstall.Install(db, mirror, phases.Add, CancellationToken.None, target);
        var last = phases[^1];
        Console.WriteLine($"    engine install: {string.Join(" > ", phases.Select(x => x.Phase).Distinct())} code={last.ErrorCode} error={last.Error}");
        Check(last.Phase == "failed" && last.ErrorCode != null, "an empty mirror -> the install fails with a code");
        using var stop = new CancellationTokenSource();
        stop.Cancel();
        phases.Clear();
        SemanticFolderInstall.Install(db, mirror, phases.Add, stop.Token, target);
        Check(phases[^1].Phase is "cancelled" or "failed", "a cancelled install ends (" + phases[^1].Phase + ")");
    }
}
