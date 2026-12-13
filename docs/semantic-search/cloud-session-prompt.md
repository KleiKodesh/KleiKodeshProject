# Cloud session prompt: semantic search ("חיפוש סמנטי") with Pardes / Otzaria / Zayit vectors

You are working on KleiKodesh/KleiKodeshProject (master), the KitveiHakodesh desktop app: C# (.NET 10 +
net48) service and Core, Vue 3 frontend, and our own Rust search engine in the submodule
`KitveiHakodesh/CSharpBackend/SeforimLibrarySearchEngine` (repo KleiKodesh/SeforimLibrarySearchEngine,
tantivy-based, C ABI `seforim_search_native.dll`). This is multi-day work: do it on a branch
`semantic-search` in the main repo and in the engine submodule; never push to master without the user's OK.

Read first, and follow them: root `CLAUDE.md`, `KitveiHakodesh/CLAUDE.md`, `KitveiHakodesh/CSharpBackend/CLAUDE.md`,
`KitveiHakodesh/CSharpBackend/SeforimLibrarySearchEngine/CLAUDE.md` (engine rules: Rust = capabilities, hosts =
usage; ABI version bump rule; README kept current; QA subagent before every commit; no AI co-author line in the
engine repo), `SeforimLibrarySearchEngine/USAGE-CAPABILITIES-API.md` (governing design) and
`docs/permissions/pardes-model/README.md` (model permission + license; attribution is required).
Key rules: all app files beside the app (`AppFileLocator`, never %APPDATA%/%TEMP% for our own files);
long builds/runs in GitHub Actions, not locally; commit lines `User-facing:` / `User-facing-he:`; type check only
`npm run type-check`; every window alike (`useHostWindow()`).

## Goal (user's decisions, 2026-12-08)

1. A new tab in the search options named **"חיפוש סמנטי"** (semantic search). In it the user:
   - sees which library is in use (Otzaria, Zayit or Pardes) and which model + vectors fit it;
   - gets existing model/vectors DETECTED automatically (Otzaria's `%APPDATA%\otzaria\vectors`, a Pardes install's
     `pardes.vec.lucene` + `pardes-model` beside its seforim.db, our own folder) and used in place, no copy;
   - otherwise downloads them, choosing where to store them (default: a folder beside the app via AppFileLocator);
   - sees download progress, size, free space, and status ("N new lines not covered yet");
   - can grade results (feedback, below).
2. **Use whatever engine/vectors are available for the user's DB**, or offer to download the needed ones:
   - Otzaria seforim.db -> Otzaria's vector sets (Otzaria/SeforimLibrary releases `vectors-qa491-v<N>-...`,
     family `otzaria/Meivin-Embed-QA491-native256`, latest v42 2026-12-07, ~1.9 GB, base + delta `.oxv.zst`)
     with query model release `model-meivin-qa491-int8-v1` in Otzaria/otzaria-semantic-search
     (`query.int8.onnx`, `tokenizer.json`, `model.json`, `INFERENCE_CONTRACT.json`).
   - Zayit or Pardes seforim.db (kdroidFilter/SeforimLibrary schema) -> Pardes's pack (efrul/Pardes releases
     `semantic-<pack>-<library>`, latest `semantic-8-v3-20261012193827`: `pardes.vec.lucene.zip` 1.78 GB,
     `pardes-model.zip` 172 MB, manifest). Line ids are stable across SeforimLibrary releases, so a pack fits
     every Zayit/Pardes library (verify this claim on a real DB pair in CI before relying on it).
3. **Pardes as a third library preset** beside Otzaria and Zayit, full support from the DB down (catalog, text,
   search index, everything Zayit gets). Desktop Pardes's DB location, in this order:
   - env var `SEFORIMAPP_DATABASE_PATH`;
   - registry `HKCU\Software\JavaSoft\Prefs\io\github\efrul\pardes`, value `database_path` (java.util.prefs
     escaping: an uppercase letter is stored as `/` + letter; decode it);
   - default `%APPDATA%\io.github.efrul.pardes\databases\seforim.db`;
   - a user-chosen folder gets a `Pardes library` subfolder; Pardes may also point at desktop Zayit's DB in place
     (`%APPDATA%\io.github.kdroidfilter.seforimapp\databases\seforim.db` or Java prefs root `database_path`).
   Source: efrul/Pardes `branding/pardes/kotlin/.../branding/Brand.kt`, `BrandInfo.kt`, `BrandLibraries.kt`,
   `SeforimApp/src/jvmMain/.../framework/database/LibraryLocation.kt`. Find the existing Otzaria/Zayit preset code
   in KitveiHakodesh (grep `kdroidfilter`, `Database` registry setting, the DB path order) and add Pardes there.
