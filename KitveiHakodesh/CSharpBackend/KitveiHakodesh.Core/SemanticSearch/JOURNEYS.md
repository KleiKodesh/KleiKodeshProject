# Semantic search: user situations and the live leg that covers each

Live legs: `.github/workflows/semantic-search-journeys.yml` (JourneyCheck.cs, legs new-user / apps / otzaria) and
`.github/workflows/semantic-search-check.yml` (jobs find, check, daas-embed, pardes-pack, otzaria). Logic on fake
folders: `--semantic-pack-selftest` (KitveiHakodeshService.Tests/SemanticPackCheck.cs, in branch-check.yml).

| Situation | Code | Leg |
|---|---|---|
| New user, Zayit library, nothing else: offer with size after the check, download progress, cancel, offer again | SemanticSearchLibrary.Status / StartInstall / CancelInstall, SemanticPackInstaller.InstallAsync | journeys new-user |
| Download killed mid-way (crash), app restarted: offered again, resumes from the bytes on disk | SeforimLibraryResumableFileDownload via SemanticPackInstaller | journeys new-user |
| Installed: tab says installed, remove offered, searches with texts | SemanticPackLocation.Find, SemanticSearcher | journeys new-user |
| Offline start with an installed pack | SemanticSearchLibrary (no network needed to search) | journeys new-user |
| Two app windows downloading into one folder (the second waits, then finds it up to date) | SemanticPackInstaller.TryLockFolder, SemanticSearchLibrary.WaitForFolderAsync | journeys new-user |
| Remove ours; Remove of another app's pack refused | SemanticSearchLibrary.Remove / CanRemove | journeys new-user, apps |
| Zayit uninstalled while the app runs and while it is closed; installed again | Lease / Status | journeys new-user |
| Pardes installed: its pack used in place; Zayit library served by Pardes's pack | SemanticPackLocation.Find (library / pardes sources) | journeys apps; check pardes-pack |
| Pardes -> Zayit -> Pardes switching; our download beside Zayit wins over Pardes's; Pardes uninstalled and installed again; ours removed -> back to Pardes's | SemanticPackLocation.Rank, Lease | journeys apps |
| Library newer than the vectors (another release) | SemanticPackStatus.SameRelease | journeys apps (Pardes), otzaria (Otzaria) |
| Damaged pack (vectors file cut short) | SemanticSearcher.Open errors | journeys apps |
| Otzaria installed, Meivin / Daas sets as Otzaria leaves them, searches | OtzariaSemanticPack, SemanticSearcher.OpenOtzaria | journeys otzaria; check otzaria (meivin, daas) |
| Install over Otzaria's set refused | OtzariaSemanticPack.RefuseAnotherAppsSet | journeys otzaria; selftest |
| Otzaria switches Meivin -> Daas while the app is open | Lease (CURRENT stamp) | journeys otzaria |
| Otzaria's set half-written (CURRENT names a missing set) | OtzariaSemanticPack.InstalledVectors | journeys otzaria |
| Zayit -> Otzaria -> Zayit; Otzaria uninstalled while open | Lease | journeys otzaria |
| New user, Otzaria library downloaded by the app: catalog model + vectors installed by the app | InstallOtzariaAsync | check otzaria (app) |
| Library version update by Otzaria's delta chain | OtzariaSemanticPack.WithDeltaChainAsync | check find |
| Catalog with an unknown recipe / text version -> "update the app" notice; another app's set (unknown model) | OtzariaSemanticModel, OtzariaSemanticPack.Status | selftest |
| Merged index (added libraries) | SeforimDbFtsIndexCoordinator | check otzaria (meivin, merged) |
| App folder with Hebrew, spaces, long path | AppFileLocator (KHS_APP_ROOT) | every journeys leg |
| New user on the real app (UI): tab offer, progress, cancel, download, search by meaning | SemanticSearchTab.vue over the service | journeys ui (hosted rig --semantic) |
| Otzaria library kept in a folder of the user's; a Zayit library in a folder named otzaria is Zayit's | SemanticSearchLibrary.LibraryKind | selftest |
| No library at all (none installed or chosen): status answers, a search says not ready, Remove refuses | SemanticSearchLibrary.Status / Lease / Remove | journeys new-user |
| A library in Zayit's / Pardes's own folder without its release stamp is theirs, never Otzaria's | SemanticSearchLibrary.LibraryKind / IsOtzariaLibrary | selftest |
| Otzaria library whose version cannot be read: the tab says to retry or update it in Otzaria | SemanticSearchStatus.Unsupported otzariaLibrary | selftest (kind), text he + en |
| Offline: vectors installed from a folder prepared with Otzaria's mirror tool (plan first, progress, cancel; never into Otzaria / Pardes / Zayit folders; no mirror / older OXV / newer format told apart) | SemanticFolderInstall (engine SemanticUpdate MirrorDir / CheckOnly), SemanticSearchTab.vue | selftest (guards, stand-in empty mirror) |
