using System.Diagnostics;
using global::KitveiHakodesh.Core.LocalFiles;
using global::KitveiHakodesh.Core.UserSpace;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// --removable-drives-selftest --root DIR: user-space folders on drives kept by identity, on SIMULATED volumes (DIR must be an empty
/// scratch folder). A volume's letter-free alias root is a plain folder (vols\A); its "drive letter" is a junction to it (mnt\X), so a
/// letter change is a new junction (mnt\Y) and unplugging is the volume leaving the list. Checks:
///   1. catalog: a folder's files are found under the current mount; after a letter change under the new one, with no re-walk;
///   2. unplugged: hidden (not searched, index closed), not deleted; plugged back: found again;
///   3. a walk cut short by an unplug resumes from its checkpoint on reconnect (writes only the rest);
///   4. two drives that get the same letter one after the other never mix;
///   5. FTS without catalog, and catalog without FTS, each work alone; the FTS follows the letter change and hides while unplugged.
/// The real-volume steps (VHD attach / detach / letter change, FAT32 + NTFS, admin and not) run in CI (see the report).
/// </summary>
internal static class RemovableDriveChecks
{
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    private static List<LocalVolume> _volumes = new();

    private static LocalVolume Volume(string id, uint serial, string label, string alias, string mount) => new()
    {
        Id = id, Serial = serial, Label = label, Format = "FAT32", Type = DriveType.Removable, IsHotPluggable = true,
        AliasRoot = alias.TrimEnd('\\') + "\\", MountRoot = mount.TrimEnd('\\') + "\\",
    };

    private static void Junction(string link, string target)
    {
        if (Directory.Exists(link)) Directory.Delete(link);
        var p = Process.Start(new ProcessStartInfo("cmd.exe", $"/c mklink /J \"{link}\" \"{target}\"") { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true })!;
        p.WaitForExit();
        if (p.ExitCode != 0) throw new InvalidOperationException("mklink /J failed: " + link);
    }

    private static void SetVolumes(LocalVolumeFileIndexes indexes, bool reconnect, params LocalVolume[] volumes)
    {
        _volumes = volumes.ToList();
        indexes.RefreshForTest(reconnect);
        LocalVolumeWatcher.CheckNow();
        indexes.WaitIdle();
    }

    private static LocalVolumeFolder Folder(LocalVolume v, string relative) =>
        new() { VolumeId = v.Id, VolumeSerial = v.Serial, VolumeLabel = v.Label, RelativePath = relative };

