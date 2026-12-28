# Search engine audits (2026-12-27, engine master e292feae)

## Audit of shortcuts, cores and double work (another session, read only, master e292feae)
Its author opened the code of each; I did not check them. Not measured unless a number is given.
| # | What | Where |
|---|---|---|
| 1 | Combined search and C# WithScores: every hit collected, then all scored in a second pass on all cores (78 ms for 250,061 hits, others 7-20). Score during the scan, as `_ranked_scan.rs` | searcher.rs:3949, order.rs:1807, 1894, _hybrid.rs:1204 |
| 2 | Distance / in-order / text-level negative searches: every word's lists opened again for each chunk of hits and thread (163 ms against 86, old engine) | snippets.rs:2478, _cross_line.rs:1195 |
| 3 | Same-section search reads every word over the whole scope before the first hit (51 ms, 482,400 hits); rarest word first | _same_section.rs:253, 348 |
| 4 | Phrase by relevance: positions read by the search and again by the score; score lists opened again | order.rs:875, searcher.rs:3102 |
| 5 | Phrase / BM25 bound is the clause's full weight, so nothing is passed over (Lucene tests maxFreq first) | tantivy bm25.rs:193, pruned_scan.rs:115, order.rs:835 |
| 6 | Fuzzy's ranked walk copies and hashes every match, then cuts to 2,000 (76-81 ms of work on 4 threads) | tantivy automaton_weight.rs:861, 904 |
| 7 | Leading star: every word holding the letters rebuilt from the dictionary's root, then cut to 2,000 | fm_index.rs:1800, 2130, 2165 |
| 8 | Cross-line pass walks the lists a second time (247 of 300 ms for a common phrase; one read was slower once, run 46339044079) | _cross_line.rs:745, 820 |
| 9 | Grouping by identical text reads and hashes every hit's text again for each search (Otzaria) | otzaria library.dart:113, 741, 904 |
| 10 | `counts()` runs the search again when the texts decide; a declined search may come out as an exact 0 (Otzaria) | library.dart:1022 |
| 11 | C#: a busy database at start sets `_buildFailed` for good (a bug) | SeforimDbFtsIndexCoordinator.cs:154-161 |
| 12 | C#: word windows of every hit made, used only for shown rows | LineIndexAdapter.cs:189, 223 |
| 13 | Line regex position check turns itself off after 1,024 lines when 15 of 16 pass | _line_shape.rs:879, 944 |
| 14 | Phrase scorer starts from the first word, not the rarest | tantivy span_query.rs:325 |
| 15 | User documents: the whole registry rewritten per update (Otzaria) | user_index.dart:435, 485 |
| 16 | After an update of a book the whole index is merged to one segment (1.23 min; re-sort 2.56) and a big word's list is read again per window | merge_updates.rs, inverted_index_plugin.rs:660 |
| 17 | Unmarked alternatives walked a second time; a fixed 500 ms wait after a failed merge | searcher.rs:2445, lines.rs:1476 |
| 18 | A non-integer table-of-contents entry empties a line's text with lenientBookLines (Otzaria) | seforim_sql_db.dart:175 |

**Caps missing by default:** (A) the cap is per alternative, not per word (searcher.rs:2285, options.rs:1164, 1196); (B)
documents index: prefix / wildcard / regex have none, fuzzy only if asked, no truncated flag (documents.rs:720-750); (C)
inline suggestions give up past 1,024 terms a segment instead of keeping the best (inline_suggest.rs:49, 868); (D) scoring
walks quote / vocalized variants uncapped (order.rs:731, 2128). Capped and right: wildcard, fuzzy, word options, grammar, word
regex, part of word.
**Not checked:** the apps' own repos, SeforimSemanticSearch inside, whether tests would notice wasted work.