4. **Always up to date**: on start and on every library change, check for newer vectors/models (Otzaria: highest
   `vectors-qa491-v<N>` matching the library version, delta chain when available; Pardes: GitHub releases API,
   fallback `https://efrul.github.io/Pardes/semantic.json`, highest pack with format <= supported, prefer the build
   on the same library). Verify sha256 (parts + whole), unpack to staging beside the target, swap at next start
   with rollback on failure. Use delta/update files when the installed version matches `from`, else full.
   After a library update, report lines without vectors until a new pack arrives; the search index already
   follows library updates.
5. **Feedback** (the model author's request, see the permission README): grade buttons on semantic results
   (0 not relevant / 2 relevant / 3 exactly it) and an opt-in send to `https://pardes-feedback.pardes.workers.dev/`
   `POST /v1/packages`. Format from efrul/Pardes `feedback-service/src/index.js`, `src/package.js` and the client's
   `FeedbackPackage.kt`: `{format:1, app, sender:<uuid>, sentAt, appVersion?, library?, publish?, grades:[], searches:[], daf:[]}`;
   grade `{query, search, model?, source?, scope?, bookTitle?, heRef?, docId?, grade}`. Use app name
   "KitveiHakodesh" (ask the user if unsure), a random sender uuid stored beside the app, explicit consent, and a
   "delete my data" action (`DELETE /v1/senders/{uuid}`). Never send without consent.
6. **Credit** the model author (CC BY 4.0 model; pack 8 vectors CC BY-NC 4.0) in the tab and About; keep the
   NOTICE file beside the downloaded model.

## What exists today (verified 2026-12-08)

- Rust engine: semantic + hybrid search complete over Otzaria's `.oxv` sets: crate `seforim-vectors`
  (`chunker.rs:158` `Chunker::pardes()`), `otzaria-compat/src/semantic.rs` (trait :170, impl :309),
  `hybrid.rs:465` `hybrid_session`. C ABI (ABI 52) exports in `engine-ffi/src/lib.rs:2239-2742`
  (`se_vectors_*`, `se_semantic_search`, `se_hybrid_*`, `se_oxv_*`, `se_vectors_install/compact`) and
  `engine-ffi/src/semantic_aux.rs` (passages, coverage, live keys). Feature `otzaria` is on by default; the
  shipped DLL has it. The engine never runs a model or reads SQLite: the host supplies the query vector and
  raw rows on `need_rows`.
- Dart package has the reference host: `dart/seforim_search/lib/src/meivin_embedder.dart` (normalization 1/2,
  `query: ` prefix for Pardes, tokenizer), `vector_set.dart` (install), `semantic_passages.dart`.
- C# package `csharp/SeforimSearch.Engine`: NO semantic bindings (deliberately removed; README.md:2213 says
  C# covers only what KHS uses). The user has now asked for semantic search in KHS, so add the bindings and
  update that README rule + `USAGE-CAPABILITIES-API.md` + engine CLAUDE.md in the same commit.
- KHS service/Core: nothing semantic. `KitveiHakodesh.Core/Nakdan/NakdimonModel.cs` runs ONNX with a MINIMAL
  ONNX Runtime 1.28 build (Nakdimon ops only): the transformer query models need a fuller runtime (NuGet
  `Microsoft.ML.OnnxRuntime`, no copied DLLs). Vue: nothing.

## Pardes's format (study done 2026-12-08; sources in efrul/Pardes,
`S = SeforimApp/src/jvmMain/kotlin/io/github/kdroidfilter/seforimapp/features/search/semantic`)

- Lucene 10.5.2, codec `Lucene104Codec` subclass, `Lucene99HnswVectorsFormat(M=16, beam=100)`, force-merged to one
  segment (`S/VectorIndexBuilder.kt`). One doc per line: stored+IntPoint `line_id`, `book_id`; one
  `KnnByteVectorField` `vec` (other books) or `vec_base` (isBaseBook=1), disjoint. COSINE, dim 384,
  4,817,891 vectors, int8 per-vector max-abs quantized (`q = round(v*127/max|v|)`, `S/OnnxEmbeddingProvider.kt`).
  Commit userData: `pardes.model`, `pardes.dimension`, `pardes.lines`, `pardes.dbRelease`.
