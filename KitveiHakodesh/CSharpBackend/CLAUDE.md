# CSharpBackend

## Claude sessions: no long-running work locally - GitHub Actions (user 2026-11-29)

Binds Claude sessions, not the user's own builds (leave the build files as they are).

- A session does not run long jobs on this PC: no native-AOT publish of the service, no desktop
  app / add-in Release build (it AOT-publishes the service itself), no long suites. They lock
  obj\Release and break the other sessions' builds. Quick checks stay local (`dotnet build` of a
  project, `npm run type-check`, the vite dev server).
- Needs one? Run it in GitHub Actions and download the artifact:
  - the native-AOT service: the `Service AOT publish` workflow (service-aot-publish.yml);
  - the whole app / installer: `release.yml` with `test: true` (builds everything, publishes nothing).

## Debug vs Release service - build Debug unless Release is needed

- Debug (app / add-in / KitveiHakodeshLib): the service is a JIT publish (seconds) into
  `KitveiHakodeshService\bin\LibPayload\win-x64-debug-jit\`, run as the build's OWN copy on a private
  pipe `KitveiHakodesh.debug`. It never uses or offers to install the installed service, so a stale
  installed exe can't break it. `KHS_PIPE_NAME=KitveiHakodesh` points it at the installed one.
- Release: native-AOT publish (minutes) into `win-x64\`; the installed service wins when it exists.
- So build Debug for every check. Release only to test AOT / the installed-service path (and then
  per the section above).

## AOT traps — the demo/VSTO hosts run the native-AOT service exe; dev runs JIT and hides these

- Every type sent over the wire (and every nested member type) needs `[MessagePackObject]`. `KitveiHakodeshService/Ipc/MsgPack.cs` ends in `StandardResolver`, whose reflection fallback makes an untagged type work in dev and fail silently in the hosts. A wire type in a new assembly also needs that assembly's `[GeneratedMessagePackResolver]` added to `MsgPack.Options`.
- No assembly is rooted with `<TrimmerRootAssembly>` (Lucene.Net, which needed it, is gone since the catalog and file indexes moved to the search engine). A package that discovers types by reflection needs its own root entry.
- Core, FtsLib and DocConvertLib set `IsAotCompatible` (net10.0 leg) so hazards show as build warnings — keep it on, don't NoWarn IL2xxx/IL3xxx.
- Repro a host-only bug in dev: `KHS_EXE=<AOT-published exe>` (publish outside `%TEMP%`).

## Full-text search = FtsLib over SeforimLibrarySearchEngine (2026-12-02)

- FtsLib's index is `FtsLib/Index/FtsSeforimIndex.cs` over the SeforimLibrarySearchEngine
  submodule (tantivy); parser, tokenizer, snippets and scopes are FtsLib's own code. The SQLite
  FTS5 index, FtsLibTest and the FTS5-vs-tantivy parity / build-speed rigs were deleted after
  full-library parity (116 searches identical); they are in git history before this change.
- The engine DLL comes from the engine repo's `native-<sha>` release, built only for its `master`
  commits: pin only an engine `master` commit, or Core's build fails (no prebuilt DLL).
