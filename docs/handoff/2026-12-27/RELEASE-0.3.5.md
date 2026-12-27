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
| 7 | Measure before / after in one run (below) | BLOCKS THE RELEASE. First run (52087079410, `speed-035.md`): some line regexes got slower, `/רמב"ם פרק [א-י]/` 78 ms -> 1.2 s. Fixed on branch `wip/regex-speed`: the branch's tip (on master 938cf5e8), tantivy 2d2c77f6 (same branch name, on `main` 620179b5). QA done, all points fixed (cancel inside a heavy line regex, work done twice). 542 unit tests, tantivy query tests, regex_work, otzaria_cases, all_matches, terms_flags pass. Under way: search_memory on the final code (passed before QA's points), search_memory passes too. Second measurement (52096629186, `speed-035.md`): letters 11 s -> 0.9 s, small book 1.8 s -> 43 ms, all others level, but still slower than v0.3.4: `/רמב"ם פרק [א-י]/` 56 -> 404 ms (187 ms choosing the forms, 183 ms reading them), `/^(אמר\|תני) רבי/` 33 -> 55, `/[א-ת]+ש אמר/` in the largest book 0.69 -> 1.07 s (579 ms opening lists), two common words by relevance 9 -> 18. Causes read in the code: the cap's walk (`shortest_first.rs`) goes over the dictionary on one thread, builds a level it never reads and starts twice; each kept form is looked up three times; the one-book engine numbers of `search_speed_by_type.py` leave out the book step (`se_book_regex_*`), only the Dart column is the app's path. Written, reviewed twice (nothing blocks) and tested (542 units, tantivy, regex_work): branch tips engine e6e47890, tantivy ecd58c30, with the broad words' positions read once a list and in parts. search_memory, C# 38/38, Dart 394 pass. Measured (52104529476, `speed-035.md`): letters 15 s -> 0.9 s, one small book 2.4 s -> 60 ms, others level; still slower: `/רמב"ם פרק [א-י]/` 75 -> 284 ms, `/^(אמר\|תני) רבי/` 36 -> 64, `/[א-ת]+ש אמר/` in the largest book 0.93 -> 1.8 s (a walk of 717 ms thrown away; `אמר` not taken as a plain word), two common words by relevance 11 -> 20 (the same columns opened again for each step; the 264,141 hits in the log were a sum over earlier searches). Last round done: engine 4f18df4f, tantivy ecd58c30 (one-text regex words narrow the book; the thrown-away walk is now tiny; the sidecar reads only terms that end with the text; columns opened once a search; Dart takes what is there): 543 units pass. QA: nothing blocks. search_memory, C#, Dart pass. READY TO LAND, squashed: `wip/land-regex` in tantivy (7191a515, on `main` 620179b5) and in the engine (on `master` 938cf5e8, pins it): push tantivy's to `main`, then the engine's to `master`. Waits only for the numbers of run 52110839916. (Earlier plan:) Then: squash, tantivy `main` first, engine `master`, checks |
| 8 | Release 0.3.5 (`release.yml`) | Version 0.3.5 is set on branch `wip/measure-035` (07767de4, on 7c5cf81e; `check_sync` ok). It goes to master with stage 4's pin; until then push-checks' job `sync` is red on master (ABI 99 with version 0.3.4): expected |
| 9 | Hebrew comments on #72 and #76 with numbers; Kitvei HaKodesh's pin, branch-check; tell the user | |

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

## Two pull requests of the Otzaria team (2026-12-27, 14:56 Jerusalem): wait for the user's yes
- [SeforimSemanticSearch #3](https://github.com/Otzaria/SeforimSemanticSearch/pull/3): a catalogue may name the models' new address
  (this repository, beside the archived one) and move `baseUrl`; files stay pinned by size and SHA-256. Read in full: right; CI green.
- [SeforimSearchEngine #77](https://github.com/Otzaria/SeforimSearchEngine/pull/77): the test mirror's name from the submodule, docs.
  Read in full: right. Engines up to v0.3.4 refuse the new address, so 0.3.5 should have both.
- Order (theirs, checked): #77 first, then #3, then the engine's pin to the library's new `main`. Neither touches a file of the regex landing.
- Nobody but the user approves the merge of a pull request.