- Query: cleaner `pardes-clean-1` (`S/OpenModelCleaner.kt`; our Dart port `meivinPardesClean`), prefix/limits
  from `pardes-model.json` (`queryPrefix`, `queryMaxTokens` 128, `output`, `hybridDenseWeight`; `S/OpenModelSpec.kt`),
  HF tokenizer (`S/HfTokenizer.kt`), ONNX inputs `input_ids`, `attention_mask` (int64). Format-2 joint model:
  `S/JointEmbeddingProvider.kt` (two parts, L2 + sqrt(weight), concat 1152, `projection.f32` 384x1152, L2,
  int8). KNN k=150 per field, max score per doc; exact scan for small filters (`IndependentSemanticSearch.kt`
  EXACT_LIMIT 100k, EXACT_SHARE 1/8). Fusion RRF K=60, 150 per side, weights and bonuses in
  `S/HybridSearchEngine.kt:582-660`.
- Updates: `S/pack/SemanticPack.kt` (tag regex, manifest fields `formatVersion, file, size, sha256, parts, pack,
  model, dimension, modelFormat, bases, license, library, lines, passageTable, updates[]`),
  `S/pack/SemanticPackReleases.kt:95-131`, `S/pack/SemanticPackInstaller.kt`, `S/pack/PendingSemanticPack.kt`,
  `SEMANTIC_SEARCH.md:167-169`.

## Work plan (in this order; commit each finished step)

1. **Engine: read Pardes's Lucene vectors directly** (the risky part; do it first and report the measured
   result before building on it). Generic capability in Rust (no Pardes names in the core; a reader for
   Lucene99 flat vectors `.vec/.vemf` incl. IndexedDISI ord->doc, the stored fields or points needed for
   `line_id`/`book_id`, compound `.cfs` if used, codec header/footer checks) plus exact integer cosine scan
   with per-row norm, and a book filter, behind the existing semantic/hybrid session so both set kinds work the
   same. Download one real pack in a GitHub Actions workflow to test it (NetFree on the user's PC blocks Actions
   artifacts: print key results into the log). If reading stored fields proves impractical, stop and report
   the alternatives (e.g. a one-time converter on Lucene 10.5.2 in Actions) to the user before choosing.
   Bump the ABI per the engine rules. Prove the line-id claim: sample N lines' vectors vs freshly embedded text
   from a SeforimLibrary DB release.
2. **C# bindings** in `SeforimSearch.Engine` for vectors open/info/install/compact, semantic search, hybrid
   session, passages, rows supply; NativeAbi in sync.
3. **Core**: library detection (Otzaria / Zayit / Pardes) + the Pardes DB preset; query embedders ported from
   Pardes (`OnnxEmbeddingProvider`, `JointEmbeddingProvider`, `HfTokenizer`, `OpenModelCleaner`) and Otzaria
   Meivin (Dart `meivin_embedder.dart`), each tested against the reference vectors; asset locator entries;
   downloader/installer/updater (sha256, staging, swap at start, rollback, deltas); feedback client.
   Row supplier answering `need_rows` from seforim.db (raw bytes as stored, see engine CLAUDE.md "Vector text check").
4. **Service RPC** (`KitveiHakodeshService/Ipc/Dispatcher.cs`): semantic search, hybrid page/window, status,
   install/update progress, feedback send/delete. Every wire type `[MessagePackObject]` (AOT trap).
5. **Vue**: the search-options tab described above, result view with passage highlights and grade buttons,
   i18n both locales, settings listing, all windows alike.
6. **Updates on start / library change** wired end to end.

## Rules for reporting

- Answer the user in English, short. First line = the result; then facts with file:line and numbers.
- Never call a step done with untested gaps; test in the real app path (Release build via GitHub Actions
  `release.yml` with `test: true`).
- If a decision belongs to the user (license wording, app name in feedback, default storage folder, enabling
  sending), ask; do not guess.
- Engine Hebrew text and model outputs: keep raw Hebrew out of logs you report (a filter on the user's
  network breaks on it); refer to it by file:line or unicode escapes.
