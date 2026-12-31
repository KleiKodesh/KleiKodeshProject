"""
Runs the selftests of KitveiHakodeshService.Tests, a few at a time (branch-check.yml):
    python -I -X utf8 .github/scripts/run_service_selftests.py FOLDER_OF_THE_BUILT_TESTS [ROUNDS [NAME ...]]
Each is a process of its own with a data folder of its own (KHS_DATA_DIR: AppFileLocator.DataRoot and, through it, AppRootFolder), so that two never write
the same index, journal or log. What each says is kept apart and printed whole when it ends, in a group of its own; the table at the end has every one.
All run whatever the others do. NAMEs (as in the list, with their dashes): only these. ROUNDS: all of them that many times, each time all must pass. Exit 1 when one fails, does not start, runs past its time, or ends without the line that says its checks were made.
"""
import concurrent.futures, os, re, shutil, subprocess, sys, tempfile, time

MINUTES = 10
# name, what follows it, the line its end is known by; the longest first (seconds in run 52015914570: 23, 22, 14, 13, the others 1 to 2)
SELFTESTS = [
    # The full-text index on small synthetic libraries: the index folder shared with a second process (the engine's update lock, a reset in place, another
    # library's commit, read-only), book order, Otzaria's index used for Otzaria's library (same lines as the own index, windows for shown rows only, updates), scopes, notes books
    ('--fts-shared-selftest', [], 'fts shared-folder selftest: PASS'),
    ('--index-order-selftest', [], 'index-order selftest: PASS'),
    ('--otzaria-index-selftest', [], 'otzaria shared-index selftest: PASS'),
    # The file index follows the NTFS journal on a small drive of its own (a VHD it attaches): renames, moves, deletes, closed and live (issue #461)
    ('--file-index-journal-selftest', [], 'file-index journal selftest: PASS'),
    # What a batch of journal records changes in the file index: random renames, moves, deletes on a drive made up in memory, against a fresh listing
    ('--file-index-batch-selftest', [], 'file-index batch selftest: PASS'),
    ('--fts-scope-selftest', [], 'fts-scope selftest: PASS'),
    # The companion's map of the lines that have a word-link mark (issue #403): same marks as the lookup by link, rebuilt for a changed or another library
    ('--word-link-map-selftest', [], 'word-link map selftest: PASS'),
    # A TOC path beside the book's title leaves out a root that only repeats the title, written the same or a little differently
    ('--title-root-selftest', ['KitveiHakodesh/vue-frontend/src/features/book-view/toc/titleRoot.cases.json'], 'title root selftest: PASS'),
    ('--notesbook-selftest', [], 'notes-book selftest: PASS'),
    # Synthetic files: packs, user notes shared with Otzaria, library-switch merge, semantic catalog parity with the engine's Dart reader, the notebook's service side
    ('--semantic-pack-selftest', [], 'SEMANTIC-PACK: PASS'),
    ('--combined-search-selftest', [], 'COMBINED-SEARCH: PASS'),
    ('--otzaria-notes-selftest', [], 'otzaria notes selftest: PASS'),
    ('--found-libraries-selftest', [], 'found libraries selftest: PASS'),
    ('--personal-books-selftest', [], 'personal books selftest: PASS'),
    ('--hebrewbooks-download-selftest', [], 'hebrewbooks download selftest: PASS'),
    ('--userdb-carryover-selftest', [], 'userdb carry-over selftest: PASS'),
    ('--userspace-selftest', [], 'USERSPACE: PASS'),
    # A folder index of another installation or computer copied here (issue #504): its paths moved, only changed files read again
    ('--folder-index-import-selftest', [], 'folder index import selftest: PASS'),
    ('--shared-data-selftest', [], 'ok   streams end with the service'),
    ('--line-phrase-selftest', ['KitveiHakodesh/vue-frontend/src/utils/searchPhrase.cases.json'], r'  PASS .*'),
    ('--semantic-catalog-parity', [], r'catalog parity: \d+ good, \d+ refused, 0 failures'),
    ('--fastdocview-replace-undo-selftest', [], 'Replace All undo / redo selftest: all ok'),
    ('--fastdocview-save-as-undo-selftest', [], 'Save As undo selftest: all ok'),
    # PDF compression in its helper process: stopped in each phase, a changed result refused, put in place and back
    ('--pdf-compress-selftest', [], 'pdf compress selftest: PASS'),
    ('--notebook-set-aside-selftest', [], 'ALL PASSED'),
    ('--fastdocview-renumber-selftest', [], 'ALL PASSED'),
    ('--fastdocview-refusal-selftest', [], 'ALL PASSED'),
    ('--fastdocview-stop-selftest', [], 'ALL PASSED'),
    ('--fastdocview-file-watch-selftest', [], 'ALL PASSED'),
    # The file explorer page: the real Windows context menu read and run
    ('--shell-menu-selftest', [], 'shell menu selftest: PASS'),
    ('--explorer-listing-selftest', [], 'explorer listing selftest: PASS'),
    # The vowelings offered for one word hold that word alone (the Nakdan pane puts them in its place)
    ('--nakdan-word-selftest', [], 'nakdan word selftest: PASS'),
]


