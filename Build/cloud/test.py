#!/usr/bin/env python3
"""
The tests that run on Linux, one command for every session (Claude cloud). It prepares and builds only what the named test needs, and only when that changed.

  Build/cloud/test.py changed                    the suites the changed files touch (against origin/master, uncommitted work too)
  Build/cloud/test.py ui [part of a file name]   unit tests of the frontend; no name: all        e.g. ui tabStore
  Build/cloud/test.py types                      type check of the frontend
  Build/cloud/test.py service [name ...]         the service's selftests                         e.g. service fts-scope
  Build/cloud/test.py docs [mode ...]            FastDocView's document tests                    e.g. docs table-edit rtf
  Build/cloud/test.py live <scenario> [--only X] the app itself in a browser                     e.g. live notebook-text --only bold
  Build/cloud/test.py scroller | zmanim | calendar
  Build/cloud/test.py all                        everything above but live
  Build/cloud/test.py list                       the names of the service's tests, the document modes and the live scenarios

Several suites in one call: put "+" between them (types + ui tabStore + service fts-scope).
What only Windows can show (AOT, the desktop window, MS Word, NTFS, speed) is told as NOT CHECKED: GitHub Actions, README.md beside this file.
"""
import concurrent.futures, hashlib, itertools, os, re, shutil, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
KITVEI = os.path.join(ROOT, 'KitveiHakodesh')
UI, BACKEND, FDV = (os.path.join(KITVEI, name) for name in ('vue-frontend', 'CSharpBackend', 'FastDocView'))
ZMANIM = os.path.join(KITVEI, 'kleikodesh-zmanim.js')
ENGINE = os.path.join(BACKEND, 'SeforimLibrarySearchEngine')
FDV_SOURCES = [FDV, os.path.join(FDV, 'SeekableDeflate'), os.path.join(FDV, 'TextEncodingDetection')]      # git tells a submodule's new files only when asked there
CACHE = os.environ.get('KITVEI_TEST_CACHE') or os.path.expanduser('~/.cache/kitvei-tests')
DOTNET = os.path.expanduser('~/.dotnet')
ENV = {**os.environ, 'DOTNET_ROOT': DOTNET, 'PATH': DOTNET + os.pathsep + os.environ['PATH'], 'DOTNET_CLI_TELEMETRY_OPTOUT': '1', 'DOTNET_NOLOGO': '1'}
WORKERS = max(2, (os.cpu_count() or 4) - 1)

# the service's selftests that open the search engine, and those that run a model: only they need these libraries
NEED_ENGINE = {'fts-shared', 'index-order', 'otzaria-index', 'fts-scope', 'notesbook', 'semantic-pack', 'folder-index-import'}
NEED_ONNX = {'semantic-pack', 'nakdan-word'}
SERVICE_WINDOWS_ONLY = {'file-index-journal': 'an NTFS drive and its journal'}

# FastDocView's modes that need no file or folder named, the longest first. --editing holds the first ones again and more (well over 5 minutes): by name only
DOC_MODES = ('synthetic find-replace field-counters edit-stress table-edit undo-across-save undo-range note-edit range-delete rtf header-edit told-edits piece-tree '
             'swap-crash list-edits odt field-typing search fields keep-original list-formats math paragraph-format headers-docx note-numbering ruby '
             'tables frames quick-search').split()
# a mode that runs another one's checks too: they write the same files, so never side by side
DOC_HOLDS = {'find-replace': ['find-expression'], 'synthetic': ['whole-words', 'paged-docx', 'malformed-xml']}
# these share files with many of the others: each runs before them, by itself
DOC_ALONE = ['editing', 'synthetic']
# what goes with a mode: without --skip-synthetic, rtf and odt run the whole synthetic suite too; quick-search checks the files it is given
DOC_ARGS = {'synthetic': [], 'rtf': ['--rtf', '--skip-synthetic'], 'odt': ['--odt', '--skip-synthetic'], 'quick-search': ['--quick-search', '../test-data/paged-real', '../test-data/word-notes']}
# checks that cannot pass on Linux: the part of the line that names them, and why
DOC_WINDOWS_ONLY = {'a save succeeds while another program holds the original': 'Windows file locks', 'LibreOffice converted': 'LibreOffice at its Windows path'}

