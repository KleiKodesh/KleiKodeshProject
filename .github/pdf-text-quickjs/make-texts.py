# Hebrew sample texts for the PDF text bench, from the app's own Dictionary.db (headword, niqqud, definition).
import sqlite3, sys, os
db, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
c = sqlite3.connect('file:' + db + '?mode=ro', uri=True)
rows = [f"{h} {n or ''} – {t}" for h, n, t in c.execute(
    "SELECT w.headword, s.nikud, s.text FROM sense s JOIN word w ON w.id = s.word_id ORDER BY s.id")]
for name, count in (("small", 150), ("medium", 1500), ("large", 15000)):
    with open(os.path.join(out, name + ".txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(rows[:count]))
    print(name, min(count, len(rows)), "lines")

with open(os.path.join(out, "english.txt"), "w", encoding="utf-8") as f:
    f.write(chr(10).join(f"Line {i}: the quick brown fox jumps over the lazy dog." for i in range(200)))
print("english 200 lines")
