# Release of engine 0.3.5: stages (user, 2026-12-27)

The user's order: release first, ONE thing at a time, every stage saved so that another Claude cloud account can go on, status
reported at every stage. Whoever works updates this file at the end of each stage. Rules and role: `search-engine.md` beside it.
**To go on: take the first stage that is not marked done.**

| # | Stage | State |
|---|---|---|
| 1 | Engine: regex keeps the 2,000 best a word; a regex in one book has no cap; score shares the lists | DONE, on engine master 7c5cf81e |
| 2 | Code for Otzaria: `otzaria/lib` gives the book's lines to the engine before every search path | DONE, on engine master 7c5cf81e (383 Dart tests) |
| 3 | Notes and line reading (#72 item 3) | DONE, on engine master 35ebb36c |
| 4 | Semantic items left from #55: 149, 161, 134, 211 | All four written; library tests pass (`wip/issue-55-rest` d415119, engine side `wip/semantic-035` 4fe2f192). The review's points are being fixed, see "Stage 4: review" below |
| 5 | QA review of stages 1-3, fixes | DONE for 1-3 (two rounds, all points fixed). Stage 4 needs its own |
| 6 | Land 1-3 BEFORE stage 4: tantivy `main` first, then the engine's `master` with its pin (squashed); push-checks and native-windows green. Then stage 4: review, semantic library's `main`, the engine's pin | 1-3 DONE: engine master 7c5cf81e, tantivy main 620179b5; native-windows, shared-index, push-checks green but for `sync` (version number, comes with 0.3.5). Stage 4: library to its `main` first, then the engine with the pin, version 0.3.5 and the speed queries in one push |
| 7 | Measure before / after in one run (below) | Running: search-speed-vs-otzaria 52087079410, v0.3.4 (what Otzaria uses) against the new code, branch `wip/measure-035` (adds the one-book regex queries; land that commit with the next push). Still to measure: combined search with 40 words, how often `truncated` |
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

## Stage 4: review (2026-12-27), being fixed
1. 149 (identical short lines) must not cost more scans than before: keep SCAN_AHEAD (_hybrid.rs), rank and key only the window's share of the
   held candidates; count the scans in a test (window 200: 2, 1,600: 2, all 10,000: 3).
2. In books / generation order no texts are asked for (it would be up to 20,000 before page 1): there `line_hash` covers it; say so in the docs.
3. The ABI history line under 99 (`ranking_books`, `scan_threads` gone, `scanThreads` parameters removed in Dart and C#).
4. After NeedTexts the full-text side is not made again; skipped candidates of rank fusion are not asked for; texts dropped once keyed.
5. 161 is not to be called 7.6.2 parity (the bonus goes to every line of a named book). Tests: a reader of a retired generation; bounds.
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