results = []        # (what, 'PASS' | 'FAIL' | 'NOT CHECKED', seconds, detail)


def tell(what, state, seconds=0.0, detail=''):
    results.append((what, state, seconds, detail))
    print(f'{state:<11} {seconds:6.1f} s  {what}{"  " + detail if detail else ""}', flush=True)


def git(folder, *args):
    return subprocess.run(['git', '-C', folder, *args], capture_output=True, text=True, check=True).stdout


def prepare(*parts):
    if subprocess.run([os.path.join(HERE, 'setup.sh'), *parts], env=ENV).returncode: sys.exit(f'could not prepare: {" ".join(parts)}')


def state_of(*places):
    """What the sources hold now: the commits, and what is changed or new beside them."""
    seen = hashlib.sha256()
    for place in places:
        seen.update(git(place, 'rev-parse', 'HEAD:./').encode())
        seen.update(git(place, 'diff', 'HEAD', '--binary', '--submodule=diff', '--', '.').encode(errors='replace'))
        for name in git(place, 'ls-files', '--others', '--exclude-standard', '-z', '--', '.').split('\0'):
            path = os.path.join(place, name)
            if name and os.path.isfile(path): seen.update(name.encode() + open(path, 'rb').read())
    return seen.hexdigest()


def build(what, project, output, places, *more):
    """dotnet build, unless what was built last is of the same sources."""
    stamp, now = os.path.join(output, 'built-from'), state_of(*places)
    if os.path.isfile(stamp) and open(stamp).read() == now: return True
    if os.path.isfile(stamp): os.remove(stamp)
    began = time.monotonic()
    done = subprocess.run([os.path.join(DOTNET, 'dotnet'), 'build', project, '-c', 'Release', '-nologo', '-v', 'q', '-clp:ErrorsOnly;NoSummary', '-p:RunAnalyzers=false', *more], env=ENV, stdin=subprocess.DEVNULL)
    if done.returncode: tell(f'build of {what}', 'FAIL', time.monotonic() - began); return False
    open(stamp, 'w').write(now)
    print(f'built {what} ({time.monotonic() - began:.0f} s)', flush=True)
    return True


def command(what, folder, *args, ran=lambda text: True, nothing='FAIL'):
    """A test program of its own, its output shown as it comes. `ran`: did it test anything? If not: `nothing`, never a pass."""
    began, text = time.monotonic(), []
    process = subprocess.Popen(args, cwd=folder, env=ENV, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors='replace')
    for line in process.stdout: text.append(line); print(line, end='', flush=True)
    code = process.wait()
    if code: tell(what, 'FAIL', time.monotonic() - began, f'exit code {code}')
    elif not ran(''.join(text)): tell(what, nothing, time.monotonic() - began, 'no test ran')
    else: tell(what, 'PASS', time.monotonic() - began)


# ── the suites ──────────────────────────────────────────────────────────────

def ui(args):
    prepare('submodules', 'npm')
    command(' '.join(['ui', *args]), UI, 'npx', 'vitest', 'run', '--config', 'vitest.config.ts', '--reporter=dot', *args)


def ui_changed():
    prepare('submodules', 'npm')
    command('ui (tests of the changed files)', UI, 'npx', 'vitest', 'run', '--config', 'vitest.config.ts', '--reporter=dot', '--passWithNoTests', f'--changed={base()}', ran=lambda text: 'No test files found' not in text, nothing='NOT CHECKED')


def types(args):
    prepare('submodules', 'npm')
    command('types', UI, 'npm', 'run', '--silent', 'type-check')


def scroller(args):
    prepare('submodules', 'npm-scroller')
    command('scroller', os.path.join(CACHE, 'scroller'), 'npx', 'vitest', 'run', '--reporter=dot', *args)


