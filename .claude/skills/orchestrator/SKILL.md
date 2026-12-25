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
