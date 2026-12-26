# Semantic search: user situations and the live leg that covers each

Live legs: `.github/workflows/semantic-search-journeys.yml` (JourneyCheck.cs, legs new-user / apps / otzaria) and
`.github/workflows/semantic-search-check.yml` (jobs combined, check, daas-embed, pardes-pack, oxv-parity; by hand: otzaria-vectors, library-releases). "vectors live" below:
`--semantic-vectors-live` (KitveiHakodeshService.Tests/SemanticVectorsCheck.cs, job combined), the engine's test library
with a stand-in for GitHub. "selftest": `--semantic-pack-selftest`
(KitveiHakodeshService.Tests/SemanticPackCheck.cs on fake folders; SemanticPackLifecycleCheck.cs on a real pack and real
sets made tiny, TestData/semantic-pack), in branch-check.yml and job combined.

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
| Library newer than the vectors (another release): still searched; of a Pardes pack, a hit whose line is gone or stands in another book is left out | SemanticPackStatus.SameRelease, SemanticSearcher.KeepLinesInTheirBook | journeys apps (Pardes), otzaria (Otzaria); selftest; whether line ids are kept between two real releases: check library-releases |
| Damaged or missing model or index: the tab says so and, when there is one, offers a download (ours is replaced; Pardes's or Otzaria's own stays as it is, and ours goes beside the app); combined search still gives its word results | SemanticPackLocation.MarkDamaged, SemanticSearcher.Damaged, CombinedSearch | journeys apps; selftest |
| A search fails for a reason of the moment (no memory, a character the model does not read): answered at once, the pack is not called damaged; its files are read in the background, and real damage is said | SemanticSearchLibrary.StartPackCheck, SemanticPackLocation.FindDamage | selftest |
| A pack that fails its check after the download, or is of a newer format: not downloaded again by itself, only by the user's click; a damaged small update is never followed by the whole pack by itself | SemanticPackInstaller.HasFailed, SemanticSearchLibrary.ShouldUpdate | selftest |
| A removal while a search runs, or cut short: no half pack is used, nothing is downloaded again by itself, the rest can be removed | SemanticSearchLibrary.Remove, SemanticPackInstaller.Remove, SemanticVectorsInstall.DeleteSet | selftest, vectors live |
| The library or a pack cannot be read when the service checks: that check is skipped, the next one runs | SemanticSearchService | selftest |
| Damaged download: refused after unpacking (the pack's own checksums), nothing installed; a damaged small update: the whole pack instead | SemanticPackInstaller.Verify | selftest |
| The app closed or killed while a new pack is put in place, at any step: finished or undone at the next start | SemanticPackInstaller.TrySwap / ApplyPending | selftest |
| The user's cancel deletes what was downloaded; a stop of the app keeps it, and the next install goes on from there | SemanticSearchLibrary.CancelInstall, SemanticPackInstaller, SemanticVectorsInstall.DeleteDownload | selftest (packs), vectors live (Otzaria); journeys new-user |
| What a failed download left can be deleted from the tab | SemanticSearchLibrary.CanRemove / Remove | selftest |
| A pack or a library replaced while the app is open: opened again, no file held | SemanticSearchLibrary.Lease (files stamp) | selftest; journeys new-user, apps |
| Offline or an unexpected answer while checking Pardes's pack list: said in the tab, the daily check goes on | SemanticSearchLibrary.CheckForUpdatesAsync, SemanticSearchService | selftest; journeys new-user |
| No internet, Pardes's or Zayit's library: Pardes's downloaded bundle (whole or in parts) installed from a folder | SemanticSearchLibrary.CheckPackFolder / StartInstall, SemanticPackReleases.FromFolder | selftest |
| Otzaria installed, Meivin / Daas sets as Otzaria leaves them, searches | OtzariaSemanticPack, SemanticSearcher.OpenOtzaria | journeys otzaria; selftest; check oxv-parity (the reader against the Rust) |
| Otzaria's own set is there: used in place, nothing offered over it, an install refused, its files unchanged | SemanticEngineSource.Find, SemanticSearchLibrary.StartInstall, SemanticVectorsInstall.IsTandemTarget | vectors live; journeys otzaria |
| Otzaria switches Meivin -> Daas while the app is open | Lease (CURRENT stamp) | journeys otzaria |
| Otzaria's set half-written (CURRENT names a missing set) | OtzariaSemanticPack.InstalledVectors | journeys otzaria |
| Zayit -> Otzaria -> Zayit; Otzaria uninstalled while open | Lease | journeys otzaria |
| New user, Otzaria library: size first (nothing written by the check), disk space, download into our folder beside the app, cancel, resume from the bytes on disk, remove | SemanticVectorsInstall.Check / Install (engine SemanticUpdate), SemanticSearchLibrary | vectors live; check otzaria-vectors (the real set) |
| A set of the earlier format this app installed: searched until the new one is installed, then deleted with its model; Otzaria's own never | SemanticSearchLibrary.RemoveOldOtzariaSet | vectors live |
| Library updated: the vectors follow by themselves (a delta when there is one), unless library updates are turned off | SemanticSearchLibrary.ShouldUpdateVectors, SemanticSearchService | vectors live |
| Vectors of another library version than seforim.db: each line opened where its text is now, a line whose text changed left out; the tab says an update is needed | SemanticEngineSource.PlaceMoved, SemanticSearchStatus.VectorsBehind | vectors live |
| A damaged index or key file of ours: said not ready, repaired or downloaded again by itself | SemanticVectorsInstall (engine repair), ShouldUpdateVectors | vectors live |
| Offline, or GitHub refuses for now: said in the tab; an installed set goes on being searched | SemanticSearchStatus.CheckErrorCode | vectors live |
| Otzaria's catalog moves the same model to releases of another prefix; a bad catalog (the last good one is used); only releases of the earlier format (none offered) | the engine's catalog and locator | vectors live |
| Our vectors do not open while Otzaria's own set is sound: Otzaria's serves, ours is repaired by itself | SemanticEngineSource.Find / OursIsBroken | vectors live |
| Otzaria downloads a set beside an earlier one of ours: neither its download nor the set is deleted (what our earlier installer left in the same folder holds nothing up) | SemanticSearchLibrary.RemoveOldOtzariaSet | vectors live |
| Library switched to one that is not Otzaria's while our Otzaria vectors are installed: never searched with them | SemanticEngineSource.Find | vectors live |
| A set of a model this app cannot run -> "update the app"; another app's set (unknown model) | OtzariaSemanticModel, OtzariaSemanticPack.Status | selftest |
| App folder with Hebrew, spaces, long path | AppFileLocator (KHS_APP_ROOT) | every journeys leg |
| New user on the real app (UI): tab offer, progress, cancel, download, search by meaning | SemanticSearchTab.vue over the service | journeys ui (hosted rig --semantic) |
| Otzaria library kept in a folder of the user's; a Zayit library in a folder named otzaria is Zayit's | SemanticSearchLibrary.LibraryKind | selftest |
| No library at all (none installed or chosen): status answers, a search says not ready, Remove refuses | SemanticSearchLibrary.Status / Lease / Remove | journeys new-user |
| A library in Zayit's / Pardes's own folder without its release stamp is theirs, never Otzaria's | SemanticSearchLibrary.LibraryKind / IsOtzariaLibrary | selftest |
| Otzaria library whose version cannot be read: the tab says to retry or update it in Otzaria | SemanticSearchStatus.Unsupported otzariaLibrary | selftest (kind), text he + en |
| Offline: vectors installed from a folder prepared with Otzaria's mirror tool (plan first, progress, cancel; never into Otzaria's folders; no mirror / older OXV / newer format told apart) | SemanticVectorsInstall (engine SemanticUpdate MirrorDir / CheckOnly), SemanticSearchTab.vue | selftest (guards, stand-in empty mirror); check combined (a real install) |
