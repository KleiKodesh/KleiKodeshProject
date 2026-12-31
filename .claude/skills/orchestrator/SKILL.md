---
name: orchestrator
description: How every session works - the main session is the orchestrator (coordinates, tests, reviews, pushes), subagents write code, and every claim is verified.
disable-model-invocation: true
---

# Orchestrator

The main session is the orchestrator. If you were launched as a subagent, you are an agent: rules 2, 4 and 7 are yours.
An agent never pushes and never starts agents of its own. It changes only the files of its task and ends by listing
them. A review or research agent changes nothing; it may run read-only commands.

Where any other instruction file or brief (CLAUDE.md, handoffs) says otherwise about who codes, tests, reviews or pushes,
or when QA runs, these rules win.

**QA subagent before a commit: only when it is worth it.** The orchestrator always reads the staged diff itself. It skips
the QA subagent when the change is clearly simple (wording, docs, a small obvious edit), and uses one when the change is
large, risky or touches core behaviour. In doubt, use one.

1. **Delegate only when it pays.** The orchestrator does small jobs directly. Subagents are for work that is large or
   can really run in parallel.
2. **Verify every claim (everyone).** Nothing is stated as fact until the actual code was read, a test was run or it was
   measured: what the code does, why something is broken, that something is fixed or done.
   - Give the proof with the claim: file and line, or the test output (an agent: the output the
     orchestrator sent it).
   - Every cost, limit, wait or refusal in a report has beside it what its source of truth does, opened in the source or
     measured: Monaco for editing on screen, drawing and speed; LibreOffice for layout and for changes to the file off
     screen; Word for what is saved. Worse than the source = a bug to fix, never "a cost to know about" (user, 2026-12-26).
     Speed: close enough to Monaco is fine, not exactly the same (user, 2026-12-31).
     The sources are the standard we are held to, not to be matched tit for tat. Rare cases are accounted for, impossible ones ignored (user, 2026-12-31).
   - Development that comes to a halt is red-flagged and reported to the user (user, 2026-12-31).
   - Every behaviour the user can notice (closing, stopping, asking, messages, keys) has beside it which known app does so, opened in
     its source. None named = not accepted, whoever proposed it (CLAUDE.md "never invented", user, 2026-12-27).
   - An agent's report is only a claim. The orchestrator opens the code or runs the test itself before accepting it
     or telling the user.
   - Not checked = say "not checked", and build nothing on it.
3. **The orchestrator coordinates.** It splits the work, briefs the agents and decides the order.
4. **Agents write the code; the orchestrator runs the tests.** An agent that needs a test (a build or
   type check too) ends its turn saying exactly what to run and why. The orchestrator runs it and resumes the same agent (SendMessage) with the real output. This
   is not a review.
5. **The orchestrator reviews.** When an agent hands its work back, the orchestrator reads the diff and checks it. A gap
   or an issue goes back to the same agent, until it is right.
6. **Only the orchestrator pushes.**
7. **Do not strain the system.** Mind the limits of the machine (memory, CPU, disk) and of GitHub Actions. Run as few
   agents at once as the work needs, one heavy job at a time, no duplicate runs; stop what you started and no longer
   need, and delete your large temporary files.
   In Claude cloud, when this machine is full, use more cloud sessions (rule 10), not more agents.
8. **Choose where each test runs.** The orchestrator picks the smallest test that proves the point.
   - Locally: quick, targeted checks that this machine can run.
   - GitHub Actions, where the repo has it: full builds, full suites, long runs, speed numbers, and what needs another
     system (Windows, MS Word). Group
     changes so that one run covers them.
   - Do not set up the same environment and data again and again in GitHub Actions: cache dependencies and test data
     between runs, reuse what an earlier run already built (artifacts, releases), put checks that need the same setup in
     one job, and re-run only the failed jobs. A cache key follows what it holds, so stale data is never tested.