    public static int Run(string scratch)
    {
        _failures = 0;
        // the real volumes of this computer: identity read, the system drive marked, the letter-free alias readable
        var real = LocalVolumes.Current();
        foreach (LocalVolume v in real) Console.WriteLine($"  volume {v.MountRoot} {v.Id} serial {v.Serial:X8} {v.Format} {v.Type}{(v.IsHotPluggable ? " hot-pluggable" : "")}{(v.IsSystem ? " (system)" : "")}");
        LocalVolume? system = real.FirstOrDefault(v => v.IsSystem);
        Check(system is not null && system.Id.StartsWith('{'), "real volumes: the system drive is found by its GUID");
        Check(system is not null && Directory.Exists(system.AliasRoot) && Directory.EnumerateFileSystemEntries(system.AliasRoot).Any(), "real volumes: the letter-free alias root is readable");
        Check(system is not null && LocalVolumes.ToAlias(real, system.MountRoot + "Windows") is null, "real volumes: the system drive stays by its letter");
        Check(real.Where(v => v.Type == DriveType.Removable).All(v => v.IsHotPluggable), "real volumes: removable drives read as hot-pluggable");
        foreach (LocalVolume v in real) Console.WriteLine($"  bus check {v.MountRoot}: {(LocalVolumes.IsHotPluggable(v.MountRoot) ? "hot-pluggable" : "fixed")}");
        Check(system is not null && !LocalVolumes.IsHotPluggable(system.MountRoot), "real volumes: the storage bus check reads the system disk as not hot-pluggable");
        Check(real.Where(v => v.Type == DriveType.Removable).All(v => LocalVolumes.IsHotPluggable(v.MountRoot)), "real volumes: the storage bus check reads a removable drive as hot-pluggable");
        Check(system is not null && !system.IsHotPluggable && LocalVolumeFileIndexes.IsCoveredBySharedIndex(system), "real volumes: the system drive is fixed and in the shared index");
        var again = LocalVolumes.Current(real);
        Check(again.Count == real.Count && again.Zip(real).All(p => p.First.Id == p.Second.Id && p.First.IsHotPluggable == p.Second.IsHotPluggable),
            "real volumes: a re-read with the last list keeps each volume's bus answer (no ioctl unless the list changed)");
        Check(system is not null && !LocalFileIndex.IsAssignedButNotReady(system.Letter), "drop letters: the ready system drive is not 'not ready'");
        uint mask = 0;
        foreach (var d in DriveInfo.GetDrives()) mask |= 1u << (char.ToUpperInvariant(d.Name[0]) - 'A');
        char free = Enumerable.Range('D', 23).Select(c => (char)c).FirstOrDefault(c => (mask & (1u << (c - 'A'))) == 0);
        if (free != '\0') Check(!LocalFileIndex.IsAssignedButNotReady(free), $"drop letters: a letter no drive has ({free}:) is gone, so it is dropped");
        string root = Path.GetFullPath(scratch);
        foreach (string sub in new[] { "vols", "mnt", "idx", "fts" })
            if (Directory.Exists(Path.Combine(root, sub)))
            {
                foreach (string link in Directory.Exists(Path.Combine(root, "mnt")) ? Directory.GetDirectories(Path.Combine(root, "mnt")) : [])
                    Directory.Delete(link);
                Directory.Delete(Path.Combine(root, sub), true);
            }
        string aliasA = Path.Combine(root, "vols", "A");
        string aliasB = Path.Combine(root, "vols", "B");
        string mountX = Path.Combine(root, "mnt", "X");
        string mountY = Path.Combine(root, "mnt", "Y");
        Directory.CreateDirectory(Path.Combine(root, "mnt"));
        int alphaFiles = 0;
        for (int d = 0; d < 8; d++)
        {
            string dir = Path.Combine(aliasA, "docs", "part" + d);
            Directory.CreateDirectory(dir);
            for (int f = 0; f < 10; f++) { File.WriteAllText(Path.Combine(dir, $"alphafile{d}{f}.pdf"), "x"); alphaFiles++; }
        }
        Directory.CreateDirectory(Path.Combine(aliasA, "other"));
        File.WriteAllText(Path.Combine(aliasA, "other", "alphaoutside.pdf"), "x");   // not a user-space folder: never crawled
        Directory.CreateDirectory(Path.Combine(aliasA, "notes"));
        File.WriteAllText(Path.Combine(aliasA, "notes", "gammanote.txt"), "a line about the gammaword in the notes");
        Directory.CreateDirectory(Path.Combine(aliasB, "docs"));
        for (int f = 0; f < 5; f++) File.WriteAllText(Path.Combine(aliasB, "docs", $"betafile{f}.pdf"), "x");
        Junction(mountX, aliasA);

        LocalVolume a = Volume("{0a0a0a0a-0000-4000-8000-00000000000a}", 0xA1, "STICK-A", aliasA, mountX);
        LocalVolume b = Volume("{0b0b0b0b-0000-4000-8000-00000000000b}", 0xB2, "STICK-B", aliasB, mountX);
        _volumes = new() { a };
        LocalVolumes.TestVolumes = () => _volumes;
        LocalVolumeFileIndexes.TestIndexesRoot = Path.Combine(root, "idx");
        UserSpaceFolderIndexPaths.TestIndexesRoot = Path.Combine(root, "fts");
        int savedCheckpoint = 20_000;
        try
        {
            using var indexes = new LocalVolumeFileIndexes();
            indexes.Start();
            indexes.AddFolders(new[] { Folder(a, "docs") });
            indexes.WaitIdle();

            // 1. found under the current mount
            List<PathEntry> hits = indexes.SearchUnderFolders("alphafile", new[] { Path.Combine(mountX, "docs") });
            Check(hits.Count == alphaFiles, $"catalog: every file of the folder found ({hits.Count} of {alphaFiles})");
            Check(hits.All(h => h.Path.StartsWith(mountX.ToLowerInvariant() + "\\", StringComparison.Ordinal)), "catalog: hits spelled under the current mount");
            Check(indexes.Search("alphaoutside", 0, out _).Count == 0, "catalog: files outside the user-space folders are not crawled");
            Check(indexes.Search("alphafile", 0, out int unscopedTotal).Count == alphaFiles && unscopedTotal == alphaFiles, "general search: the volume's folder files show");

            // letter change: the same volume under another mount, no re-walk
            Junction(mountY, aliasA);
            Directory.Delete(mountX);
            LocalVolumeFileIndexes.LastWalkFiles = -1;
            SetVolumes(indexes, reconnect: false, Volume(a.Id, a.Serial, a.Label, aliasA, mountY));
            hits = indexes.SearchUnderFolders("alphafile", new[] { Path.Combine(mountY, "docs") });
            Check(hits.Count == alphaFiles && hits.All(h => h.Path.StartsWith(mountY.ToLowerInvariant() + "\\", StringComparison.Ordinal)),
                $"letter change: found under the new mount ({hits.Count})");
            Check(LocalVolumeFileIndexes.LastWalkFiles == -1, "letter change: no re-walk");
            Check(indexes.SearchUnderFolders("alphafile", new[] { Path.Combine(mountX, "docs") }).Count == 0, "letter change: nothing under the old mount");

            // 2. unplugged: hidden, not deleted; plugged back: found
            SetVolumes(indexes, reconnect: false);
            Check(!indexes.AnyOpen, "unplugged: its index is closed");
            Check(indexes.SearchUnderFolders("alphafile", new[] { Path.Combine(mountY, "docs") }).Count == 0 && indexes.Search("alphafile", 0, out _).Count == 0,
                "unplugged: its files are hidden");
            Check(Directory.EnumerateFiles(LocalVolumeFileIndexes.TestIndexesRoot, "volume.txt", SearchOption.AllDirectories).Any(), "unplugged: its index is kept");
            SetVolumes(indexes, reconnect: true, Volume(a.Id, a.Serial, a.Label, aliasA, mountY));
            Check(indexes.SearchUnderFolders("alphafile", new[] { Path.Combine(mountY, "docs") }).Count == alphaFiles, "plugged back: found again");

            // 3. a walk cut short by an unplug resumes from its checkpoint
            for (int d = 8; d < 30; d++)
            {
                string dir = Path.Combine(aliasA, "docs", "part" + d);
                Directory.CreateDirectory(dir);
                for (int f = 0; f < 10; f++) { File.WriteAllText(Path.Combine(dir, $"alphafile{d}{f}.pdf"), "x"); alphaFiles++; }
            }
            LocalVolumeFileIndexes.SetWalkCheckpointForTest(5);
            string stateFile = Directory.EnumerateFiles(LocalVolumeFileIndexes.TestIndexesRoot, "walk_state_V.txt", SearchOption.AllDirectories).First();
            SetVolumes(indexes, reconnect: false);   // unplugged
            // plugged in again (a new pass starts), and pulled out once that pass wrote 30 files (past a checkpoint)
            bool pulled = false;
            LocalVolumeFileIndexes.WalkProgressForTest = n =>
            {
                if (pulled || n < 30) return;
                pulled = true;
                _volumes = new();
                indexes.RefreshForTest(false);
            };
            _volumes = new() { Volume(a.Id, a.Serial, a.Label, aliasA, mountY) };
            indexes.RefreshForTest(true);
            indexes.WaitIdle();
            LocalVolumeFileIndexes.WalkProgressForTest = null;
            string[] state = File.ReadAllLines(stateFile);
            Check(state.Length >= 3 && state[2].StartsWith('>') && state[2].Length > 1, $"unplug mid-walk: the checkpoint is kept ({(state.Length >= 3 ? state[2] : "?")})");
            LocalVolumeFileIndexes.LastWalkFiles = -1;
            SetVolumes(indexes, reconnect: true, Volume(a.Id, a.Serial, a.Label, aliasA, mountY));
            long rest = LocalVolumeFileIndexes.LastWalkFiles;
            Check(rest > 0 && rest < alphaFiles, $"reconnect: the walk resumed and wrote only the rest ({rest} of {alphaFiles})");
            hits = indexes.SearchUnderFolders("alphafile", new[] { Path.Combine(mountY, "docs") });
            Check(hits.Count == alphaFiles, $"reconnect: every file indexed after the resume ({hits.Count} of {alphaFiles})");
            LocalVolumeFileIndexes.SetWalkCheckpointForTest(savedCheckpoint);

            // 4. two drives that get the same letter never mix
            SetVolumes(indexes, reconnect: false);
            Directory.Delete(mountY);
            Junction(mountX, aliasB);
            indexes.AddFolders(new[] { Folder(b, "docs") });
            SetVolumes(indexes, reconnect: true, b);
            var underX = indexes.SearchUnderFolders("file", new[] { Path.Combine(mountX, "docs") });
            Check(underX.Count == 5 && underX.All(h => h.Path.Contains("betafile", StringComparison.Ordinal)), $"same letter, other drive: only its own files ({underX.Count})");
            Directory.Delete(mountX);
            Junction(mountX, aliasA);
            SetVolumes(indexes, reconnect: true, a);
            underX = indexes.SearchUnderFolders("file", new[] { Path.Combine(mountX, "docs") });
            Check(underX.Count == alphaFiles && underX.All(h => h.Path.Contains("alphafile", StringComparison.Ordinal)), $"same letter, first drive back: only its own files ({underX.Count})");

            // 6. a folder that cannot be read is never a deletion: the walk stops at its root, the files stay
            Directory.Move(Path.Combine(aliasA, "docs"), Path.Combine(aliasA, "docs-away"));
            SetVolumes(indexes, reconnect: false);
            SetVolumes(indexes, reconnect: true, a);
            Check(indexes.SearchUnderFolders("file", new[] { Path.Combine(mountX, "docs") }).Count == alphaFiles, "unreadable folder: its files are kept, not deleted");
            Directory.Move(Path.Combine(aliasA, "docs-away"), Path.Combine(aliasA, "docs"));

            // 7. the whole drive as a folder (the root keeps its separator), and removing a folder drops its index
            SetVolumes(indexes, reconnect: false);
            Directory.Delete(mountX);
            Junction(mountX, aliasB);
            indexes.AddFolders(new[] { Folder(b, "") });
            SetVolumes(indexes, reconnect: true, b);
            Check(LocalVolumes.MountPath(b, "") == b.MountRoot && LocalVolumes.AliasPath(b, "") == b.AliasRoot, "whole drive: the root keeps its separator");
            Check(indexes.SearchUnderFolders("betafile", new[] { b.MountRoot }).Count == 5, "whole drive: its files are found");
            string bDir = Directory.GetDirectories(LocalVolumeFileIndexes.TestIndexesRoot!).First(d => d.Contains("0b0b0b0b", StringComparison.Ordinal));
            indexes.RemoveFolder(Folder(b, "docs"));
            indexes.RemoveFolder(Folder(b, ""));
            Check(!Directory.Exists(bDir) && indexes.SearchUnderFolders("betafile", new[] { b.MountRoot }).Count == 0, "removing the drive's last folder drops its index");

            // 8. the same stick seen under another GUID (another computer) is found by serial + label and re-keyed by a new pass
            SetVolumes(indexes, reconnect: false);
            Directory.Delete(mountX);
            Junction(mountX, aliasA);
            LocalVolume aElsewhere = Volume("{0c0c0c0c-0000-4000-8000-00000000000c}", a.Serial, a.Label, aliasA, mountX);
            SetVolumes(indexes, reconnect: true, aElsewhere);
            underX = indexes.SearchUnderFolders("alphafile", new[] { Path.Combine(mountX, "docs") });
            Check(underX.Count == alphaFiles, $"serial + label under another GUID: found after re-keying ({underX.Count})");
            string aFile = Directory.EnumerateFiles(LocalVolumeFileIndexes.TestIndexesRoot!, "volume.txt", SearchOption.AllDirectories).First(f => f.Contains("0a0a0a0a", StringComparison.Ordinal));
            string AliasLine() => File.ReadAllLines(aFile).FirstOrDefault(l => l.StartsWith("alias ", StringComparison.Ordinal)) ?? "";
            Check(AliasLine() == "alias " + aElsewhere.Id && File.ReadAllLines(aFile)[4] == "folders-applied", $"re-key: the alias id moves to the GUID the paths are under now ({AliasLine()})");
            SetVolumes(indexes, reconnect: false);
            SetVolumes(indexes, reconnect: true, aElsewhere);
            Check(AliasLine() == "alias " + aElsewhere.Id && File.ReadAllLines(aFile)[4] == "folders-applied", "re-key: plugged in again on the same computer - no second re-key");
            SetVolumes(indexes, reconnect: false);
            SetVolumes(indexes, reconnect: true, a);
            Check(AliasLine() == "alias " + a.Id, $"re-key: back on the first computer it is re-keyed to its GUID once ({AliasLine()})");
            Check(indexes.SearchUnderFolders("alphafile", new[] { Path.Combine(mountX, "docs") }).Count == alphaFiles, "re-key: back on the first computer every file is found");

            // 9. a folder added, and the walk that lists it cut short: the walk stays owed until a pass completes
            LocalVolumeFileIndexes.SetWalkCheckpointForTest(5);
            string walkNeeded = Path.Combine(Path.GetDirectoryName(aFile)!, "walk_needed");
            pulled = false;
            LocalVolumeFileIndexes.WalkProgressForTest = n =>
            {
                if (pulled || n < 30) return;
                pulled = true;
                _volumes = new();
                indexes.RefreshForTest(false);
            };
            indexes.AddFolders(new[] { Folder(a, "other") });
            indexes.WaitIdle();
            LocalVolumeFileIndexes.WalkProgressForTest = null;
            Check(pulled && File.Exists(walkNeeded), "folder added, walk cut short: the walk stays owed");
            SetVolumes(indexes, reconnect: true, a);
            Check(indexes.SearchUnderFolders("alphaoutside", new[] { Path.Combine(mountX, "other") }).Count == 1 && !File.Exists(walkNeeded),
                "folder added: the next connect completes the owed walk and the added folder's files are found");
            LocalVolumeFileIndexes.SetWalkCheckpointForTest(savedCheckpoint);

            // 10. a FAT / exFAT stick: a file copied onto it while plugged in shows after a search catches it up (no replug)
            File.WriteAllText(Path.Combine(aliasA, "docs", "part0", "alphafresh.pdf"), "x");
            indexes.AllowSearchCatchUpForTest();
            int before = indexes.SearchUnderFolders("alphafresh", new[] { Path.Combine(mountX, "docs") }).Count;
            indexes.WaitIdle();
            int after = indexes.SearchUnderFolders("alphafresh", new[] { Path.Combine(mountX, "docs") }).Count;
            indexes.WaitIdle();
            Check(before == 0 && after == 1, $"search catch-up without a journal: a new file shows ({before} then {after})");
            File.Delete(Path.Combine(aliasA, "docs", "part0", "alphafresh.pdf"));
            indexes.AllowSearchCatchUpForTest();
            indexes.SearchUnderFolders("alphafresh", new[] { Path.Combine(mountX, "docs") });
            indexes.WaitIdle();

            // 11. "Safely remove" asked, then vetoed / cancelled (the drive stays): the job stops, and the next one runs
            if (!LocalVolumeWatcher.NoticesAvailable) Console.WriteLine("  skip safe-removal check: no notice window in this session");
            else
            {
                LocalVolumeFileIndexes.SetWalkCheckpointForTest(5);
                File.WriteAllText(Path.Combine(aliasA, "docs", "part0", "alphaveto.pdf"), "x");
                bool asked = false;
                LocalVolumeFileIndexes.WalkProgressForTest = n =>
                {
                    if (asked || n < 10) return;
                    asked = true;
                    LocalVolumeWatcher.QueryRemoveForTest(aliasA);
                    Thread.Sleep(500);   // the query cancels this job meanwhile
                };
                LocalVolumeFileIndexes.LastWalkFiles = -1;
                indexes.AllowSearchCatchUpForTest();
                indexes.SearchUnderFolders("alphaveto", new[] { Path.Combine(mountX, "docs") });
                indexes.WaitIdle();
                LocalVolumeFileIndexes.WalkProgressForTest = null;
                Check(asked && LocalVolumeFileIndexes.LastWalkFiles == -1, "safe removal asked: the running job stopped");
                indexes.AllowSearchCatchUpForTest();
                indexes.SearchUnderFolders("alphaveto", new[] { Path.Combine(mountX, "docs") });
                indexes.WaitIdle();
                int vetoHits = indexes.SearchUnderFolders("alphaveto", new[] { Path.Combine(mountX, "docs") }).Count;
                indexes.WaitIdle();
                Check(vetoHits == 1 && LocalVolumeFileIndexes.LastWalkFiles > 0, $"safe removal vetoed: the next job runs and indexes ({vetoHits})");
                File.Delete(Path.Combine(aliasA, "docs", "part0", "alphaveto.pdf"));
                LocalVolumeFileIndexes.SetWalkCheckpointForTest(savedCheckpoint);
            }

            // 5. FTS without catalog (notes is only in the FTS) and catalog without FTS (docs is only in the catalog)
            RunFts(indexes, a, aliasA, mountX, mountY).GetAwaiter().GetResult();
            RunNestedFts(root).GetAwaiter().GetResult();
        }
        finally
        {
            LocalFileIndex.WalkCommitEveryFiles = savedCheckpoint;
            LocalVolumes.TestVolumes = null;
            LocalVolumeFileIndexes.TestIndexesRoot = null;
            LocalVolumeFileIndexes.WalkProgressForTest = null;
            UserSpaceFolderIndexPaths.TestIndexesRoot = null;
        }
        Console.WriteLine(_failures == 0 ? "removable drives selftest: all passed" : $"removable drives selftest: {_failures} FAILED");
        return _failures;
    }

