"""
The TOTAL lines of a library sample out of its parts' logs (completion-clues-bench.yml):  python3 -I -X utf8 sum_parts.py BENCH.txt ...
Each log has one COUNTS line (CompletionCluesBench.cs, LibrarySample): sums over its documents, added up here. Exit 1 when a part is missing or there
twice, when the documents are not all there, or when two parts did not type on the same library with the same settings.
"""
import json, re, sys

logs = [open(file, encoding='utf-8').read().splitlines() for file in sys.argv[1:]]
parts = []
for file, log in zip(sys.argv[1:], logs):
    found = [json.loads(line[7:]) for line in log if line.startswith('COUNTS ')]
    if len(found) != 1: sys.exit(f'::error::{file}: {len(found)} COUNTS lines')
    parts.append(found[0])
if not parts: sys.exit('::error::no log')
if sorted(part['part'] for part in parts) != list(range(parts[0]['parts'])) or len({part['parts'] for part in parts}) != 1:
    sys.exit(f'::error::parts {sorted((part["part"], part["parts"]) for part in parts)}')
same = [[re.sub(r' done at [\d.]+ min', '', line) for line in log if line.startswith(('LIBRARY ', 'MODE ', 'BASE ', 'BUILD catalog'))] for log in logs]
if any(lines != same[0] for lines in same): sys.exit(f'::error::the parts did not type on the same: {same}')


def add(a, b):
    if isinstance(a, dict): return {key: add(a[key], b[key]) if key in a and key in b else a.get(key, b.get(key)) for key in a.keys() | b.keys()}
    return [x + y for x, y in zip(a, b, strict=True)] if isinstance(a, list) else a + b


c = parts[0]['counts']
for part in parts[1:]:
    if part['counts'].keys() != c.keys(): sys.exit('::error::the parts count different things')
    c = add(c, part['counts'])
if c['documents'] != parts[0]['sampleDocuments']: sys.exit(f"::error::{c['documents']} documents of {parts[0]['sampleDocuments']}")

quotes = c['firstRight'] + c['firstWrong'] + c['none']
print('\n'.join(same[0]))
print(f"TOTAL sample | documents {c['documents']} (book from path {c['withBook']}) | quotes {quotes}: first suggestion right {c['firstRight']}, wrong {c['firstWrong']} (first word right {c['firstWord']}), none {c['none']} | keystrokes {c['keys']} shown {c['shown']} right {c['right']} wrong {c['wrong']}")
for b in range(7): print(f"TOTAL words typed {b}{'+' if b == 6 else ''}: first suggestion right {c['fR'][b]} wrong {c['fW'][b]} | keystrokes right {c['byR'][b]} wrong {c['byW'][b]}")
print(f"TOTAL passage | shown keystrokes offering the quoted passage {c['passageShown']} of {c['shown']} | quotes where it was offered {c['passageQuotes']} of {quotes}, after {c['keysToPassage'] / c['passageQuotes'] if c['passageQuotes'] else 0:.1f} letters on average | quote letters {c['quoteKeys']}")
for kind in sorted(c['byKind']): print(f"TOTAL rank {kind}: right passage {c['byKind'][kind][0]} wrong {c['byKind'][kind][1]}")
for n in range(1, 9): print(f"TOTAL offer cut to {n} words: keystrokes right {c['okAt'][n]} of {c['shown']}")
for file, log in zip(sys.argv[1:], logs): print(file, *[line for line in log if line.startswith(('BUILD', 'TIME'))], sep=' | ')
