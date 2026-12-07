#!/usr/bin/env python3
"""Writes scenario.txt: the steps cs/ (Core's own C#) and tests/parity.rs (the Rust port) both run."""
import base64
from datetime import date, timedelta

L = []
def op(*a): L.append("\t".join(str(x) for x in a))
def write(rel, text, enc="utf-8", bom=False):
    b = text.encode(enc)
    op("write", rel, base64.b64encode((b"\xef\xbb\xbf" if bom else b"") + b).decode())

F = "לימוד יומי.csv"
A, B, C = f"A/{F}", f"B/{F}", f"C/{F}"

L.append("# Hebrew dates: how they are written, and read back")
op("fmt", "1583-01-01", "2239-09-29", 37)
op("fmt", "2026-09-12", "2027-10-01", 1)
for d in ["2026-12-07", "2027-02-10", "2027-03-12", "2026-11-10", "2027-06-01", "2025-03-01", "2024-02-20",
          "2024-03-20", "1583-01-01", "2239-09-29", "1999-12-31", "2000-01-01"]:
    op("variants", d)
for t in ["כ״ה כסלו תשפ״ז", "כה כסלו התשפז", "25 כסלו 5787", "א אדר תשפז", "א אדר תשפו", "א אדר א תשפו",
          "ל חשון תשפז", "ל כסלו תשפז", "ל טבת תשפז", "י בשבט תשפז", "י שבט תשפז", "ט״ו בשבט תשפ״ז", "ל אדר א תשפז",
          "תאריך", "", "א ב", "יום א בשבוע", "א תשרי ת", "א  תשרי  תשפ״ז", "א'-תשרי-תשפ\"ז", "בניסן א תשפז",
          "א ניסן ה׳תשפ״ז", "שלום עולם ומלואו", "א תשרי ה", "א תשרי תתתתת", "כט אלול תתקצט", "ל אלול תשפז", "א מרחשון תשפז", "ב סיון ראשון תשפז", "א\tתשרי\tתשפז"]:
    op("parse", t)

L.append("# No folder yet")
op("folder", "")
op("day", "2026-12-07")
op("mark", "2026-12-07", "דף יומי", "בבא בתרא קנה", 0)
op("unmark", "2026-12-07", "דף יומי", 0)
op("move", "")
op("move", "   ")

L.append("# A folder: marks, reviews, new rows by date")
op("move", "A")
op("day", "2026-12-07")
op("exists", A)
op("mark", "2026-12-07", "דף יומי", "בבא בתרא קנה", 0)
op("mark", "2026-12-07", "דף יומי", "בבא בתרא קנה", 0)
op("mark", "2026-12-07", "משנה יומית", "ברכות א, א-ב", 0)
op("mark", "2026-12-06", "דף יומי", "בבא בתרא קנד", 0)
op("mark", "2026-12-09", "הלכה \"יומית\"", "שבת", 0)
op("mark", "2026-11-20", "דף יומי", "בבא בתרא קלח", 1)
op("mark", "2026-12-07", "דף יומי", "בבא בתרא קנה", 3)
op("dump", A)
op("unmark", "2026-12-07", "דף יומי", 0)
op("unmark", "2026-12-07", "דף יומי", 0)
op("day", "2026-12-07")
op("unmark", "2026-12-07", "דף יומי", 3)
op("unmark", "2026-12-07", "אין כזה", 0)
op("mark", "2026-12-07", "דף יומי", "x", 5)
op("mark", "2026-12-07", "דף יומי", "x", -1)
op("unmark", "2026-12-07", "דף יומי", 9)
op("mark", "2026-13-01", "דף יומי", "x", 0)
op("day", "2026-02-30")
op("days", "2026-12-06,2026-12-07,2026-12-09,2026-11-20,2026-12-08")
op("dump", A)

L.append("# Many days: the halving read")
start = date(2026, 1, 1)
for i in range(0, 160, 1):
    d = (start + timedelta(days=i * 2)).isoformat()
    op("mark", d, "דף יומי", f"דף {i}", 0)
    if i % 3 == 0:
        op("mark", d, "תהלים", f"פרק {i}", i % 5)
