# Release of engine 0.3.5: stages (user, 2026-12-27)

The user's order: release first, ONE thing at a time, every stage saved so that another Claude cloud account can go on, status
reported at every stage. Whoever works updates this file at the end of each stage. Rules and role: `search-engine.md` beside it.
**To go on: take the first stage that is not marked done.**

| # | Stage | State |
|---|---|---|
| 1 | Engine: regex keeps the 2,000 best a word; a regex in one book has no cap; score shares the lists | DONE, on engine master 7c5cf81e |
| 2 | Code for Otzaria: `otzaria/lib` gives the book's lines to the engine before every search path | DONE, on engine master 7c5cf81e (383 Dart tests) |
| 3 | Notes and line reading (#72 item 3) | DONE, on engine master 35ebb36c |
| 4 | Semantic items left from #55: 149, 161, 134, 211 | DONE, tests pass (library, engine, C#, Dart 215) |
| 5 | QA review of stages 1-3, fixes | DONE for 1-3 (two rounds, all points fixed). Stage 4 needs its own |
| 6 | Land 1-3 BEFORE stage 4: tantivy `main` first, then the engine's `master` with its pin (squashed); push-checks and native-windows green. Then stage 4: review, semantic library's `main`, the engine's pin | DONE. SeforimSemanticSearch `main` afea34b (its CI green); engine `master` 938cf5e8 (version 0.3.5, not released): native-windows green; push-checks green. Open: one Dart test, `second writer: lock error ... (issue #31)`, failed once and then passed 12 full runs of 12; error text lost, cause not known; the lock code is not part of this landing |
| 7 | Regex speed | LANDED: tantivy `main` 7191a515, engine `master` 1fd532ac. All local tests pass, QA: nothing blocks. Numbers: last table of `speed-035.md` (run 52110839916). Still slower than v0.3.4 on the first page: quote pattern `/רמב"ם פרק [א-י]/` 79 -> 218 ms, `/^(אמר\|תני) רבי/` 38 -> 69 ms. push-checks and native-windows GREEN on 1fd532ac |
| 8 | Release 0.3.5 | DONE. [v0.3.5](https://github.com/Otzaria/SeforimSearchEngine/releases/tag/v0.3.5) published, run 52155429666 all green, 17 files; built from 02984a35 (both pull requests of the Otzaria team in, library df78f24e), tag a4748615 |
| 9 | After the release | NEXT, see "What is left" |

## What is left (in order, one at a time)
1. DONE (22:20): posted, each point checked against v0.3.5:
   [#72](https://github.com/Otzaria/SeforimSearchEngine/issues/72#issuecomment-8129290052) (answers both messages of Y-PLONI) and
   [#76](https://github.com/Otzaria/SeforimSearchEngine/issues/76#issuecomment-8129290271). Told them plainly: the regex times are of an index
   without notes in the line, the gain with `textParts: true` is not measured, items 2 and 4 of #72 not measured again, 22 open.
2. DONE. Kitvei HaKodesh: pin moved to 02984a35 (8d7a0d2cb, pushed). The app needs no code change: it calls nothing that was removed, sends no
   regex and does not search by relevance. Branch check: run 52164283986, GREEN (service build, selftests, frontend).
3. Watch Otzaria/SeforimSearchEngine for new issues and comments: hourly task set (Sunday-Thursday), in the session that took over (22:03).
4. The audits: 28 issues (#78 to #105), each with its own session where the user discusses and decides; table at the end of
   `search-engine-audits.md`. The coordinator reviews and lands what they push to `wip/issue-<n>`. Still to discuss here: the two slower regexes of row 7.

5. Issue [#106](https://github.com/Otzaria/SeforimSearchEngine/issues/106) (31 bugs from an Otzaria member, 2026-12-29): items 2-10 and 13-24 LANDED, engine `master`
   f567a929 (tantivy `main` b6f9d869), answered in Hebrew. The same tree was green in push-checks (52509264876); speed run 52508343103 against
   c9087ce3: same hits, no slowdown, first phrase search after opening 20 -> 21 ms. Not released, the Kitvei HaKodesh pin not moved.
   - The user accepted (2026-12-29): 5 ranks as without the scope, 7 lists user documents, 27 stays.
   - Known gap: a C# search begun before an update's repack ends and resumed after it can skip or repeat a hit. The full answer is the
     order stamp in `FtsStreamChunk`, sent back to `StreamSearch`: a public API change, to discuss.
   - Kitvei HaKodesh has its own copies of the C# coordinator classes: whether it has bugs 16-22 is not checked.
   - The user's decisions (2026-12-31, "ok on all above"), IN WORK: item 1 as 7.6.2 (`wip/issue-106-rest`, with the C# resume gap below, by an
     order stamp in the public API, and a reading of Kitvei HaKodesh's copies for bugs 16-22); 26; 11, 12, 28-31: the semantic library
     may be changed (`wip/issue-106` there). 25 (33 ms against 5) is
     NOT a slowdown and gets no work (user, 2026-12-31; the rule is in search-engine.md).
   - State (2026-12-31, 03:00 Jerusalem): ALL LANDED but 30, engine `master` 75acf807 (item 1, C# resume by `IndexStamp`, 26, the pin to the semantic library's `main`
     b8fdcd6 with 11, 12, 28, 29, 31), answered in Hebrew. 26 on the full library: about 1.2 s -> 57 ms, 675 hits both (run 52855105986). push-checks on the branch:
     11 of 12 green, lint red for formatting only (two test files and a benchmark), fixed before landing; on `master` 75acf807 push-checks and native-windows-dll-per-commit are green (52858189568, 52858189571).
     30 DROPPED (user, 2026-12-31). Not released, the Kitvei HaKodesh pin not moved.
   - Kitvei HaKodesh's copies: 16-20 no bug, 22 only with the developer variable `FTS_INDEX_PATH`. 21 in another form: `SnippetTexts` answers an empty list on
     an error, and the page keeps the rows without text (`FtsResultRows.cs`, `fullTextSearchSnippets.ts` `remember`). Read, not reproduced; the user is asked.
   - `wip/issue-106`, `-engine`, `-hosts` (engine) and `wip/issue-106` (tantivy) are finished with; deleting them from the cloud does nothing.

6. [#108](https://github.com/Otzaria/SeforimSearchEngine/issues/108) (files an older version left): LANDED, engine `master` 6ff4dc32, the tree of push-checks 52814136385
   (green); answered, left open until Otzaria confirms on a real 0.3.5 index (we only put such files there by hand).
7. Pull request [#107](https://github.com/Otzaria/SeforimSearchEngine/pull/107) (Otzaria's team): DONE our way, engine `master` 8b85a3c2 (`SE_WRITER_NO_MERGE`), answered there
   with the two suggestions for their reports (pieces; search and loading apart). The pull request itself is not merged; they or the user close it.
8. [Otzaria/otzaria#8560](https://github.com/Otzaria/otzaria/issues/8560), "search is slower than the old engine" (0.3.5, 7,319 user documents, 289-1,320 ms until all 100 results):
   cause not known. A measurement with user documents in one piece, in many, and during a merge: `wip/user-docs-speed`. It looks for what a person feels, not for the old engine's times.
   MEASURED (run 52854182888, branch `wip/user-docs-speed`, not on master; 7,300 generated documents, all 100 results, warm): three words with prefixes and suffixes
   313 ms without documents, 577 in 53 pieces, 380 in one piece; one word 155 / 212 / 178. Texts and snippets 6-11 ms: the time is the search. In 53 pieces the extra
   time is in opening the lists (about 115 -> 195 ms) and the pass over two lines (two chunks of about 70 ms, 17 and 9 in one piece); the timing logs are in the artifact.
   After opening, with the file cache empty: 1-2 s in 53 pieces. It fits the reported range but does not prove that cause. DECIDED (user, 2026-12-31): no engine work for this. An index left in
   pieces because the app did not ask for a merge is not an engine bug: the app merges (`UserIndex.update(merge: true)`, the default); a merge the API lacks can be asked for.
   Instant results = streaming; a full sorted list has to be computed. No hacks in the engine to meet unrealistic expectations. Told Otzaria on #106.
   The user no longer wants to go on with this project: start no new engine work unless they ask.
   To suggest to Otzaria: the number of index pieces, and separate times for search and for loading, in their reports. Nothing is posted there.

## Where the code is
Stages 1-3 are on the masters. `wip/regex-cap`, `wip/notes`, `wip/regex-readers` (engine) and `wip/regex-cap` (tantivy) are finished with:
take nothing from them. Trap that happened: a patch of a branch that left an older master takes newer lines back; compare
`git diff --stat <master> HEAD` file by file before landing.

## Stage 1: the design, decided
- Wider than one book: a word pattern keeps its best 2,000 forms (whole word first, beside a quote, then shortest), `truncated` told
  honestly; `max_expanded_terms: 0` = no cap (an option, off by default).
- One book, line regex (`/.../`): dictionary walks limited to 128 steps and 1,024 postings per line of the book; past that a word is
  left out and more lines are checked, never fewer.
- One book, word regex: two steps. `se_book_regex_open / wanted / add_texts / request / free` (C ABI 99): if the walk fits the same
  limit its terms are the answer, else the host gives the book's texts and the regex runs over their words; then ONE ordinary search
  with exactly those terms. A caller that skips this gets the uncapped walk: slower, nothing lost.
- Rejected after review: deciding by the texts after the search (broke combined search, relevance, same section).
- Not measured: the 128, and the reading of a small book (guess: tens of ms per 10,000 lines). Measure in stage 7.
- Known: relevance scores of several words can differ a little when the terms come from the book's texts (order.rs:1991).

## Stage 4: rules
No change of the published vector sets, no index format change, no new cache. 149: identical lines of 12-19 letters do not group.
161: `Best` ignores category and period with a keyed set. 134: `scan_threads` does nothing. 211: old compact / scrub / retire code used
only by tests. 22 (default weights never measured) stays open: needs graded queries. The texts of the items: issue #55, by number.

## Stage 4: review
Two rounds; every point is fixed in the branches (scans counted by a test; books order asks no texts; ABI history line under 99).
Tell Otzaria: in books / generation order identical lines of 5-19 letters stay apart unless the host names `line_hash`.
22 stays open: there is no graded query set in the repos (checked by the agent).

## Commands
Tests (no Word, no Windows): set `CARGO_TARGET_DIR` and `OTZARIA_FAISS_DIR` (as in the engine's CONTRIBUTING.md), then
`cargo test -p engine-tests`; `SEFORIM_LINE_FUZZ=3000,1000 cargo test -p engine-tests --test units -- search::_regex::line_fuzz`;
`cargo test --release -p engine-tests --test search_memory`; in `otzaria/`: `dart analyze`, in `otzaria/demo/`: `dart test` with
`SEFORIM_SEARCH_NATIVE` = the built library (its name must stay `libseforim_search_native.so`); in `engine/tantivy`:
`cargo test --lib span_query`; `dev/release/fmt_ratchet.py e292feae`; `check_sync.py` (asks for the version step while the ABI is 99
and the version 0.3.4: right until stage 8).

Measuring (stage 7): `search-speed-vs-otzaria.yml`, `baseline=e292feaec6cf73f1f85db99817a85550c2cece6f`,
`only=regex-line-end,regex-line-gap,regex-line-quote,regex-line-letters`; plus combined search with 40 words (#72 item 2), very open word
patterns (item 4), how often two-word patterns come out `truncated`, one-book regexes in a small and a big book.
Release (stage 8): version in Cargo.lock (seforim-engine), engine/src/Cargo.toml, otzaria/pubspec.yaml,
kitveihakodesh/lib/KitveiHakodesh.Search.csproj; `check_sync.py`; `release.yml` publish=true. Notes: past the first 1,024 a relevance stream
does not complete by itself (`pull(0, 0)` or ask for all).

## Two pull requests of the Otzaria team (2026-12-27): MERGED, both in v0.3.5
- [SeforimSemanticSearch #3](https://github.com/Otzaria/SeforimSemanticSearch/pull/3): a catalogue may name the models' new address
  (this repository, beside the archived one) and move `baseUrl`; files stay pinned by size and SHA-256. Read in full: right; CI green.
- [SeforimSearchEngine #77](https://github.com/Otzaria/SeforimSearchEngine/pull/77): the test mirror's name from the submodule, docs.
  Read in full: right. Engines up to v0.3.4 refuse the new address, so 0.3.5 should have both.
- Order (theirs, checked): #77 first, then #3, then the engine's pin to the library's new `main`. Neither touches a file of the regex landing.
- Nobody but the user approves the merge of a pull request.
