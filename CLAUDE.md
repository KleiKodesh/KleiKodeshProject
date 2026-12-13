# Commits

Every commit body ends with one line per change the user will notice:

`User-facing: new|improved|fixed - <Area>: <one plain sentence>`
`User-facing-he: <the same sentence in Hebrew>`

- Area = a name from `.github/scripts/release-glossary.txt`.
- Plain words a non-programmer notices, written like a release note (Gemini copies it as is).
  Hebrew line: the author's own wording, like a note a yeshiva student reads (Gemini fixes only
  grammar and glossary terms).
- Internal-only work (refactor, CI, build, tests, docs): `User-facing: none`.

# Dictionary.db and expansion-routed.db

The ONE working copy of each is committed here (edit in place). Built by their own repos,
cloned as gitignored siblings when needed: KleiKodesh/KitveiHakodeshDictionary (public),
KleiKodesh/SearchExpansion (private); their builds write over the copies here.

# Files live beside the app - never anywhere else (VITAL)

The app is portable: every index, cache, download, snapshot, log and temp file goes in a
subfolder beside the app. Never %LocalAppData%, %AppData%, %TEMP% (`Path.GetTempPath`),
Documents, `SpecialFolder` or fixed paths - resolve through
`KitveiHakodesh.Core.Common.AppFileLocator`, and check where new storage lands (installed,
portable, dev). Registry settings and file associations are outside this rule; ask first.

# Submodules - pins move by Dependabot

- Every repo holding submodules has `.github/dependabot.yml` (gitsubmodule, daily) and
  `.github/workflows/dependabot-auto-merge.yml` (today: this repo, FastDocView). New submodule:
  add both to its parent repo if missing (copy from here), recursively.
- Every commit inside a submodule: push it, then commit + push the new pin in the parent right away.
- Never enable `submodule.recurse`. After every pull and before a local build, run
  `git submodule status`; a `+` folder that is clean and behind its pin
  (`git merge-base --is-ancestor HEAD <pin>`) gets `git -C <path> merge --ff-only <pin>`.
  Never move a folder backward or touch one with uncommitted changes; report those.

# Workflow

- Main folder: commit your own files only (`git commit -o <paths>`), promptly, on master;
  no pull/push unless outside the main tree or the user asks.
- Separate branch/folder (`../KleiKodeshProject-work/<name>`) only when asked or for multi-day work.
  Others' uncommitted edits in the main tree are NEVER a reason to leave it (agents included): work
  beside them. If they touch a file you must edit, first ask the session that owns them (ListAgents /
  SendMessage; none found: ask the user); then commit only your hunks (patch + `git apply --cached`).
- Tests proportional: one targeted check; full suites / sweeps / speed numbers only for core
  changes or when asked (long runs in GitHub Actions). QA review of the staged diff before each commit.

# Verified claims only (VITAL, user 2026-12-13)

Never state anything about the code, data, tools, Chromium, Word or LibreOffice that you did not verify yourself in this session.
Notes, docs, comments, commit messages, handoffs, subagent reports and memory are unverified until checked (read the
code path, run it, measure it). Not checked: say "not checked" and how it could be checked; never pass it on as fact.

# Shabbat (VITAL)

- No work on Friday after candle lighting (הדלקת נרות) in Jerusalem (user, 2026-12-04), nor on Shabbat until it ends.
  Check `TZ=Asia/Jerusalem date` before long runs on Fridays; stop and report before that time.

# Replies

- **Replies: full information, few words** (user, 2026-11-30: "I can't read a megillah for
  each response"). First line = the answer. Then only the facts that matter, as short bullets
  or a small table; numbers, file:line and caveats kept, said once. No restating the question,
  no background the user knows, no narration of steps. More detail only when asked.
