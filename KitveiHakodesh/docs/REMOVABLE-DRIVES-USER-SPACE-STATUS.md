# Removable / external drives in user space - status (paused 2026-12-13)

Status: PAUSED by the user. Research done; NO code written yet. Nothing else touched.

## Feature
User adds a folder (or whole drive) on a USB / SD / external / secondary drive to user space. Its files show in the
user-space catalog, in user-space search and in the general local file search ONLY while the drive is connected; they
are hidden, not deleted, when it is unplugged, and come back when it is plugged in again, also under another drive letter.

## User's answers (binding)
1. Catalog: a small file index for each volume, beside the app (AppFileLocator), opened only while that volume is connected.
2. These files also show in the general local file search, but only the folders the user added (nothing else on the drive is crawled).
3/5. Track EVERY non-system drive by volume identity (removable and external/secondary fixed); only the Windows system
   drive stays by letter. Secondary fixed NTFS drives stay in the shared index (admin: MFT/USN) and must survive a letter change.
   Root storage = {volumeId (GUID; serial+label cross-check), relativePath}. Old letter-based roots: no migration, they keep working.
4. FTS: index folder keyed by volume id + relative path; the engine stores volume-relative paths, mapped back at search time.
6. Detection: WM_DEVICECHANGE on a hidden window (WMI only if no message loop - check), plus a DriveInfo check at startup.
7. FTS list and catalog roots are independent (FTS indexes only folders in the FTS list; catalog lists only added roots).
8. (later) On ANY NTFS drive when admin: MFT crawl + USN journal, also for the volume indexes and the FTS change scans
   (USN cursor per volume, keyed by volume id; journal id change / cursor too old -> resumable walk). The low-priority
   resumable walk + size/time scan only for non-NTFS drives or no admin.

## Facts checked in the code
- Shared file index = `LocalFileIndexMftCrawler.GetNtfsDrives()` (LocalFileIndexMftCrawler.cs:254): every READY NTFS drive,
  removable ones included; paths are stored lower-cased with the drive letter. The fallback crawler (LocalFileIndexDirectoryCrawler.cs:234) takes Fixed drives only.
- `UserSpaceFolderCheck.Check` (UserSpaceFolderCheck.cs:39): `notIndexedDrive` for anything not on an NTFS drive.
- Catalog roots: page IndexedDB `app-user-space` (userSpaceStore.ts), plain path strings; sent to Core with every
  `userSpaceSearch` (Dispatcher.cs ~1911, UserSpaceSearch.cs). Core keeps no root list.
- FTS list is owned by Core: one index directory per folder, `UserSpaceIndexes/<sha of upper path>` (UserSpaceFolderIndexPaths.cs:65),
  meta file `folder-index.json`; the page reads the status only (useFolderIndexes.ts). All FTS indexes are searched as ONE
  set with a path-prefix filter, so stored paths must stay unique across volumes.
- The engine stores any '/'-joined segments (user-docs/src/lib.rs `normalize_path`), so a first segment such as
  `?/Volume{guid}/...` is accepted.
- FTS pass: UserSpaceFolderIndexPass.cs:52 takes the drive from `entry.Folder[0]`; the change scan (UserSpaceFolderChangeScan.cs)
  keys USN cursors by drive letter (`UserSpaceFolderVolumeCursor.Drive`).
- PDFium opens via FPDF_LoadCustomDocument (a .NET stream), so `\\?\Volume{GUID}\` paths can be read.
- Walk: `LocalFileIndex.WalkDriveResumable` (ResumableWalk.cs:107): one root, state file keyed by letter, gate by letter.

## Planned design (not started)
- `LocalFiles/LocalVolumes.cs`: the ready volumes (GetVolumeNameForVolumeMountPoint + GetVolumeInformation): Id (GUID), serial,
  label, format, type, mount root (`E:\`), alias root (`\\?\Volume{GUID}\`), IsSystem. Find by GUID+serial, else serial+label.
  Map alias path <-> mount path. Test seam: simulated volumes (alias root = scratch folder, mount root = a junction).
  Hidden or shown is always decided by volume id, never by the shape of a path.
- `LocalFiles/LocalVolumeWatcher.cs`: own thread, hidden top-level window, RegisterDeviceNotification(GUID_DEVINTERFACE_VOLUME)
  + DBT_DEVTYP_VOLUME broadcasts; after each event, compare the volume list (check again a moment later, because the letter
  comes after the device). Also DBT_DEVTYP_HANDLE / QUERYREMOVE, so our handles never block "Safely remove". The service has
  no message loop of its own (not checked in detail) -> the watcher runs its own.
- Shared index: change to FIXED NTFS only (removable no longer crawled whole). Roots on fixed NTFS volumes are searched there
  under the current letter; every other volume uses the per-volume index.
- `LocalFiles/LocalVolumeFileIndexes.cs`: `VolumeFileIndexes/<guid>/` with a LocalFileIndex over ALIAS paths (letter-free),
  plus roots.txt; the page sends the roots (new RPC). On connect: admin+NTFS -> USN catch-up from the cursor (USN changes ->
  folder-watcher Changes -> `ApplyFolderChanges`); first time MFT filtered to the roots; stale journal -> resumable walk.
  Otherwise the resumable walk (resume / new pass on reconnect / daily). Folder watcher while connected. Hits are mapped
  alias -> mount; disconnected volumes are not searched. Locate merges them in by RankKeys.
- `LocalFileIndex`: `DocumentParts.Of` builds its terms without the alias root; the walk takes several roots plus a
  state key / gate letter; `ApplyFolderChanges` becomes internal; delete the documents outside the roots.
- FTS: entries on non-system volumes store `Folder` = alias path (engine form `?/Volume{guid}/rel`; `WindowsForm` must restore the
  leading `\\`); the meta gets VolumeId/serial/label; status reports the mount path plus a Connected flag; page paths mapped in
  (Involved, TocPaths, Blocks, Unsearchable), hit paths mapped out (UserSpaceFolderIndexSearch.cs:66, :205); passes only
  while connected, cancelled on removal, queued on arrival; the change scan resolves alias folders to the current letter and
  stores VolumeId in each cursor (matched by id first).
- Frontend: a computer root gets an optional `volume {id, serial, label, relativePath}`; the root key uses id+relativePath;
  new RPCs resolve volumes -> current paths (disconnected roots hidden) and a volume-change stream; checkUserSpaceFolder
  returns the volume identity; i18n he+en.
- Selftests (NoAdminChecks style, simulated volumes on scratch junctions): letter change remap, unplug hides / plug shows,
  resume after unplug mid-walk, FTS without catalog and catalog without FTS, two drives with the same letter. CI on a real VHD:
  diskpart attach / assign letter / detach / reassign another letter, FAT32 + NTFS, admin and non-admin.

## Exact next step
Write `LocalFiles/LocalVolumes.cs` + its selftest, then `LocalVolumeWatcher.cs`, then the walk changes in `LocalFileIndex`.