## The same work done twice (a bug, says the user), worst first
Its author opened the code of every row. "Proper" = a proposal, untested.
| # | What | Where | Proper |
|---|---|---|---|
| 1 | Per-book update: each changed book's delete reads the book column of every line (changed books x 7.9M lines); hosts add lines between the deletes, so they are not joined | lines.rs:1984, 1875, 2703; LineIndexAdapter.BookUpdates.cs:136-155; book_updates.dart:267-285 | All deletes of a commit first, or the kept book -> doc range map (searcher.rs:2000) |
| 2 | Distance / order / text-level negatives: lists read by the scan, opened again per chunk and doc part; cross-line opens them again too (163 vs 86 ms, old) | snippets.rs:2478, 2504; _cross_line.rs:762, 1090, 1195 | Positions from the cursors that found the line |
| 3 | Grouping by identical text: every hit's text read and hashed again per search; in a line regex already read for the check | library.dart:704, 741, 790 | One key per line, once |
| 4 | Relevance past 1,024 places, where hits were passed over: the second scan starts from the first hit. Otzaria's package always reads to the end, so it always pays both | searcher.rs:4149, _ranked_scan.rs every_hit | Keep what the first scan scored, read only the rest |
| 5 | Combined search / WithScores: collected, then read again to be scored (78 ms, 250,061 hits) | searcher.rs:3949, order.rs:1807 | Score in the scan |
| 6 | Relevance: the score opens each word's lists anew; a phrase's positions read twice | order.rs:875, searcher.rs:3102 | Share the TermLists |
| 7 | Relevance + phrase alternatives: the main query's weight built twice, its dictionary walk too | searcher.rs:3258, 4113 | SharedWeight (searcher.rs:395) |
| 8 | Unmarked alternatives and the marked words walked again to tell them apart | searcher.rs:2445 | A sink of their own in the first walk |
| 9 | Combined paging past the first window: the vectors scanned again, up to three times (deliberate) | _hybrid.rs:437-472 | |
| 10 | Index build: each line scanned for edges, for marks, and by the tokenizer | lines.rs:1809-1860 | One scan |
| 11 | `counts()` searches again when the texts decide; two-line hits counted, then located | library.dart:1022, 723 | The engine has the answer (searcher.rs:970) |
| 12 | Grouping by section looks up each hit's line id again | library.dart:757, lines.rs:213 | |
| 13 | A build counts the library's lines several times | LineIndexAdapter.cs:512, BookUpdates.cs:205; index_builder.dart:345, 353 | |
| 14 | Page-sized: short rows' texts read twice; an empty search for the order stamp; window terms located twice | library.dart:840, SeforimDbFtsSearcher.cs:299, snippets.rs:3913 | |
| 15 | Re-sort rereads a big list per window; the FM side file streams the dictionary twice (deliberate, memory) | inverted_index_plugin.rs:660 | |

Looks double, is not: a repeated search, another grouping or scrolling (held results); one walk per word and segment in a
weight; the held second scorer. Not checked: tantivy's columnar merge, C# facets, the C# Otzaria-index builder in depth.

# Each item has an issue and a session of its own (user, 2026-12-27)

The user discusses each item in its own session and decides there; the session works by `AUDIT-SESSION-BRIEF.md`. The sessions are created and wait
for the user's first message. State: open unless the issue is closed.

