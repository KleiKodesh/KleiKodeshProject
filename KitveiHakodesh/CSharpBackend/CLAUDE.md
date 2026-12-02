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
- Only `Lucene.Net` is rooted (`<TrimmerRootAssembly>` in `KitveiHakodeshService.csproj`). Adding another Lucene package (Analysis.Common, QueryParser, ...) needs its own root entry.
- Core, FtsLib and DocConvertLib set `IsAotCompatible` (net10.0 leg) so hazards show as build warnings — keep it on, don't NoWarn IL2xxx/IL3xxx.
- Repro a host-only bug in dev: `KHS_EXE=<AOT-published exe>` (publish outside `%TEMP%`).

## Full-text search = FtsLib.Tantivy (2026-12-02)

- Core references `FtsLib-Csharp/FtsLib.Tantivy`, not `FtsLib`: FtsLib's OWN sources (parser,
  tokenizer, snippets, scopes) linked unchanged, its SQLite FTS5 index (`FtsLib/Fts5/`) replaced by
  `FtsLib.Tantivy/Fts5/Fts5SeforimIndex.cs` over the SeforimLibrarySearchEngine submodule. A change
  in `FtsLib/Fts5/` no longer reaches the app; it still reaches `FtsLibTest`, `Core.Portable`'s
  default build and the FtsBuildSpeed rig (`CoreFtsLib`). A change anywhere else in `FtsLib/`
  reaches both.
- Same results as FtsLib is the rule: `ftslib-tantivy-parity.yml` (manual run, and on pull
  requests touching FtsLib, Core's full-text code or the engine pin) runs Core's real path on the
  real library on both indexes (FTS5 and tantivy) and fails on any difference. It tests the pinned
  engine (prebuilt DLL); `engine_ref` tests another engine commit, built with cargo.
- The engine DLL comes from the engine repo's `native-<sha>` release, built only for its `master`
  commits: pin only an engine `master` commit, or Core's build fails (no prebuilt DLL).
