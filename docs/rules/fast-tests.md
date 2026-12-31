Rule 11 of the orchestrator skill in full (moved 2026-12-31, word for word).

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
