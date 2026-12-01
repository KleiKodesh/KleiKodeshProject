# Task: delta (patch) updates for extra book libraries

Work on branch `library-delta-update` (this branch). Never merge to master. Paths are relative to the repo root.

## Goal
Extra book libraries update from a signed manifest (already on master). Today only the FULL archive is installed
(`.db.zst`, ~863 MB for a 1.7 GB database). The manifest also lists DELTA patches from older versions, ~11.6 MB each.
Install the delta when the installed version has one, verify the result exactly as the full path does, and fall back to
the full download on ANY failure of the delta path (missing delta, hash mismatch, out of memory risk, unsupported
codec). The old file must stay untouched until the new one is fully verified.

## Read first
- `KitveiHakodesh/CSharpBackend/KitveiHakodesh.Core/CLAUDE.md` (native AOT / no reflection; layers; no silent catch).
- Under `KitveiHakodesh/CSharpBackend/KitveiHakodesh.Core/SeforimDb/`: `SeforimDbLibraryUpdateCheck.cs` (manifest model
  `LibraryUpdateManifest`, signature check, `result.PatchDownloadBytes`), `SeforimDbLibraryUpdateApply.cs` (the full
  installer: resumable download of parts, unpack beside the library file, size + sha256 + library_id + version check,
  ClearAllPools, File.Replace), `SeforimDbLibraryAutoUpdate.cs`, and the reusable download code in
  `SeforimLibraryDownload/` (`SeforimLibraryResumableFileDownload.cs`, `SeforimLibraryArchiveExtractor.cs`).
- The library UI: `KitveiHakodesh/vue-frontend/src/features/settings/SettingsPageBookLibrarySection.vue` (the
  "Update now" progress line: phases downloading / unpacking / verifying / replacing; the download-size text uses
  `patchDownloadBytes || fullDownloadBytes`).

## The manifest (real example, release db-v53 of YairDaniel11/Otzarya-Unofficial-Books, asset `manifest.json` + `.sig`)
`delta`: a list of `{from_db_version, from_sha256, compression: "zstd-patch", size, sha256, parts:[{url,size,sha256}]}`.
`from_sha256` is the sha256 of the OLD database file the patch applies to; `size`/`sha256` describe the NEW file. The
patch asset is `otzarya-unofficial-books-53.db.from-52.patch.zst` (11,603,510 bytes). "zstd-patch" means a zstd frame
produced with `zstd --patch-from=<old file> <new file>`: it is decompressed with the OLD FILE as the reference prefix
(`zstd -d --patch-from=<old file> patch.zst -o new`), and needs a large window (`--long=31` / window log up to 31) so
the old 1.7 GB file can be referenced.

## What to build
1. Decompressing a patch-from frame in C# with the OLD file as the reference, WITHOUT loading the old 1.7 GB into the
   managed heap: the project uses `ZstdSharp.Port` 0.8.8 (pure C#, see `KitveiHakodesh.Core.csproj`). Find out whether
   it exposes the reference-prefix API (`ZSTD_DCtx_refPrefix` / `DecompressionStream` with a prefix, or the lower
   level `Decompressor`/`ZstdStream`) and the window-log limit setting (`ZSTD_d_windowLogMax` = 31). Reference the old
   file through a memory-mapped view (read-only, `MemoryMappedFile`, pointer into the view) so only touched pages
   are resident. If the managed library cannot do this safely, say so with evidence and implement only the fallback
   (full download), leaving the delta path disabled behind a clear internal switch; do NOT add a native dependency
   (the service is published native AOT and the installer is per-user).
2. In `SeforimDbLibraryUpdateApply`: before the full path, if the manifest has a delta whose `from_db_version` equals the
   installed version AND the installed file's sha256 equals `from_sha256` (hash it first; a mismatch means the file
   was modified: use the full path), download the delta part(s) (reuse the resumable downloader, same trusted-URL rules),
   apply into the staged file beside the library, then run the EXISTING verification (size, sha256 vs the delta's `sha256`
   / the signed manifest, probe, library_id, db_version) and the same swap. Any failure -> delete the staged file, then
   continue with the full download in the same run. Report phases honestly in `AdditionalLibraryUpdateStatus`
   (e.g. phase "patching") and update the Vue progress line + the en/he strings in
   `KitveiHakodesh/vue-frontend/src/i18n/locales/{en,he}/settings.json`.
3. Free-space check must use the delta's real need (staged file size + patch), peak RAM must stay modest (state the
   measured peak working set in CI).

## Verification (GitHub Actions; do not run heavy work in the sandbox)
Add `.github/workflows/library-delta-check.yml` (`workflow_dispatch` + push on this branch) with a small console rig
under `.github/parity/LibraryDeltaCheck/`: download from the public release `db-v52` the full `otzarya-unofficial-books-52.db.zst`
(cache by tag) and from `db-v53` the `manifest.json`, `.sig` and `otzarya-unofficial-books-53.db.from-52.patch.zst`; unpack v52;
run the new patch code to produce v53; check the output's sha256 equals the manifest's `sha256` and size equals
`size`; print wall time and PEAK WORKING SET; then run the negative cases: a patch with one flipped byte (must fall back
/ fail cleanly, old file untouched), an old file with one flipped byte (from_sha256 mismatch -> full path chosen), and
an unsupported compression value. Iterate with `gh workflow run` / `gh run view --log` to green. No secrets in commits.

## Process
Small commits. Message: subject, body, `User-facing: improved - Settings: <one plain sentence>` and
`User-facing-he: <same sentence in Hebrew>` (`User-facing: none` for internal-only), ending with
`Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. `dotnet build` of KitveiHakodesh.Core and
KitveiHakodeshService before each commit; `npm run type-check` in `KitveiHakodesh/vue-frontend` for UI changes. Push the
branch and finish with a report: what changed, whether patch-from works in managed code (and how), CI evidence (hash match,
time, peak memory), the negative cases, what is not covered.
