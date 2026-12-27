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
1. Post the Hebrew comments: drafts in `posts-035.md`. Check each point against tag v0.3.5 first. On #72 answer Y-PLONI too:
   - [18:13 UTC](https://github.com/Otzaria/SeforimSearchEngine/issues/72#issuecomment-8127121512): asked for the library's df78f24 in 0.3.5: it is in.
   - [18:47 UTC](https://github.com/Otzaria/SeforimSearchEngine/issues/72#issuecomment-8127803497): their decision: notes stay inside the line (`textParts: true`);
     the cost of `withNotes` in a regex is known and accepted, not blocking. So no work on separate note books.
   - #76 is closed already; the comment only tells how to use it.
2. Kitvei HaKodesh: move the pin `KitveiHakodesh/CSharpBackend/SeforimLibrarySearchEngine` from dfc94baa (v0.3.4) to 02984a35, the
   commit with green native-windows (the tag's own commit only adds hashes; no native-windows run was seen on it). Check what the app must
   change for ABI 99 (`scanThreads` removed, one-book regex step), then branch-check, and tell the user.
3. Watch Otzaria/SeforimSearchEngine for new issues and comments.
4. Later, slowly, each discussed with the user first: `search-engine-audits.md`; speed left: the two slower regexes of row 7.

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
