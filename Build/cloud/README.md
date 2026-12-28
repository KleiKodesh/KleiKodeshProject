# Tests in a cloud session (Linux)

`Build/cloud/test.py` is the one command. It prepares and builds only what the named test needs, and only when its sources changed.

| You changed | Run | Time, built already (first build) |
|---|---|---|
| anything | `Build/cloud/test.py changed` | what the changed files need |
| one frontend file | `Build/cloud/test.py ui tabStore` | 3 s (nothing is built) |
| frontend types | `Build/cloud/test.py types` | 25-35 s |
| the service | `Build/cloud/test.py service fts-scope` | 1 s (+ 45 s) |
| the document library | `Build/cloud/test.py docs table-edit` | 1 s to 3 min a mode (+ 20 s) |
| what the user sees in the editor | `Build/cloud/test.py live notebook-text --only <check>` | minutes (+ 1 min) |
| several parts | `Build/cloud/test.py types + ui tabStore + service fts-scope` | |
| everything but live | `Build/cloud/test.py all` | about 8 min |

`Build/cloud/test.py list` names the tests. A name or `--only` that matches no test is a failure, never a pass. Times: 4 processors, 2026-12-28.

- `Build/cloud/setup.sh` fetches what is missing (.NET 10, submodules, npm and NuGet packages, the search engine built for Linux, ONNX Runtime).
  `test.py` calls it for the parts a test needs. The cloud environment's setup script runs it whole (under 3 minutes from nothing), so a new session starts with it done.
- The engine is built for its pinned commit without the release's optimizations: right for tests, never for speed numbers.
- Never `npm ci` inside `vue-windowed-scroller`: a second Vue beside its sources breaks the app's type check. `test.py scroller` uses a copy.

## Only on Windows: GitHub Actions
`NOT CHECKED` in the result is not a pass. Green here is no proof before a landing.

| What | Workflow |
|---|---|
| service build and all selftests, the NTFS journal among them | `branch-check.yml` |
| the editor in the real app (WebView2, AOT, file locks, fonts) | `notebook-live.yml` |
| the desktop app itself, PDF opening | `hosted-rig.yml` |
| our saved files in real MS Word | FastDocView `docx-package-save.yml`, `word-open.yml` |
| document tests with LibreOffice, Windows fonts | FastDocView `harness.yml` |
| speed | `speed-audit.yml`, `notebook-live.yml` (beside Monaco) |
| installer, docking | `installer-ui.yml`, `docking-live-check.yml` |

Not covered on either side by `test.py`: searching a real library (no `seforim.db` here; `library-search-check.yml`), the engine's own Rust tests (its own repo).
