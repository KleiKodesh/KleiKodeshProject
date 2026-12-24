# Variant (b) for fts-refresh-vs-commit.yml: FtsSeforimIndex.BuildLines commits at 20,000 lines and then every
# 250,000 lines, and never refreshes (the refresh branch is kept but never taken: refreshFailed stays false). Rewrites the file in place; fails if the code it expects is not there.
import sys
p = sys.argv[1]
s = open(p, encoding="utf-8").read()
subs = [
    ("const int LinesPerCommit = 1_000_000;", "const int LinesPerCommit = 250_000;"),
    ("if (++sinceCommit >= LinesPerCommit)", "if (++sinceCommit >= LinesPerCommit || session == FirstRefreshAt)"),
    ("else if (!refreshFailed && (session == FirstRefreshAt", "else if (refreshFailed && (session == FirstRefreshAt"),
]
for a, b in subs:
    if s.count(a) != 1:
        sys.exit(f"expected once: {a}")
    s = s.replace(a, b)
open(p, "w", encoding="utf-8").write(s)
print("variant b: commit at 20,000 then every 250,000 lines, no refresh")
