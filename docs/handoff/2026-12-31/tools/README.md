Small tools of the coordinator (need `gh` with a login, python3). `S` = any scratch folder; the scripts are copied into it.
- `w1.sh <repo> <run id>`: waits for a GitHub run, then lists its jobs "name conclusion id".
- Golden (931 documents): in a FastDocView checkout at the tested commit, download the logs of the three "corpus (head, n)" and three "corpus (tiny, n)" jobs of
  paged-layout-golden.yml to `$S/g-<job id>` (`gh api repos/KleiKodesh/FastDocView/actions/jobs/<id>/logs`), put their ids in line 2 of `gcmp.py`, then
  `python3 $S/gcmp.py $S` (page starts) and `python3 $S/lcmp.py $S <head ids, with commas>` (letters lost / twice). Known and harmless: document 470,
  LIBREOFFICE-N4LA0OHZ.rtf, 0/2 against 0/11 recorded. `python3 $S/rec6.py $S` writes changed page starts into test-data/paged-golden/page-starts.txt.
- Speed beside Monaco: `grep -aoE 'RESULT command-speed \{.*' <job log> | sed 's/^RESULT command-speed //' > r-<name>.json`, then `python3 sp.py <name>` beside the files.