    private static async Task<(int Hits, List<string> Paths, List<string> NotIndexed)> FtsSearch(UserSpaceFolderIndexes fts, string folder, string query)
    {
        var paths = new List<string>();
        var notIndexed = new List<string>();
        long hits = 0;
        await fts.SearchAsync(new UserSpaceFolderIndexSearchOptions { Query = query }, new[] { folder }, frame =>
        {
            hits = Math.Max(hits, frame.HitCount);
            notIndexed.AddRange(frame.NotIndexedFolders);
            foreach (var chunk in frame.Chunks) paths.AddRange(chunk.Paths);
            return Task.CompletedTask;
        }, CancellationToken.None);
        return ((int)hits, paths, notIndexed);
    }

    private static async Task WaitReady(UserSpaceFolderIndexes fts)
    {
        var until = DateTime.UtcNow.AddSeconds(60);
        while (DateTime.UtcNow < until)
        {
            var status = await fts.StatusAsync();
            if (status.Indexes.Count > 0 && status.Indexes.All(i => i.Phase is "ready" or "failed" && i.LastPassUtcMs > 0)) return;
            await Task.Delay(100);
        }
    }

    /// <summary>An indexed folder inside another: every file is in ONE of the two indexes, whichever was added first.</summary>
    private static async Task RunNestedFts(string root)
    {
        string outer = Path.Combine(root, "nested"), inner = Path.Combine(outer, "inner");
        Directory.CreateDirectory(inner);
        foreach (string file in new[] { Path.Combine(inner, "one.txt"), Path.Combine(inner, "two.txt"), Path.Combine(outer, "three.txt") }) File.WriteAllText(file, "deltaword");
        string? before = UserSpaceFolderIndexPaths.TestIndexesRoot;
        string both = Path.Combine(root, "fts-nested"), alone = Path.Combine(root, "fts-inner");
        async Task Expect(UserSpaceFolderIndexes fts, string expected, string what)
        {
            string now = "";
            for (int i = 0; i < 100; i++)
            {
                now = string.Join(" ", (await fts.StatusAsync()).Indexes.OrderBy(x => x.Folder.Length).Select(x => $"{Path.GetFileName(x.Folder)}={x.Documents}{(x.Phase == "ready" ? "" : "...")}"));
                if (now == expected) break;
                await Task.Delay(100);
            }
            Check(now == expected, $"FTS nested: {what} ({now})");
        }
        try
        {
            UserSpaceFolderIndexPaths.TestIndexesRoot = both;
            using (var fts = new UserSpaceFolderIndexes())
            {
                fts.Start();
                await fts.AddFolderAsync(inner);
                await Expect(fts, "inner=2", "the inner folder indexed");
                await fts.AddFolderAsync(outer);
                await Expect(fts, "nested=1 inner=2", "the outer one leaves the inner one's files out");
                await fts.RemoveFolderAsync(inner);
                await Expect(fts, "nested=3", "the inner index removed: the outer one takes its files in");
                Check(!(await fts.AddFolderAsync(inner)).Created, "FTS nested: inside an indexed folder no second index is made");
            }
            // an outer index that already holds the inner one's files (made before it left them out) lets them go
            UserSpaceFolderIndexPaths.TestIndexesRoot = alone;
            using (var fts = new UserSpaceFolderIndexes())
            {
                fts.Start();
                await fts.AddFolderAsync(inner);
                await Expect(fts, "inner=2", "the inner folder indexed alone");
            }
            foreach (string directory in Directory.GetDirectories(alone)) Directory.Move(directory, Path.Combine(both, Path.GetFileName(directory)));
            UserSpaceFolderIndexPaths.TestIndexesRoot = both;
            using (var fts = new UserSpaceFolderIndexes())
            {
                fts.Start();
                await Expect(fts, "nested=1 inner=2", "files held twice are dropped from the outer one");
            }
        }
        finally { UserSpaceFolderIndexPaths.TestIndexesRoot = before; }
    }

