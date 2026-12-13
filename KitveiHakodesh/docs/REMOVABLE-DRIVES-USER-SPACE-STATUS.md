# Removable / external drives in user space - status (done 2026-12-13)

Status: DONE (implemented, QA'd in three rounds, selftests pass locally).

## What it does
A folder (or a whole drive) on a USB stick, SD card, external disk or other non-system drive can be added to user space.
Its files show in the user-space catalog, user-space search and the general file search only while the drive is
connected; hidden, never deleted, when it is unplugged; back on reconnect, also under another letter.

## Where it lives (Core, `KitveiHakodesh.Core/LocalFiles`)
- `LocalVolumes.cs` - volumes by identity (GUID, serial + label), letter-free alias roots, hot-plug bus check.
- `LocalVolumeWatcher.cs` - WM_DEVICECHANGE window + letter-mask / full polls; "Safely remove" handle notices.
- `LocalVolumeFileIndexes.cs` - one small file index per volume beside the app (`VolumeFileIndexes/<GUID>`); journal
  (admin, NTFS) or the resumable walk; `walk_needed` flag; re-key by `alias` line in `volume.txt`.
- `LocalVolumeUsnJournal.cs` (moved from UserSpace) - USN journal by volume GUID.
- User-space FTS (`UserSpace/UserSpaceFolderIndexes.cs`): identity indexes keyed by volume id + alias path.
- Shared file index: fixed, not hot-pluggable NTFS drives only. Engine format 9 (new `parent` term; one rebuild).

## Checks
`KitveiHakodeshService.Tests`: `--removable-drives-selftest --root DIR`, `--resumable-walk-selftest --root DIR`,
`--userspace-selftest`, `--walk-tree-measure --root DIR --folders N`.

Not tested on real hardware: plug/unplug and "Safely remove" with a real stick, service mode (session 0), USN/MFT as
admin on a removable NTFS drive. A real VHD in CI (attach with `diskpart` / `Mount-VHD`, add a folder, detach, reattach
under another letter, assert hidden/back) is the way to cover them.
