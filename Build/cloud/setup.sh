#!/usr/bin/env bash
# What the tests need in a Claude cloud session (Ubuntu): run by the environment's setup script, and by test.py for a part that is missing.
#   Build/cloud/setup.sh [submodules|dotnet|nuget|npm|npm-scroller|npm-zmanim|engine|onnx ...]      nothing named: all
# A part that is there already costs nothing. What takes long is kept outside the checkout (~/.cache/kitvei-tests), so that a fresh clone finds it.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
kitvei="$root/KitveiHakodesh"
cache="${KITVEI_TEST_CACHE:-$HOME/.cache/kitvei-tests}"
mkdir -p "$cache"

dotnet_sdk() {
  if "$HOME/.dotnet/dotnet" --list-sdks 2>/dev/null | grep -q '^10\.'; then return; fi
  curl -fsSL --retry 3 https://dot.net/v1/dotnet-install.sh -o "$cache/dotnet-install.sh"
  bash "$cache/dotnet-install.sh" --channel 10.0 --install-dir "$HOME/.dotnet" >/dev/null
}

submodules() {      # only those not checked out yet: one that is, stays as it is
  cd "$root"
  local missing=()
  for path in KitveiHakodesh/{FastDocView,kleikodesh-zmanim.js,vue-windowed-scroller,CSharpBackend/SeforimLibrarySearchEngine}; do
    if [ ! -e "$path/.git" ] || git -C "$path" submodule status --recursive | grep -q '^-'; then missing+=("$path"); fi
  done
  if [ ${#missing[@]} -gt 0 ]; then git submodule update --init --recursive --depth 1 --jobs 4 -- "${missing[@]}"; fi
}

npm_packages() {    # npm ci only where the lock file changed
  local folder lock
  for folder in "$@"; do
    lock="$(sha256sum < "$folder/package-lock.json" | cut -c1-16)"
    if [ "$(cat "$folder/node_modules/.kitvei-lock" 2>/dev/null)" = "$lock" ]; then continue; fi
    (cd "$folder" && npm ci --no-audit --no-fund --prefer-offline >/dev/null && echo "$lock" > node_modules/.kitvei-lock)
  done
}

scroller_copy() {   # its tests run in a copy: node_modules of its own beside its sources is a second Vue to the app, whose type check then fails
  mkdir -p "$cache/scroller"
  find "$cache/scroller" -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} +
  tar -C "$kitvei/vue-windowed-scroller" --exclude=./node_modules --exclude=./.git -cf - . | tar -C "$cache/scroller" -xf -
}

nuget() {           # the packages of the two test programs, so that their first build only compiles
  export PATH="$HOME/.dotnet:$PATH" DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
  dotnet restore "$kitvei/CSharpBackend/KitveiHakodeshService.Tests" -p:EnableWindowsTargeting=true -p:PublishAot=false -v q
  dotnet restore "$kitvei/FastDocView/FastDocView.Tests" -v q
}

engine() {          # the search engine for Linux, of the pinned commit: a build for tests (quick to build, not for speed numbers)
  local source="$kitvei/CSharpBackend/SeforimLibrarySearchEngine" name
  name="engine-$(git -C "$source" rev-parse HEAD)"
  if [ -n "$(git -C "$source" status --porcelain)" ]; then name="$name-dirty"      # work in it: cargo finds what changed
  elif [ -s "$cache/$name.so" ]; then return; fi
  (
    cd "$source"
    OTZARIA_FAISS_DIR="$(dev/faiss-prebuilt/fetch_prebuilt.sh)"
    export OTZARIA_FAISS_DIR CARGO_TARGET_DIR="$cache/engine-target"
    export CARGO_PROFILE_RELEASE_LTO=off CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 CARGO_PROFILE_RELEASE_OPT_LEVEL=1
    cargo build --release --locked --quiet -p seforim-engine --lib
  )
  rm -f "$cache"/engine-*.so
  cp "$cache/engine-target/release/libseforim_search_native.so" "$cache/engine.part"
  mv "$cache/engine.part" "$cache/$name.so"
}

onnx() {            # ONNX Runtime for Linux, the version the app's project names
  local version
  version="$(sed -n 's/.*OnnxRuntime\.Managed" Version="\([^"]*\)".*/\1/p' "$kitvei/CSharpBackend/KitveiHakodesh.Core/KitveiHakodesh.Core.csproj")"
  if [ -s "$cache/onnxruntime-$version.so" ]; then return; fi
  curl -fsSL --retry 3 "https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/$version/microsoft.ml.onnxruntime.$version.nupkg" -o "$cache/onnx.zip"
  python3 -I -c 'import sys, zipfile; sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read("runtimes/linux-x64/native/libonnxruntime.so"))' "$cache/onnx.zip" > "$cache/onnx.part"
  rm "$cache/onnx.zip"
  mv "$cache/onnx.part" "$cache/onnxruntime-$version.so"
}

part() {
  local began=$SECONDS
  case "$1" in
    dotnet) dotnet_sdk ;;
    nuget) dotnet_sdk; nuget ;;
    submodules) submodules ;;
    npm) npm_packages "$kitvei/vue-frontend" ;;
    npm-scroller) scroller_copy; npm_packages "$cache/scroller" ;;
    npm-zmanim) npm_packages "$kitvei/kleikodesh-zmanim.js" ;;
    engine) engine ;;
    onnx) onnx ;;
    *) echo "setup.sh: no part $1" >&2; exit 2 ;;
  esac
  if [ $((SECONDS - began)) -gt 1 ]; then echo "setup: $1 ($((SECONDS - began)) s)"; fi
}

if [ $# -gt 0 ]; then for one in "$@"; do part "$one"; done; exit; fi
part submodules
running=()
for one in nuget npm npm-scroller npm-zmanim engine onnx; do part "$one" & running+=($!); done
failed=0
for one in "${running[@]}"; do wait "$one" || failed=1; done
exit $failed
