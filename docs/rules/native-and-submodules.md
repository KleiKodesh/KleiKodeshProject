Moved from the root CLAUDE.md, 2026-12-31, word for word.

# Native DLLs ship beside the app - no installed runtime (VITAL, user 2026-12-21)

- Windows 10 or later only (user, 2026-12-22; the installer refuses older). The app never relies on an
  installed Visual C++ redistributable. The search engine's
  `seforim_search_native.dll` imports `vcruntime140`, `vcruntime140_1`, `msvcp140`, `vcomp140`; they ship
  beside it (service folder, x64), fetched by Core's csproj (`FetchEngineVcRuntime`) from the engine's
  `native-<pinned sha>` release, which copies them from the Visual Studio that built the DLL.
- `onnxruntime.dll` (semantic search, nikud) ships beside it too: Core's `OnnxRuntime\`, our own x64 build
  with the static MSVC runtime (`onnxruntime-native.yml`), so it needs no redistributable. The engine has no ONNX.
- Any new native dependency: ship it beside the file that loads it and keep
  `.github/scripts/check_native_imports.py` green (branch-check.yml, release.yml scan every output).

# Submodules - pins move by Dependabot

- Every repo holding submodules has `.github/dependabot.yml` (gitsubmodule, daily) and
  `.github/workflows/dependabot-auto-merge.yml` (today: this repo, FastDocView). New submodule:
  add both to its parent repo if missing (copy from here), recursively.
- Every commit inside a submodule: push it, then commit + push the new pin in the parent right away.
- Never enable `submodule.recurse`. After every pull and before a local build, run
  `git submodule status`; a `+` folder that is clean and behind its pin
  (`git merge-base --is-ancestor HEAD <pin>`) gets `git -C <path> merge --ff-only <pin>`.
  Never move a folder backward or touch one with uncommitted changes; report those.
