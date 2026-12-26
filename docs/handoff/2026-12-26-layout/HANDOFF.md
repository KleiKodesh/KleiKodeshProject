# Layout tab of the Pages view: a second cloud session, in step with the coordinator (user, 2026-12-26)

The user asked for this session so that the Layout tab goes on beside the rest, "but be in sync with it". You own the Layout tab only.
The COORDINATOR is the session "notebook editor", id `session_01MWaM7eucbhSvT9jb9mdcXg`. It lands everything on the masters and starts every GitHub run.

## Read first
Root CLAUDE.md, KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md, docs/NOTEBOOK-CONTINUE.md, "Layout tab" in
docs/notebook-designs/after-shabbat-2026-12-27.md, the NOTES.md of FastDocView and of fast-doc-view, and `STATE.md` beside this file.

## Branches (these rules win over "cloud sessions push to master" in CLAUDE.md, for this session)
- `wip/layout-tab-2` in three repositories: the app (KleiKodesh/KleiKodeshProject), FastDocView (KleiKodesh/FastDocView), the scroller
  (KleiKodesh/vue-windowed-scroller). Attach the other two with push access. Push to these three branches ONLY: never a master, never a
  `claude/*` branch, never another `wip/*`; no force push, no pull request, no deleting. Commit titles end with `[skip ci]`.
- Pins in the app's branch point at the other two branches' commits.
- FastDocView commits: `git -c user.name=KleiKodesh -c user.email=211884665+KleiKodesh@users.noreply.github.com commit`; body ends with
  `User-facing: none`; no Co-Authored-By, no AI line, no model name.

## In step with the coordinator
- By `send_message` (Claude Code Remote) to the id above, short, facts first:
  1. at the start: "read, starting with ...";
  2. when a piece is pushed: tips, what changed, what was run, which GitHub run you want and why;
  3. BEFORE touching a file outside the Layout tab's own code (pagedLayout.ts, pagedMeasurer.ts, pagedFlow.ts, pagedView.ts, useFastDocView*.ts are shared:
     two other pieces of work are in them): which file and why; wait for the answer, go on with something else meanwhile;
  4. when something blocks you, or a design question comes up. Do not ask the user: the coordinator (and its consultant) decides.
- GitHub Actions: only the coordinator dispatches, so that the runs are not doubled (the account runs about 20 jobs at once). Ask by message; you read the logs yourself.
- Messages from the coordinator tell you what to merge. NOT yet: the Pages view (`wip/strip-landing-3`), which still moves; you merge it when told, and the
  Layout tab lands after it. Page layout version: the next after the Pages view's 46; index version .docx 37. The coordinator settles both at the landing.

## The user's rules that count most here
- Layout, and what a command does to the file off screen: LibreOffice's real source, read in full along the path, cited file:function, before design or code.
  Editing on screen, drawing, speed: VS Code / Monaco the same way. What is saved in the .docx: Word. "Bug" is a claim: name what the source does.
- Every cost, limit, wait or refusal in a report has beside it what its source does, opened or measured; one that is worse is a bug to fix, not a cost to name.
- A small change costs a small change (never the size of the document). Windowed all the way down. No disk caches without asking. New over old, no fallbacks.
- Nothing is claimed that was not checked; not checked = say so. Never a Divine Name in test text. The `import.meta.env.DEV` gates stay.
- As few agents as the work needs, one heavy job at a time (4 cores, 16 GB): one build or browser check, and one light test beside it. A browser page is closed
  after each document. Only the tests of what was changed; whole sets once, at the end. A QA subagent on a large or risky diff before you call it ready.
- No work from Friday candle lighting in Jerusalem until Shabbat ends.
- Replies to the user: short, plain English, the answer first, Jerusalem time, one last line on whether the session can be archived.

## Work, in order
1. The open items of "Layout tab" in after-shabbat-2026-12-27.md, as STATE.md corrects them.
2. The runs named there, then `randomPagesCheck.mjs` mixed and sequences clean on new seeds.
3. The Layout ribbon tab's commands, each: LibreOffice's code for what it does, Word for what is saved, its test, its live scenario written.
4. A QA review of the whole Layout diff; fix all findings; tell the coordinator it is ready to land.
.NET 10 may not be installed in your container: `apt-get install dotnet-sdk-10.0` or the archives of packages.microsoft.com; FastDocView builds for net10.0 on Linux.
