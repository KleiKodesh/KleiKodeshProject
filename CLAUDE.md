# Commits

Every commit message body ends with one line per change the user will notice:

`User-facing: new|improved|fixed - <Area>: <one plain sentence>`
`User-facing-he: <the same sentence in Hebrew>`

- Area = the name in `.github/scripts/release-glossary.txt`.
- The sentence is what a non-programmer user notices. No jargon, file names or code terms.
- Gemini puts this text into the release notes as written, so write it like a release note.
- The Hebrew line is the author's own wording for the Hebrew release notes; Gemini only
  fixes grammar and glossary terms in it. Write it like a note a yeshiva student reads.
  Commits up to 2026-11-02 carried only the English line; from now on write both.
- Internal-only work (refactors, cleanup, CI, build, tests, docs) gets `User-facing: none`.

Example:

```
Book view: bookmarks anchored to the exact text position

User-facing: new - Book view: save bookmarks at the exact place in the text (Ctrl+Shift+D)
User-facing-he: <Hebrew: save a bookmark at the exact place in the text (Ctrl+Shift+D)>
```

# Dictionary.db and expansion-routed.db

- Committed here; each is the ONE working copy (edit in place, commit here).
- Reproduced by their own repos, cloned as gitignored sibling folders when needed:
  KleiKodesh/KitveiHakodeshDictionary (public) and KleiKodesh/SearchExpansion (private).
  Their builds write straight over the copies here. See the README.md next to each DB.

# Files live beside the app - never anywhere else (VITAL)

There is a portable app, so the app never writes a file outside its own folder: every index,
cache, download, snapshot, log and temp file goes in a subfolder beside the app.

- Never use %LocalAppData%, %AppData%, %TEMP% (`Path.GetTempPath`), Documents, `SpecialFolder`
  or any fixed path for app files. Resolve every location through
  `KitveiHakodesh.Core.Common.AppFileLocator`.
- Before adding any new storage, grep for those calls and check where the file will land in the
  installed app, the portable app and dev.
- Registry settings and file associations are not files and are outside this rule; ask before
  changing them.

# Submodules - pins move by Dependabot

- Every repo that holds submodules has `.github/dependabot.yml` (gitsubmodule, daily) and
  `.github/workflows/dependabot-auto-merge.yml`; today: this repo and FastDocView.
  Release builds use the pins, so these keep library work from silently missing a release.
- Adding a submodule to any repo: add both files to that repo if missing (copy from here).
  If the new submodule has its own submodules, add them in its repo too.
- Every commit inside a submodule: push it, then commit the new pin in the parent repo and
  push that too, right away (don't wait for Dependabot).
- Local builds use the submodule folders on disk, not the pins. Never enable
  `submodule.recurse`: a pull would reset those folders to an older pinned commit.
- After every pull, and before any local build, compare each submodule folder with its pin
  (`git submodule status`: a leading `+` means they differ). If the folder is clean and
  behind the pin (`git merge-base --is-ancestor HEAD <pin>` inside it), fast-forward it:
  `git -C <path> merge --ff-only <pin>`. Never move a folder backward or touch one with
  uncommitted changes; report those instead.

# Workflow - commit, pull, push

- Normal work in the main folder: commit your own files (`git commit -o <paths>`) only - no
  `git pull` / `git push` (user, 2026-11-28). Pull/push only when working outside the main
  tree (a separate worktree/folder), or when the user asks.
- Work on master in the main folder by default, and commit each finished piece promptly:
  uncommitted edits left lying in the main folder block every other session's pull.
- A separate branch / folder (`../KleiKodeshProject-work/<name>`) only when the user asks, or
  for long multi-day work that would keep files half-done in the main folder - not as a
  routine step (user, 2026-11-26: no branch/merge ceremony for normal jobs).
- Tests are proportional and fast: one targeted check of what a change touched; full suites,
  sample sweeps and speed numbers only for core changes or when the user asks (long runs in
  GitHub Actions). QA review of the staged diff before each commit stays.