def zmanim(args):
    prepare('submodules', 'npm-zmanim')
    command('zmanim', ZMANIM, 'npx', 'vitest', 'run', '--reporter=dot', *args)


def calendar(args):
    prepare('submodules')
    command('calendar', os.path.join(KITVEI, 'calendar-rs'), 'cargo', 'test', '--release', '--quiet', *args, ran=lambda text: any(int(count) for count in re.findall(r'(\d+) passed;', text)))


def service_tests():
    """Name without dashes and '-selftest' -> the name the program knows: the list of run_service_selftests.py."""
    text = open(os.path.join(ROOT, '.github', 'scripts', 'run_service_selftests.py'), encoding='utf-8').read()
    return {re.sub('-selftest$', '', flag.strip('-')): flag for flag in re.findall(r"^    \('(--[a-z-]+)'", text, re.M)}


def service(args):
    known = service_tests()
    names = [re.sub('-selftest$', '', name.strip('-')) for name in args] or list(known)
    unknown = [name for name in names if name not in known]
    if unknown: sys.exit(f'service: no test {", ".join(unknown)}. There are: {" ".join(known)}')
    for name in [name for name in names if name in SERVICE_WINDOWS_ONLY]:
        tell(f'service {name}', 'NOT CHECKED', detail=f'needs {SERVICE_WINDOWS_ONLY[name]}: branch-check.yml'); names.remove(name)
    if not names: return
    prepare('submodules', 'dotnet', *(['engine'] if NEED_ENGINE & set(names) else []), *(['onnx'] if NEED_ONNX & set(names) else []))
    project = os.path.join(BACKEND, 'KitveiHakodeshService.Tests')
    output = os.path.join(project, 'bin', 'linux')
    if not build('the service', project, output, [BACKEND, *FDV_SOURCES, ENGINE], '-o', output, '-p:EnableWindowsTargeting=true', '-p:PublishAot=false', '-p:IsAotCompatible=false'): return
    commit, dirty = git(ENGINE, 'rev-parse', 'HEAD').strip(), '-dirty' if git(ENGINE, 'status', '--porcelain').strip() else ''
    if NEED_ENGINE & set(names): shutil.copy2(os.path.join(CACHE, f'engine-{commit}{dirty}.so'), os.path.join(output, 'libseforim_search_native.so'))
    # the app asks for "onnxruntime.dll" beside itself: here, in the tests' folder alone, that file is the Linux library
    core = open(os.path.join(BACKEND, 'KitveiHakodesh.Core', 'KitveiHakodesh.Core.csproj'), encoding='utf-8').read()
    onnx = re.search(r'OnnxRuntime\.Managed" Version="([^"]+)', core).group(1)
    if NEED_ONNX & set(names): shutil.copy2(os.path.join(CACHE, f'onnxruntime-{onnx}.so'), os.path.join(output, 'onnxruntime.dll'))
    runner = [sys.executable, '-I', '-X', 'utf8', os.path.join(ROOT, '.github', 'scripts', 'run_service_selftests.py'), output, '1', *(known[name] for name in names)]
    done = subprocess.run(runner, cwd=ROOT, env=ENV, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    for text in re.findall(r'::group::(FAIL.*?)::endgroup::', done.stdout, re.S): print(text[:300] + ' ...\n' + text[-2500:] if len(text) > 2800 else text)
    rows = re.findall(r'^SELFTEST (PASS|FAIL) +([\d.]+) s  --(\S+)(.*)$', done.stdout, re.M)
    for state, seconds, name, detail in rows: tell(f'service {re.sub("-selftest$", "", name)}', state, float(seconds), detail.strip())
    if len(rows) != len(names): tell('service', 'FAIL', detail=f'{len(rows)} of {len(names)} ran\n{done.stdout[-1500:]}{done.stderr[-1500:]}')


def docs(args):
    names = list(dict.fromkeys(name.strip('-') for name in args)) or DOC_MODES
    names = [name for name in names if not any(name in DOC_HOLDS.get(other, []) for other in names)]
    prepare('submodules', 'dotnet')
    project = os.path.join(FDV, 'FastDocView.Tests')
    # the program takes a flag it does not know for nothing at all, and passes
    known = set(re.findall(r'case "--([a-z0-9-]+)"', open(os.path.join(project, 'Program.cs'), encoding='utf-8').read())) | {'synthetic'}
    unknown = [name for name in names if name not in known]
    if unknown: sys.exit(f'docs: no mode {", ".join(unknown)}. There are: {" ".join(DOC_MODES)} find-expression editing')
    output = os.path.join(project, 'bin', 'Release', 'net10.0')      # the tests look for test-data from here
    if not build('FastDocView', os.path.join(project, 'FastDocView.Tests.csproj'), output, FDV_SOURCES, '-f', 'net10.0'): return
    # what a stopped run left there stands in the way of the next
    shutil.rmtree(os.path.join(FDV, 'TestOutput'), ignore_errors=True)
    logs = os.path.join(CACHE, 'logs'); os.makedirs(logs, exist_ok=True)

    def run(name):
        began, log = time.monotonic(), os.path.join(logs, f'docs-{name}.log')
        with open(log, 'wb') as out:
            try: code = subprocess.run([os.path.join(DOTNET, 'dotnet'), os.path.join(output, 'FastDocView.Tests.dll'), *DOC_ARGS.get(name, [f'--{name}'])], cwd=project, env=ENV, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT, timeout=1500).returncode
            except subprocess.TimeoutExpired: code = 'not done after 25 minutes'
        text = open(log, encoding='utf-8', errors='replace').read()
        return name, time.monotonic() - began, code, text, log
    with concurrent.futures.ThreadPoolExecutor(WORKERS) as pool:
        alone = (run(name) for name in DOC_ALONE if name in names)
        beside = (done.result() for done in concurrent.futures.as_completed([pool.submit(run, name) for name in names if name not in DOC_ALONE]))
        for name, seconds, code, text, log in itertools.chain(alone, beside):
            failed = [line.strip() for line in text.splitlines() if line.strip().startswith('FAIL')]
            windows = [(line, why) for line in failed for part, why in DOC_WINDOWS_ONLY.items() if part in line]
            for line, why in windows: tell(f'docs {name}: {line[4:].strip()}', 'NOT CHECKED', detail=why)
            # a mode that says neither ALL PASSED nor how many failed ended before its end
            ended = 'ALL PASSED' in text if code == 0 else code == 1 and re.search(r'^(\d+) FAILURE\(S\)', text, re.M) and len(windows) == len(failed) > 0
            if ended: tell(f'docs {name}', 'PASS', seconds); continue
            other = [line for line in failed if line not in [one for one, _ in windows]]
            tell(f'docs {name}', 'FAIL', seconds, f'({code}) {log}')
            print('\n'.join('    ' + line[:300] for line in (other[:8] or text.strip().splitlines()[-12:])), flush=True)


def live(args):
    if not args: sys.exit('live: which scenario? See Build/cloud/test.py list')
    prepare('submodules', 'dotnet', 'npm')
    only = args[args.index('--only') + 1] if '--only' in args[:-1] else ''
    # a notebook is opened first whatever is asked: that alone is not the check asked for
    asked_ran = lambda text: any(re.search(only, name) for name in re.findall(r'^\[rig [\d.]+\] PASS (.*) \(\d+ ms\)$', text, re.M))
    command(' '.join(['live', *args]), UI, 'node', 'e2e-hosted/run-linux-rig.mjs', *args, ran=asked_ran)


def tell_moved_pins():
    """After a pull a submodule stays where it was: the tests would run on its older code. Work in it does the same on purpose, so it is only told."""
    for line in git(ROOT, 'submodule', 'status').splitlines():
        if line.startswith('+'): print(f"NOTE: {line.split()[1]} is not at the commit this checkout names. Not on purpose? git submodule update --recursive {line.split()[1]}", flush=True)


SUITES = {'ui': ui, 'types': types, 'service': service, 'docs': docs, 'live': live, 'scroller': scroller, 'zmanim': zmanim, 'calendar': calendar}


def base():
    return git(ROOT, 'merge-base', 'HEAD', 'origin/master').strip()


def changed():
    """Which suites the changed files touch. A submodule counts by its folder: its pin moved, or work is in it."""
    since = base()
    files = set(git(ROOT, 'diff', '--name-only', '--ignore-submodules=none', since).split('\n')) | set(git(ROOT, 'ls-files', '--others', '--exclude-standard').split('\n')) - {''}
    files.discard('')
    touches = lambda *starts: any(name.startswith(starts) for name in files)
    k = 'KitveiHakodesh/'
    fdv, scroll, sun = touches(k + 'FastDocView'), touches(k + 'vue-windowed-scroller'), touches(k + 'kleikodesh-zmanim.js')
    asked = []
    if touches(k + 'vue-frontend/') or fdv or scroll or sun: asked.append(types)
    if fdv or scroll or sun or touches(*(k + 'vue-frontend/' + name for name in ('package', 'vitest.config', 'tsconfig'))): asked.append(ui)      # a library under all of it: all
    elif touches(k + 'vue-frontend/'): asked.append(None)
    if scroll: asked.append(scroller)
    if sun: asked.append(zmanim)
    if sun or touches(k + 'calendar-rs/'): asked.append(calendar)
    if fdv: asked.append(docs)
    if fdv or touches(k + 'CSharpBackend/', k + 'vue-frontend/src/utils/searchPhrase.cases.json', k + 'vue-frontend/src/features/book-view/toc/titleRoot.cases.json', '.github/scripts/run_service_selftests.py'): asked.append(service)
    print(f'{len(files)} files changed since {since[:9]}: ' + (' + '.join('ui (theirs)' if one is None else one.__name__ for one in asked) or 'nothing here tests them'), flush=True)
    for one in asked: ui_changed() if one is None else one([])
    if touches('KleiKodeshVsto/', 'Build/installer-rs/', k + 'WinSnap', k + 'CSharpBackend/KitveiHakodeshDesktopApp', k + 'CSharpBackend/KitveiHakodeshLib'):
        tell('the desktop app, the Word add-in, the installer', 'NOT CHECKED', detail='Windows only: README.md')
    return bool(asked)


def main():
    asked = sys.argv[1:]
    if not asked or asked[0] in ('-h', '--help', 'help'): print(__doc__); return 0
    if asked == ['list']:
        print('service:', *service_tests(), '\n\ndocs:', *DOC_MODES, 'whole-words paged-docx malformed-xml (part of synthetic) find-expression (part of find-replace)', 'editing (well over 5 minutes, all of editing one after another)\n', flush=True)
        prepare('submodules', 'npm')
        subprocess.run(['node', 'e2e-hosted/run-linux-rig.mjs'], cwd=UI, env=ENV); return 0
    began, any_run = time.monotonic(), True
    tell_moved_pins()
    if asked == ['changed']: any_run = changed()
    elif asked == ['all']:
        for suite in (types, ui, scroller, zmanim, calendar, service, docs): suite([])
    else:
        parts = [[]]
        for word in asked:
            if word == '+': parts.append([])
            else: parts[-1].append(word)
        for part in parts:
            if not part or part[0] not in SUITES: sys.exit(f'no suite {" ".join(part) or "(empty)"}. There are: {" ".join(SUITES)}, changed, all, list')
        for name, *args in parts: SUITES[name](args)
    count = lambda state: sum(1 for one in results if one[1] == state)
    print(f'\n{count("PASS")} passed, {count("FAIL")} failed, {count("NOT CHECKED")} not checked here ({time.monotonic() - began:.0f} s)')
    for what, state, _, detail in results:
        if state == 'FAIL': print(f'FAIL  {what}  {detail}')
    return 1 if count('FAIL') or any_run and not results else 0


if __name__ == '__main__': sys.exit(main())
