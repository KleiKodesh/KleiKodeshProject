# Moving work to a cloud session (user, 2026-12-13)

When the user says "switch / move to a cloud session", do the WHOLE handoff in one pass, no asking per step:
1. Stop own subagents: each commits (WIP branch if it doesn't build), pushes, and writes "Status / next step".
2. Push everything (master, submodule masters, work branches); dispatch branch-check.yml.
3. Write the handoff as a FILE in the repo the cloud session works in (e.g. `docs/<TOPIC>-HANDOFF.md`), never
   only in chat, and import it with an `@path` line in that repo's ROOT CLAUDE.md (reloaded after every
   summary). It must hold, besides the task steps:
   - everything the user stressed in the conversation, plus the rules from local memory the cloud can't read:
     claim only what was checked; no caches; windowed all the way down; never a Divine Name in test text;
     VS Code dogma for editor/viewport work (KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md); long runs only in
     GitHub Actions; QA subagent (default model) on each diff; exact commit-line format
     (`User-facing: ...` + `User-facing-he: ...`, or `User-facing: none`);
   - branch/pin rules that MATCH the root CLAUDE.md: cloud sessions push to master only (never a `claude/*` branch in
     this repo); submodule pins move only to commits on the submodule's master. A PR flow that needs
     otherwise must be explicitly approved by the user and say so in the handoff;
   - work continuously, test live in GitHub Actions, and never get stuck: if a step fails or can't be done,
     say so in one line, fix or re-run (state which workflow/inputs), and continue;
   - end each report with the archive line.
4. Clean up the PC: own worktrees/scratchpads; others' folders only after asking their sessions.
5. Give the user one message: a short launch prompt ("confirm the handoff file is loaded by quoting its key
   rules, then do its tasks in order") and the steps (claude.ai/code -> repo -> branch -> environment with
   github.com network access -> paste -> check the first answer quotes the rules). Tell them a cloud session
   cannot message a local session back: its replies are read at claude.ai/code; don't accept its
   "reach your other sessions" card while the user has no trusted devices.
Before handing over, review the handoff against this list yourself; it must need no fixes.