def run(program, folder, name, arguments, last_line):
    data = os.path.join(folder, name.strip('-')); os.makedirs(data)
    said = os.path.join(folder, name.strip('-') + '.txt')
    began = time.monotonic(); fault = ''
    with open(said, 'wb') as output:
        try:
            process = subprocess.Popen([program, name, *arguments], stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT, env={**os.environ, 'KHS_DATA_DIR': data})
            try:
                code = process.wait(MINUTES * 60)
                if code: fault = f'exit code {code}'
            except subprocess.TimeoutExpired:
                # the shared-folder test has a second process of its own: it goes too
                if os.name == 'nt': subprocess.run(['taskkill', '/T', '/F', '/PID', str(process.pid)], capture_output=True)
                process.kill(); process.wait(); fault = f'not done after {MINUTES} minutes'
        except OSError as error:
            fault = f'did not start: {error}'
    text = open(said, encoding='utf-8', errors='replace').read()
    if not fault and not any(re.fullmatch(last_line, line.rstrip()) for line in text.splitlines()): fault = f'ended without "{last_line}"'
    return name, time.monotonic() - began, fault, text


def main():
    program = os.path.abspath(os.path.join(sys.argv[1], 'KitveiHakodeshService.Tests' + ('.exe' if os.name == 'nt' else '')))
    if not os.path.isfile(program): sys.exit(f'::error::no {program}')
    folder = tempfile.mkdtemp(prefix='selftests-', dir=os.environ.get('RUNNER_TEMP'))
    began = time.monotonic(); results = []
    with concurrent.futures.ThreadPoolExecutor(os.cpu_count()) as pool:
        for done in concurrent.futures.as_completed([pool.submit(run, program, folder, *selftest) for selftest in SELFTESTS]):
            name, seconds, fault, text = done.result(); results.append((name, seconds, fault))
            print(f'::group::{"FAIL" if fault else "PASS"} {name} ({seconds:.1f} s)\n{text.rstrip()}\n::endgroup::', flush=True)
            if fault: print(f'::error::{name}: {fault}', flush=True)
    order = [selftest[0] for selftest in SELFTESTS]
    for name, seconds, fault in sorted(results, key=lambda result: order.index(result[0])): print(f'SELFTEST {"FAIL" if fault else "PASS"} {seconds:6.1f} s  {name}  {fault}'.rstrip())
    failed = sum(1 for result in results if result[2])
    print(f'SELFTESTS {len(results)} of {len(SELFTESTS)} run, {failed} failed, {time.monotonic() - began:.1f} s together, {sum(result[1] for result in results):.1f} s one after another')
    shutil.rmtree(folder, ignore_errors=True)
    return failed == 0 and len(results) == len(SELFTESTS)


rounds = int(sys.argv[2]) if len(sys.argv) > 2 else 1
named = sys.argv[3:]
if set(named) - {selftest[0] for selftest in SELFTESTS}: sys.exit(f'::error::no such selftest: {named}')
if named: SELFTESTS = [selftest for selftest in SELFTESTS if selftest[0] in named]
if rounds < 1: sys.exit('::error::ROUNDS is 1 or more')
passed = [main() for _ in range(rounds)]
print(f'ROUNDS {passed.count(True)} of {rounds} passed')
sys.exit(0 if all(passed) else 1)
