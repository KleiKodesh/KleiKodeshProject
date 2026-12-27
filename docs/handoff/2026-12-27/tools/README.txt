Throwaway review tools. Paths inside point at /home/user/work/rev-golden and the old scratchpad: replace both with your own checkout and folder.
.mjs with playwright/vite imports: put into <FastDocView>/paged-view/playwright; build FastDocView.DevServer (Release) first; env PAGED_VIEW_BROWSER=<chrome-headless-shell>.
Browsers used: 147.0.7727.15 and 131.0.6778.204 from storage.googleapis.com/chrome-for-testing-public.
make-floats.py <folder> <n>          English .docx: floats, kept paragraphs, page breaks, spacing (first set of 48)
make-floats-seed2.py <folder> <n>    the same with another seed (96)
make-floats-hebrew.py <folder> <n>   right to left, justified: kinds any / tab (tables beside) / note (footnotes) / col (two columns), 64 made
revEdges.mjs                         REV_DIR=<folder> REV_DUMP=1 FASTDOCVIEW_DEV_URL=http://127.0.0.1:5391 PAGED_VIEW_DEMO_PORT=5392: letters twice / on no page, notes missing
run-edges-two-browsers.sh, edges-summary.py   revEdges over folders in both browsers, then the summary (af-<folder>-<version>.txt)
revPrint.mjs                         REV_DIRS=<folders> REV_ALL=1: draws all pages as the print does, root hidden and shown. Needs "theView: () => view," in __pagedViewTest of demo/main.ts
revKeys.mjs                          native Delete / Backspace / typing beside the generated break (its "FAIL ... same text true" = only the break element went)
codec-roundtrip.mjs                  node codec-roundtrip.mjs: saved page starts, format 4
RevPct.cs                            into FastDocView.Tests + Program.cs: case "--rev-pct": RevPct.Run(); return 0;  REV_BIG=<docx, A3, 60,000 paragraphs, dml-rectangle-relsize drawing first>