for i in range(0, 330, 7):
    op("day", (start + timedelta(days=i)).isoformat())
op("days", "2025-12-31,2026-01-01,2026-01-02,2026-06-15,2026-11-25,2027-01-01")
op("dump", A)

L.append("# Excel saved it: Windows-1255, ';', re-sorted, notes, a renamed header, an unreadable line")
excel = "\r\n".join([
    "תאריך;שיעור;מקום;פעמים;חזרה 1;חזרה 2;חזרה 3;חזרה 4;הערות",
    "ז׳ טבת תשפ״ז;דף יומי;בבא בתרא קסא;2;;;;;טוב מאוד",
    "כ״ז כסלו תשפ״ז;דף יומי;בבא בתרא קנה;כן;1;;לא היה זמן;;",
    "כ״ז כסלו תשפ״ז;דף יומי;בבא בתרא קנה;1;;;;;",
    "כ״ו כסלו תשפ״ז;משנה יומית;\"ברכות; א\";0;;;;;",
    "סיכום;;;;;;;;",
    "שלום עולם ומלואו;;;;;;;;",
    "כ״ח כסלו תשפ״ז;תהלים;\"פרק ב\nשורה שנייה\";;;;;;\"הערה \"\"מרובה\"\"\"",
    "ה׳ טבת תשפ״ז;תהלים;פרק ג;1;;;;;הערה",
    ";;;;;;;;",
    "",
])
write(A, excel, "cp1255")
op("day", "2026-12-07")
op("day", "2026-12-06")
op("day", "2026-12-08")
op("day", "2026-12-24")
op("day", "2026-12-14")
op("mark", "2026-12-07", "דף יומי", "בבא בתרא קנה", 2)
op("mark", "2026-12-10", "דף יומי", "בבא בתרא קנח", 0)
op("unmark", "2026-12-14", "תהלים", 0)
op("unmark", "2026-12-24", "דף יומי", 0)
op("unmark", "2026-12-24", "דף יומי", 0)
op("dump", A)
op("day", "2026-12-24")

L.append("# LibreOffice: tabs, UTF-8 without BOM; its lock file")
write(A, "\n".join([
    "תאריך\tלימוד\tמקום\tפעמים",
    "א׳ טבת תשפ״ז\tדף יומי\tקנט\t1",
    "ב׳ טבת תשפ״ז\tדף יומי\tקס\t1\t\t\t\t\tהערה",
]))
op("touch", "A/.~lock." + F + "#")
op("mark", "2026-12-10", "דף יומי", "קנח", 0)
op("rm", "A/.~lock." + F + "#")
op("mark", "2026-12-10", "דף יומי", "קנח", 0)
op("unmark", "2026-12-11", "דף יומי", 0)
op("dump", A)

L.append("# No header; an empty file; a file of blank lines")
write(A, "א׳ טבת תשפ״ז,דף יומי,קנט,1\n", bom=True)
op("day", "2026-12-10")
op("mark", "2026-12-09", "דף יומי", "קנח", 0)
op("dump", A)
write(A, "")
op("day", "2026-12-10")
op("mark", "2026-12-10", "דף יומי", "קנט", 0)
op("dump", A)
write(A, "\r\n\r\n,,,\r\n")
op("mark", "2026-12-10", "דף יומי", "קנט", 0)
op("dump", A)

L.append("# Moving the log")
op("move", "B")
op("exists", A)
op("dump", B)
op("day", "2026-12-10")
write(C, "קובץ אחר\n")
op("move", "C")
op("day", "2026-12-10")
op("move", "B")
op("move", "D/E")
op("dump", f"D/E/{F}")
op("folder", "F")
op("day", "2026-12-10")
op("mark", "2026-12-10", "דף יומי", "קנט", 0)
op("dump", f"F/{F}")

open("scenario.txt", "w", encoding="utf-8", newline="\n").write("\n".join(L) + "\n")