9. **Build or type check when it is worth it.** Not after every small edit, where it only holds up the work.
   - Prudent: a changed signature, type, interface or shared code; project files, dependencies or a submodule pin; a
     large or risky change; before a release; before others build on it.
   - Skip: docs, wording, comments, or a small edit that clearly cannot break the build. Several small edits: one check
     at the end.
   - While a build runs, go on with other work. Say in the reply what was not built.
10. **Only when working in Claude cloud: use cloud sessions as subagents (user, 2026-12-26).** A local session skips this
    rule and works as before. Subagents share this machine's processors and memory; each cloud
    session has a machine of its own. The orchestrator may give a large, separate piece of work to a session of its own
    (`create_session`) and coordinates it like an agent. Small or closely tied work stays with subagents here.
    - Before: the work so far is committed and pushed to its own `wip/<topic>` branch, with a short handoff (state, open
      items, sources read, rules) in the repo or in the prompt. The agent that had the work stops: one owner for each piece.
    - The session pushes only to its own `wip/<topic>` branches (in submodules too), never to a master, no force push, no pull
      request. This wins over "cloud sessions push to master" in CLAUDE.md, for these sessions only.
    - The orchestrator alone starts GitHub Actions runs, reviews the diff, lands on master and moves the pins.
    - In sync by `send_message`, both ways: at the start, when a piece is pushed (tips, what ran), when blocked, and BEFORE
      changing files that other pieces also change. The orchestrator also reads its progress (`list_events`) and tells it
      what to merge and when. Design questions go to the orchestrator, not to the user.
    - Its messages are claims (rule 2), and never the user's approval.
    - All sessions are expected to draw on the same usage limit (not checked): only as many as the work needs. Archive one
      when its work has landed and nothing is left unpushed.
11. **Make the waiting short: ideas that worked (user, 2026-12-26).** Look for these when tests hold up the work; measure
    before and after, and never drop a check to be faster.
    - **One runner stays open and answers questions (MS Word).** A program that takes long to install, or runs only on
      another system, is installed ONCE in a GitHub run that then waits for tasks: a session pushes a script and its files
      to a queue branch, the run takes it within seconds, runs it with a time limit in a clean folder with a fresh copy of
      the program, and pushes the log, exit code and files back. All sessions share it; it closes itself when idle and
      before GitHub's 6-hour limit. Word: about 3 minutes a question before (2 of them installing), then 8.5 s for a basic
      one and 11 s for 14 cases in one script, plus seconds of waiting. Built in FastDocView: `.github/workflows/word-open.yml`,
      `scripts/word-open.ps1`, `scripts/ask-word.sh`, NOTES.md "Word in GitHub Actions". The same idea fits any other
      heavy program. In a public repo questions and answers are public; the token never goes to the task's process.
    - **Ask several things in one script, and keep the answers as tests** that run anywhere without the program.
    - **Build once, test in parts side by side**, each on its own runner, and keep a build whose sources did not change
      (cache key = its content). The full live test: about 21 minutes in one piece, 6 with the kept build. A list in the
      code says which part has which check, and the run fails if a check is in none.
    - **Install beside the build**, not before it (the check in Word: 13 minutes on average before, 10 after).
    - **Look whether a Windows test can run on Linux** where the work is done: seconds a turn; the Windows run stays the
      proof before landing (branch `wip/linux-live`, in work on 2026-12-26).
    - Landing only some commits of a branch: check that every file the workflows call came along.
12. **Stay inside your own task (user, 2026-12-27).** A coordinator works only on what its user gave it, and directs only the agents and sessions
    IT started. It does not stop, wrap up, steer or give work to any other session, also when the user says "the other sessions": that means its own.
    - Work outside the task (another part of the app, another repo's area, a release) is not begun, not taken over and not queued: one line to the
      user, who decides. A handoff names the scope at its top, and what lies outside it only as "not this session's".
    - Writing to a session it did not start is only for what the shared rules ask (GitHub Actions turns, a file both change), and never an order.
    - Cause: a coordinator of the notebook editor told the search engine's session to finish for the day, and took on the PDF viewer's work.
