> Old session's machine only: heavy.sh and the /home/user/work folders are not in the repo.

# Machine and queue rules (coordinator, 2026-12-23) - until page breaks, Layout and Replace All have landed
Machine: 4 cores, load was 57. Priority: a85804745460d942b (breaks), a0b817a185914ad3a (Layout), aa7b4d5dec99de2cb (Replace All).
Everyone else:
1. Every build, test, type check, browser or soffice run through /tmp/claude-0/s/404248298098/scratchpad/heavy.sh <command> (two at a time for all, low
   priority). It may wait: run it in the background and read or write meanwhile. Never start a second one beside it.
2. No compiler or server left running: dotnet with -p:UseSharedCompilation=false -nodeReuse:false; stop your own dev servers, browsers and
   VBCSCompiler when a step is done (only ones you started, by pid).
3. Prefer reading source, designs and code now; builds only when there is something to prove.
GitHub: a push that needs no page checks ends its commit subject with [skip ci]; runs are then started by hand, only for a tip you mean to land or a
probe you need. Cancel your own runs when a newer commit replaces them. One Word probe run with all your cases, not several.
Priority agents: at most two heavy local runs at once each; close the servers and compilers you no longer use.

CANON 2026-12-23 (root CLAUDE.md on master, "A small change costs a small change"): an ordinary action works in proportion to what changed plus what is on screen, never to the document or everything after the change. Keep and shift, never drop and read again. Every design says for each action what its work is proportional to; every QA treats a breach as a bug.

WORD PROBES (2026-12-23, after two GREEN runs whose cases had failed): green is no proof. A script FAILS (exit 1) when any case fails, prints "CASES made n of m" at its end, and
a fact from Word is cited with run id AND case name, after its author has seen that case's output in the log. Wait for a busy Word (message filter), a fresh Word when it hangs.
Every author of a probe goes back over the runs they cite today. Checkers open the log of a cited run.
Take FastDocView 55037a08 (wip/probe-fails) into every branch that asks real Word (word-open.yml, scripts/ask-word.sh): the step then fails by itself. Print "CASE <name>" at the start, "CASE <name> made" when it is
done (also after a second try), "CASE <name> FAILED: why", and at the end "CASES made n of m".

MASTER MOVED (2026-12-23): FastDocView master = c2e7d99f (typing after a save is its own undo step). Merge it into your branch before your last runs.

LOCAL QUEUE (2026-12-23, 4 processors, 15 waiting): heavy.sh is first come first served now. NEVER a timeout around it (the waiting is killed and you begin at the back): run it in the
background, timeout inside. Compile checks: add -p:RunAnalyzers=false -p:TreatWarningsAsErrors=false -f net10.0 and ONE build for all you want to run (the full build is GitHub's).
Browser checks and dev servers go through heavy.sh too, stop yours when done; whole suites only in GitHub. One waiting command per agent.

FEWER AGENTS (the user, 2026-12-23: "18 agents is a bit much"). WORKING: a85804745460d942b page breaks, a0b817a185914ad3a Layout, aa7b4d5dec99de2cb Replace All, a8360e308a6465be4 undo, ab0f92df9247e4dc4
fidelity, aeba5a3e1bb4a3243 part-steps. All others are PAUSED until the orchestrator writes to them: do not message a paused agent (it would start again); put questions for it into its design file.
Checkers and QA: only when a piece is about to land.
Also WORKING: the light jobs + KitveiHakodesh UI agent (branch wip/ui-light, worktree /home/user/work/ui-app): picture-only paste, audit rows 3 and 10, app UI outside the ribbon.

"BUG" IS A CLAIM (user, 2026-12-23): the full rule is in CLAUDE.md on app master, "Two sources of truth". Read the source that decides first: LibreOffice for what a command does to the document and
for layout, VS Code for editing, rendering and speed, real Word for what is saved. Does it the same: not a bug, it stays. Every task, report and QA review has the line "LibreOffice (or VS Code / Word)
does: <what>, <file:function>". Got a task without it: look it up first; ask the orchestrator only if the source does not settle it. Word alone does not prove a command or layout.
Not covered: a crash, text lost through our own error, slowness, a breach of our own rules.

## GITHUB RUNS: ONLY THE ORCHESTRATOR STARTS THEM (user, 2026-12-23; overrides everything above and any brief or repo note that says "dispatch ...")
- No agent starts, re-runs or dispatches a workflow, the Linux quick build included, nor pushes something that starts one.
- Need a run? Push the tip, then message main: repo, branch, full tip, which workflow and inputs, the ONE question the run answers, and whether you are blocked without it. Ask once for all you need, on a tip you do not mean to change.
- main decides: starts it, joins it with others' checks in one run, or says no. main sends you the run id; you read the log.
- Runs already going: let them finish; cancel your own when its tip is replaced.
- Compile checks: ask for "quick build" (FastDocView, Linux, under 1 minute; the branch needs FastDocView master 948c48e0 merged in). Do not build on this machine what it can build.
- On the quick build `--editing` stops early (documents missing), so it proves nothing about the journal: give new checks a mode of their own that makes its documents.
- Between versions: only the check that covers what you changed. The full set runs once, on the tip that lands.
- quick build proven on both sides (51449660735 green; 51450052299 red as it must be). On Linux `--editing` always fails ("fields-v1.docx present" and others: files the runner does not have): do not ask for it there.
- Costs measured: Word probes about 2 minutes to install Word, then seconds of work: collect cases into ONE probe. Golden: up to 15 minutes of fonts on EACH of its machines. Harness: 4-5 minutes of setup without the fonts (fonts=false unless a font check is needed).