    private static async Task RunFts(LocalVolumeFileIndexes indexes, LocalVolume a, string aliasA, string mountX, string mountY)
    {
        using var fts = new UserSpaceFolderIndexes();
        fts.Start();
        var added = await fts.AddFolderAsync(Path.Combine(mountX, "notes"));
        Check(added.Created && added.Folder.StartsWith(mountX, StringComparison.OrdinalIgnoreCase), $"FTS: folder added, shown under the mount ({added.Folder})");
        await WaitReady(fts);
        var status = await fts.StatusAsync();
        Check(status.Indexes.Count == 1 && status.Indexes[0].Connected && status.Indexes[0].Folder.StartsWith(mountX, StringComparison.OrdinalIgnoreCase),
            $"FTS: status under the mount, connected ({string.Join(";", status.Indexes.Select(i => i.Folder + "/" + i.Phase + "/" + i.Error))})");

        var found = await FtsSearch(fts, Path.Combine(mountX, "notes"), "gammaword");
        Check(found.Hits >= 1, $"FTS without catalog: content found ({found.Hits})");
        Check(indexes.SearchUnderFolders("gammanote", new[] { Path.Combine(mountX, "notes") }).Count == 0, "FTS without catalog: the catalog does not list it");
        var docsInFts = await FtsSearch(fts, Path.Combine(mountX, "docs"), "x");
        Check(docsInFts.NotIndexed.Count == 1, "catalog without FTS: the FTS says the folder is not indexed");
        Check(indexes.SearchUnderFolders("alphafile", new[] { Path.Combine(mountX, "docs") }).Count > 0, "catalog without FTS: the catalog finds its files");

        // the FTS follows a letter change
        Junction(mountY, aliasA);
        Directory.Delete(mountX);
        _volumes = new() { Volume(a.Id, a.Serial, a.Label, aliasA, mountY) };
        LocalVolumeWatcher.CheckNow();
        await WaitReady(fts);
        found = await FtsSearch(fts, Path.Combine(mountY, "notes"), "gammaword");
        Check(found.Hits >= 1, $"FTS letter change: found under the new mount ({found.Hits})");
        status = await fts.StatusAsync();
        Check(status.Indexes[0].Folder.StartsWith(mountY, StringComparison.OrdinalIgnoreCase), $"FTS letter change: status under the new mount ({status.Indexes[0].Folder})");

        // unplugged: hidden, not deleted
        _volumes = new();
        LocalVolumeWatcher.CheckNow();
        status = await fts.StatusAsync();
        Check(!status.Indexes[0].Connected, "FTS unplugged: status says not connected");
        found = await FtsSearch(fts, Path.Combine(mountY, "notes"), "gammaword");
        Check(found.Hits == 0, $"FTS unplugged: hidden ({found.Hits})");
        _volumes = new() { Volume(a.Id, a.Serial, a.Label, aliasA, mountY) };
        LocalVolumeWatcher.CheckNow();
        await WaitReady(fts);
        found = await FtsSearch(fts, Path.Combine(mountY, "notes"), "gammaword");
        Check(found.Hits >= 1, $"FTS plugged back: found again, not re-indexed from nothing ({found.Hits})");
    }
}
