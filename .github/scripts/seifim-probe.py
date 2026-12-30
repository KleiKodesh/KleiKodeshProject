# Issue #441: which alt structures hold the seifim, and how their labels read, on Otzaria's seforim.db.
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
print("structures by key:")
for row in db.execute("SELECT key, count(*) FROM alt_toc_structure GROUP BY key ORDER BY 2 DESC"):
    print("  ", *row)
SEIF = "FROM alt_toc_entry a JOIN tocText t ON t.id = a.textId JOIN alt_toc_structure s ON s.id = a.structureId JOIN book b ON b.id = s.bookId"
print("labels starting with 'seif', by structure key (entries, books):")
for row in db.execute(f"SELECT s.key, count(*), count(DISTINCT s.bookId) {SEIF} WHERE t.text LIKE 'סעיף%' GROUP BY s.key"):
    print("  ", *row)
print("books with a Seifim structure (leaves, first leaf):")
for row in db.execute(f"SELECT b.title, count(*), min(t.text) {SEIF} WHERE s.key = 'Seifim' AND a.hasChildren = 0 GROUP BY b.id"):
    print("  ", *row, sep=" | ")
print("Aruch HaShulchan, siman 362:")
for row in db.execute(f"""SELECT b.title, s.key, p.text, t.text, substr(l.content, 1, 60) {SEIF}
    JOIN alt_toc_entry pa ON pa.id = a.parentId JOIN tocText p ON p.id = pa.textId JOIN line l ON l.id = a.lineId
    WHERE b.title LIKE 'ערוך השולחן%' AND p.text LIKE '%שסב%' ORDER BY a.id LIMIT 12"""):
    print("  ", *row, sep=" | ")
