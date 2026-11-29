# CSharpBackend

## AOT publish runs in GitHub Actions only (user 2026-11-29)

- The native-AOT publish of the service (whole-program compile, many minutes, locks obj\Release
  against every other session's build) runs ONLY in GitHub Actions (release.yml -> Build/build.ps1).
- Locally, publish the service non-AOT, in the background, to your own folder:
  `dotnet publish KitveiHakodeshService -c Release -r win-x64 -p:PublishAot=false -p:PublishDir=<own folder>`
  (JIT, needs the .NET runtime this PC has; as fast as the vite dev build). Use it to stand in for
  the installed service when testing (stop the service, keep a .bak of its folder's exe).
- Never run `dotnet publish ... -r win-x64` with AOT on locally. Local app builds already follow
  this: KitveiHakodeshLib's PublishKitveiHakodeshService publishes JIT into
  bin\LibPayload\win-x64-jit; only GITHUB_ACTIONS=true (or -p:KhsPublishAot=true) publishes AOT
  into bin\LibPayload\win-x64.
- Need a native-AOT service (an installed copy, an AOT-only bug, see below)? Run the
  `Service AOT publish` workflow (.github/workflows/service-aot-publish.yml) and download its artifact.

## AOT traps — the demo/VSTO hosts run the native-AOT service exe; dev runs JIT and hides these

- Every type sent over the wire (and every nested member type) needs `[MessagePackObject]`. `KitveiHakodeshService/Ipc/MsgPack.cs` ends in `StandardResolver`, whose reflection fallback makes an untagged type work in dev and fail silently in the hosts. A wire type in a new assembly also needs that assembly's `[GeneratedMessagePackResolver]` added to `MsgPack.Options`.
- Only `Lucene.Net` is rooted (`<TrimmerRootAssembly>` in `KitveiHakodeshService.csproj`). Adding another Lucene package (Analysis.Common, QueryParser, ...) needs its own root entry.
- Core, FtsLib and DocConvertLib set `IsAotCompatible` (net10.0 leg) so hazards show as build warnings — keep it on, don't NoWarn IL2xxx/IL3xxx.
- Repro a host-only bug in dev: `KHS_EXE=<AOT-published exe>` (publish outside `%TEMP%`).
