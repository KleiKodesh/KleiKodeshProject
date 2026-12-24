# Issue #55 triage (t55), code at master 5a002e99

Checked = read the cited code at 5a002e99 myself. "V" = verified the claim in the code; "S" = spot-checked (the cited
code is there and matches the description; not traced end to end). Results-changing fixes get a test.

## 1. Speed and results, measured
1. OWNED-BY-XL
2. OWNED-BY-XL
3. OWNED-BY-XL
4. OWNED-BY-XL
5. OWNED-BY-XL
6. ENGINE-FIX (perf, line regex `/[א-ת]{15,}/` over the 100 ms rule; needs a CI profile first) - search/_regex.rs; count part BY-DESIGN (count = poor feature, ENGINE-REFERENCE.md:1328)
7. NOT-A-BUG (all under the 100 ms rule, CONTRIBUTING "Search speed"; "not slower than 7.6.2" is not a repo rule) S
8. NOT-A-BUG (same; 11-17 ms)
9. NOT-A-BUG (same; cold apart)
10. NOT-A-BUG except pointed `בַּיִת גָּדוֹל` 89 ms (under 100 but over the ~70 ms runner rule): ENGINE-FIX perf, needs profile
11. ENGINE-FIX (perf: same-section `תורה מצוה` 206 ms over budget; items 41/47 are part of it) - search/_same_section.rs, searcher.rs
12. NOT-A-BUG (under budget)
13. NOT-A-BUG (under budget)
14. NOT-A-BUG (under budget)
15. BY-DESIGN (count kept only as a poor feature for Otzaria's API: ENGINE-REFERENCE.md:1328-1333)
16. ENGINE-FIX (perf, line regex over budget; ballot V3 named regex-line profiles) - search/_regex.rs
17. ENGINE-FIX (perf, `$` as "last 3 words" superset; V3 owner) - search/_line_shape.rs
18. ENGINE-FIX (perf, same family as 16/17)
19. NEEDS-DECISION (typo-phrase line differences need a per-line analysis on the full library; parity report says "not analysed yet")
20. BY-DESIGN (expansion cap default 2000 = FtsLib's, one cap across segments, user decision issue #5, CLAUDE.md "Expansion caps"; `truncated` is reported; host may send 0 = uncapped)
21. ENGINE-FIX partly (items 119/122: per-window re-lowering/re-scan in search/_hybrid.rs) + SSS (vector scan cost)
22. SSS (default ranking weights: sem/engine/src/config/profiles.rs:128)

## 2. Query options
23. ENGINE-FIX V - options.rs:884-889: a negative word's `phrase` id is used only for same_section_adjacent; else the words are ANDed anywhere
24. ENGINE-FIX V - options.rs:1379 Alt has no cap; add_alternatives (1577) never wraps Capped
25. ENGINE-FIX V - options.rs:1094 wildcard/`%` get `ignore_quotes` only; plain words are quote-free unless exact_quotes
26. ENGINE-FIX V - term_expansion.rs:105 plain normalize computed and dropped on a marks index

## 3. Term expansion
27. ENGINE-FIX (tantivy perf) S - automaton_weight.rs per-scorer capped walk on one segment
28. ENGINE-FIX (tantivy perf) S
29. ENGINE-FIX (perf) S - term_expansion.rs:2729-2860
30. ENGINE-FIX (perf, small) S - _wildcard.rs pack()
31. ENGINE-FIX (perf) S - searcher.rs:1971-2008
32. ENGINE-FIX (perf) S - searcher.rs:1242-1249
33. ENGINE-FIX (tantivy perf) V - automaton_weight.rs:376 `*slot = walk.next_level()` reads the next level even when the cap fills
34. ENGINE-FIX (tantivy perf) S
35. ENGINE-FIX (perf + cancel) S - fm_index.rs:1692-1701

## 4. Search execution
36. ENGINE-FIX V - searcher.rs HitFilter::passes skips every negative for a crossing pair; text-level negatives (FtsLib distance/order, no-positions proximity) never reach the cross-line pass (only query negatives do)
37. ENGINE-FIX V - searcher.rs:2239 stamp from meta.json (non-live reader), hits from the reader snapshot
38. ENGINE-FIX V - searcher.rs:566-569 Err sets stream=None => is_complete()/exact true
39. OWNED-BY-XL (_cross_line.rs)
40. OWNED-BY-XL (_cross_line.rs)
41. ENGINE-FIX (perf) S - _same_section.rs:90-193 collects sections library-wide under a book filter
42. OWNED-BY-XL
43. OWNED-BY-XL
44. ENGINE-FIX (perf, large: streamed generation order + cross-line) - searcher.rs:3079; touches the cross-line merge (coordinate with xl)
45. ENGINE-FIX (perf, large: streamed catalog order over several segments/peers) - searcher.rs:3079/3121
46. OWNED-BY-XL (needs state kept across chunks in _cross_line::find)
47. ENGINE-FIX V - searcher.rs:2573 same_section::collect(...) and union computed when min <= 1
48. ENGINE-FIX (perf) V - searcher.rs:3233 every slot re-walked per segment (deliberate correctness workaround; a cheaper term-only walk needed)
49. ENGINE-FIX V - searcher.rs:4636 occurrences() read for crossing pairs whose result is skipped
50. ENGINE-FIX (perf) V - searcher.rs:2775 fill_sinks builds full scorers to learn terms
51. ENGINE-FIX (tantivy perf, large) S - span_query.rs / regex_phrase_weight.rs
52. ENGINE-FIX V - _same_section.rs:418 Vec cloned per scorer
53. OWNED-BY-XL (_cross_line.rs)
54. ENGINE-FIX (memory) V - searcher.rs:4505 Source::Hits keeps the whole list while the session copies it
55. ENGINE-FIX (refactor, no behaviour) S

## 5. Order and scoring
56. OWNED-BY-XL (DocUnion in _doc_union.rs; order.rs switch after xl lands)
57. ENGINE-FIX (perf) S - order.rs:1639-1645
58. ENGINE-FIX V - order.rs:707 roots re-normalized on every match_tier call
59. ENGINE-FIX V - order.rs:2481 full sort before truncate

## 6. Regex
60. BY-DESIGN (no caches without the maintainer's OK: impl rules / CLAUDE.md; V11 asks the maintainer only about a last-query term cache)
61. ENGINE-FIX (perf, large) S - _regex.rs:1626-1648
62. ENGINE-FIX V - _regex.rs:1911/1959 doc_freq added only on first insert
63. ENGINE-FIX (perf) S - _regex.rs:1687/1877
64. ENGINE-FIX (perf) V - _regex.rs term sets cloned (walked.get clone, extend, t.clone, iter().cloned())
65. ENGINE-FIX (perf) S - _regex.rs:763-769
66. ENGINE-FIX (refactor) S

## 7. Tokenizer, snippets, find in text, autocomplete
67. ENGINE-FIX (perf) S - snippets.rs:809-895
68. ENGINE-FIX (perf) S
69. ENGINE-FIX (needs a repro test) S - snippets.rs:2372 from_text_words vs the paired-reading reduction
70. ENGINE-FIX (doc) V - locate_many/locate_lines map every error to None (only tests call them; FFI uses try_*)
71. ENGINE-FIX (perf) S
72. ENGINE-FIX (memory) S
73. ENGINE-FIX (perf) S
74. ENGINE-FIX (index build perf) S - tokenizer.rs:1914-1936
75. ENGINE-FIX S - inline_suggest.rs:417/502 reads parts as one text
76. ENGINE-FIX (perf) S
77. ENGINE-FIX (perf) S
78. ENGINE-FIX (perf) S - unindexed_search.rs:125 + tantivy threads

## 8. Index writing and merging
79. ENGINE-FIX V - tantivy wait_merging_thread always Ok; merge_all_in_background returns Ok on a failed merge, so the record is removed
80. ENGINE-FIX S - lines.rs:2121 commit before NoMergePolicy (policy set after the commit)
81. ENGINE-FIX S - open stops a same-process merge
82. ENGINE-FIX V - lines.rs:461 Drop of any handle cancels the shared scheduler's merge
83. ENGINE-FIX V - merge_updates.rs wait() takes `running` out, so is_running/stop see none while it waits
84. ENGINE-FIX V - lines.rs:1238 `replace` swapped off at writer open; rollback/uncommitted close loses the delete_all (documents.rs same)
85. ENGINE-FIX S - resort_and_close leaves the repack record
86. ENGINE-FIX S - sidecar-only failure repeats the repack
87. ENGINE-FIX V - lines.rs:2286 merge_all retries on ANY error 20x, error dropped
88. ENGINE-FIX V - lines.rs:2154-2167 error-text matching
89. ENGINE-FIX S - merge_all ignores one segment with deletes
90. ENGINE-FIX S
91. ENGINE-FIX (build perf) S
92. ENGINE-FIX (perf) S
93. ENGINE-FIX S - DocWriter no collect_garbage after merge_all
94. ENGINE-FIX S - commit error after durable commit
95. ENGINE-FIX (perf) S
96. ENGINE-FIX (perf) S
97. ENGINE-FIX V - tantivy rollback builds a new writer with the default merge policy
98. ENGINE-FIX S - DocWriter::merge_all leaves NoMergePolicy
99. RESOLVED BY REMOVAL (refresh removed: engine d91e74ae, tantivy 6d9961db; KHS commits early instead, measured in app run 51666502228)
100. ENGINE-FIX S - page warmer thread not joined by close_wait

## 9. FM sidecar and small files
101. ENGINE-FIX S - fm_index open validation
102. ENGINE-FIX S - no sync_data before rename for the small files
103. ENGINE-FIX V - merge_updates.rs:59 unreadable record read as a plain merge
104. ENGINE-FIX S - stale write_atomic temp files
105. ENGINE-FIX S
106. ENGINE-FIX S

## 10. C ABI
107. ENGINE-FIX V - ffi.rs:4889 process-wide counter
108. ENGINE-FIX (perf) V - ffi.rs:2774 parsed twice
109. ENGINE-FIX (perf) S
110. ENGINE-FIX V - ffi.rs:2441 cancel recognised by text
111. ENGINE-FIX S - throttle.rs trims every open index
112. ENGINE-FIX S - trimmer thread never ends
113. ENGINE-FIX (doc) V - SE_WRITER_AUTO doc vs lines.rs:1253-1265
114. ENGINE-FIX (perf, small) S
115. ENGINE-FIX (refactor) S

## 11. Combined search
116. ENGINE-FIX S - _hybrid.rs:700 line_regex candidates fused unverified
117. ENGINE-FIX S - options.rs:2141-2152 plain_fusion phrase
118. ENGINE-FIX S - _hybrid.rs:551 excluded fuzzy word flips the order
119. ENGINE-FIX + SSS S (session re-scan per window; scan in the coordinator)
120. ENGINE-FIX S - range applied after top-k
121. ENGINE-FIX S - _hybrid.rs:207 sends a foundational-books query the resolver refuses
122. ENGINE-FIX (perf) S - re-lowering per window

## 12-14. Semantic engine (all in SeforimSemanticSearch; report only)
123-146. SSS (each in sem/...; not edited here)
147-164. SSS (161 also names search/_hybrid.rs:741: the facets path is the coordinator's input; fix belongs with SSS's metadata ranker)
165-169. SSS (169 also ffi.rs:1968-1971: the double hash is inside sem embedding.rs)

## 15. Build pipeline, CI, tools, duplicates
170-173. SSS
174. ENGINE-FIX V - engine/src/Cargo.toml:33 unused unicode-general-category
175. KHS-LIB-FIX S - System.Text.Json 10.0.5 NU1903 (csproj bump)
176. ENGINE-FIX (repo CI) V - release.yml:193 release needs no test result
177. NEEDS-DECISION (load each published library: arm64 Windows/Linux and macOS x64 runners; cost/runner choice)
178. ENGINE-FIX (repo CI) V - hybrid-full-library.yml default db_tag v43 (no keys.olk)
179-181. SSS (its ci.yml / docs)
182. ENGINE-FIX (repo CI) S - 3 workflows build without OTZARIA_FAISS_DIR
183. ENGINE-FIX (repo CI) S
184. ENGINE-FIX (repo CI) S
185. NEEDS-DECISION (dispatching the full-library workflows is a long run: only when the maintainer asks, CLAUDE.md "Quick tests only")
186. NEEDS-DECISION (needs master protection / required checks: a repo setting only the maintainer changes)
187. ENGINE-FIX (repo CI) S - who-may-edit.yml diff base + error handling
188. NEEDS-DECISION (pinning the Rust toolchain/cargo-ndk/onnxruntime: a release policy choice)
189. ENGINE-FIX (repo CI) V - push-checks.yml:121-123 the four wire tests run twice

## 16. C# binding and host library
192. KHS-LIB-FIX S (large: per-book hashes at full build + UpdateChangedBooks path)
193. KHS-LIB-FIX S (large, with 192)
194. KHS-LIB-FIX S
195. KHS-LIB-FIX S
196. KHS-LIB-FIX S
197. KHS-LIB-FIX S
198. KHS-LIB-FIX S
199. KHS-LIB-FIX S
200. KHS-LIB-FIX (perf) S
201. KHS-LIB-FIX (perf) S
202. KHS-LIB-FIX V - WriterHandle.Detach on a closed handle returns the freed pointer (SetHandleAsInvalid keeps `handle`)
203. KHS-LIB-FIX V - borrowed IndexHandle holds no reference on SharedIndexHandle
204. KHS-LIB-FIX S (Dispose waits for an in-flight call)
205. KHS-LIB-FIX S - HybridSearch.cs drops the full-text notices
206. KHS-LIB-FIX S
207. KHS-LIB-FIX S
208. KHS-LIB-FIX S (UserSpaceIndex line id reuse)
209. KHS-LIB-FIX (perf) S

## 17. Code without a caller
210. ENGINE-FIX (dead code) S - lines.rs:837-866, IndexExtension/LineHook (LineHook/IndexExtension were the decision-2 stage-7 hooks: NEEDS-DECISION on removing a public extension point)
211-213. SSS

## 18. Documentation that differs from the code
214. ENGINE-FIX (doc) S
215. ENGINE-FIX (doc) S
216. ENGINE-FIX (doc, tantivy CHANGELOG + ENGINE-REFERENCE) S
217. ENGINE-FIX (doc, tantivy) S
218. ENGINE-FIX (doc) S
219. ENGINE-FIX (doc) S
220-223. SSS
224. SSS (sem/api hybrid.rs) + ENGINE-FIX (doc, search/_hybrid.rs:249-252)
225. ENGINE-FIX (doc) S (+ lib/SearchSession.cs doc: KHS-LIB-FIX)
226. ENGINE-FIX (doc/CI) S - rust-version 1.88 vs ort rc.15 (1.92)
227. ENGINE-FIX (doc) S
228. ENGINE-FIX (doc) S
229. ENGINE-FIX (doc) S
230. ENGINE-FIX (doc) S
231. SSS
190-191. SSS (sem/engine/src/distribution)