| Issue | Item | Session |
|---|---|---|
| [#78](https://github.com/Otzaria/SeforimSearchEngine/issues/78) | per-book update delete | [open](https://claude.ai/code/session_017yd73yybKmVWbMrVZu3bEG) |
| [#79](https://github.com/Otzaria/SeforimSearchEngine/issues/79) | merge and re-sort after a book update | [open](https://claude.ai/code/session_017yd73zpWQ8UZJDYD43dK6r) |
| [#80](https://github.com/Otzaria/SeforimSearchEngine/issues/80) | distance/order/negatives read lists again | [open](https://claude.ai/code/session_017yd73v59peJYAYVfj2ZeQP) |
| [#81](https://github.com/Otzaria/SeforimSearchEngine/issues/81) | combined search and WithScores score in a second pass | [open](https://claude.ai/code/session_017yd73vUV213VksXpHCC5Mb) |
| [#82](https://github.com/Otzaria/SeforimSearchEngine/issues/82) | same-section reads every word first | [open](https://claude.ai/code/session_017yd73w1qR4h1T9HupygEKo) |
| [#83](https://github.com/Otzaria/SeforimSearchEngine/issues/83) | phrase by relevance reads positions twice | [open](https://claude.ai/code/session_017yd73vtyfyBR7QUxdA2PJ3) |
| [#84](https://github.com/Otzaria/SeforimSearchEngine/issues/84) | phrase/BM25 bound skips nothing | [open](https://claude.ai/code/session_017yd73vAcz7ngXjJFWnNfuL) |
| [#85](https://github.com/Otzaria/SeforimSearchEngine/issues/85) | fuzzy walk copies every match | [open](https://claude.ai/code/session_017yd73vwykQ4v83tApa1ZWc) |
| [#86](https://github.com/Otzaria/SeforimSearchEngine/issues/86) | leading star rebuilds every word | [open](https://claude.ai/code/session_017yd73zBLFWcYBZ33YYy78N) |
| [#87](https://github.com/Otzaria/SeforimSearchEngine/issues/87) | cross-line pass walks lists twice | [open](https://claude.ai/code/session_017yd73wJhgrbMikDKXqTpjk) |
| [#88](https://github.com/Otzaria/SeforimSearchEngine/issues/88) | grouping by identical text re-reads texts | [open](https://claude.ai/code/session_017yd73yHADiUX87JkKYWbQH) |
| [#89](https://github.com/Otzaria/SeforimSearchEngine/issues/89) | counts() searches again | [open](https://claude.ai/code/session_017yd73wh6aZMEWy63xmijjh) |
| [#90](https://github.com/Otzaria/SeforimSearchEngine/issues/90) | C# library: DB busy at start = failed for good | [open](https://claude.ai/code/session_017yd73zars3nuPNXH8w4Us3) |
| [#91](https://github.com/Otzaria/SeforimSearchEngine/issues/91) | C#: word windows of every hit | [open](https://claude.ai/code/session_017yd73zf8b4obAgJBBf716W) |
| [#92](https://github.com/Otzaria/SeforimSearchEngine/issues/92) | line regex position check turns itself off | [open](https://claude.ai/code/session_017yd73wndCcmmuUDoanasHU) |
| [#93](https://github.com/Otzaria/SeforimSearchEngine/issues/93) | phrase scorer starts from the first word | [open](https://claude.ai/code/session_017yd73zGrtLcWELxFbgiQLS) |
| [#94](https://github.com/Otzaria/SeforimSearchEngine/issues/94) | user documents: registry rewritten per update | [open](https://claude.ai/code/session_017yd73vNh1WuMZJiQyQhaYo) |
| [#95](https://github.com/Otzaria/SeforimSearchEngine/issues/95) | unmarked alternatives walked twice | [open](https://claude.ai/code/session_017yd73zYoqRgPzHNKt1Vuea) |
| [#96](https://github.com/Otzaria/SeforimSearchEngine/issues/96) | fixed 500 ms wait after a failed merge | [open](https://claude.ai/code/session_017yd73vaZthq5p5aECiYtcP) |
| [#97](https://github.com/Otzaria/SeforimSearchEngine/issues/97) | non-integer TOC entry empties the line | [open](https://claude.ai/code/session_017yd73woZmSJv13txR4nbLX) |
| [#98](https://github.com/Otzaria/SeforimSearchEngine/issues/98) | relevance + alternatives: main weight built twice | [open](https://claude.ai/code/session_017yd73xkLKQTvyqNensvU4Q) |
| [#99](https://github.com/Otzaria/SeforimSearchEngine/issues/99) | combined paging scans the vectors again | [open](https://claude.ai/code/session_017yd73whhY3f4D9NRFRMCo7) |
| [#100](https://github.com/Otzaria/SeforimSearchEngine/issues/100) | index build scans each line three times | [open](https://claude.ai/code/session_017yd73vUnNwqR5GAxBWgeXi) |
| [#101](https://github.com/Otzaria/SeforimSearchEngine/issues/101) | group by section looks up each line again | [open](https://claude.ai/code/session_017yd73wwH6xyFU2htZAiQrg) |
| [#102](https://github.com/Otzaria/SeforimSearchEngine/issues/102) | small double work per page | [open](https://claude.ai/code/session_017yd73vEgKNw33eujGCvNkU) |
| [#103](https://github.com/Otzaria/SeforimSearchEngine/issues/103) | cap is per alternative, not per word | [open](https://claude.ai/code/session_017yd73xgkGnTDyij6W4pqcs) |
| [#104](https://github.com/Otzaria/SeforimSearchEngine/issues/104) | documents index has no caps | [open](https://claude.ai/code/session_017yd73vovoeJNeUEpRXDhov) |
| [#105](https://github.com/Otzaria/SeforimSearchEngine/issues/105) | scoring walks variants uncapped | [open](https://claude.ai/code/session_017yd73xna1Wfb7cnyiMT6GM) |

No issue: relevance past 1,024 read twice (fixed, 1fd532ac: the complete order goes on from the first scan's hits); a build counting the library's
lines several times (fixed, 35ebb36c); autocomplete's 1,024 words (the user said ok to leave it).

Changed since the audit, for #79 and #96: engine 007abe70 / tantivy 2ced830 (from the personal folder index session, diff read by the
coordinator, not in 0.3.5): a closed or rolled-back writer cancels its merges at their next check instead of running them to a refused end;
`LineIndex::close_wait` waits for them. A writer opened and closed per batch therefore never gets its policy merges (nor before: they were refused).
