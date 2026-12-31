# pdfium.dll

PDFium 160.0.8193 (chromium/8193), win-x64, built by us from our fork of LlamaIndex's build, with one change of ours:
https://github.com/KleiKodesh/pdfium-binaries/releases/tag/kleikodesh-8193-2 (`pdfium-win-x64.tgz`, `bin/pdfium.dll`),
sha256 `2ee7e5faf93f0574ac4efd5f10b9ebb8f240511e5f250063b71776fedfc186dd`. No Visual C++ runtime needed.

Our change (branch `kleikodesh`, `patches/kleikodesh/rtl-word-order.patch`): PDFium expects a line's letters from left to right and
turns a Hebrew line around whole (`CPDF_TextPage::CloseTempLine`). Many PDFs show the words from right to left with the letters inside
each word from left to right; their words came out in reverse order, so no phrase was found. The patch puts such a line's words from
left to right first. Every other line is read as before, also a mostly English one: its words are not turned around, so they stay as shown.
The letters are the same in every line; a loose punctuation mark beside Latin letters can go to the word on its other side.

Why not bblanchon's build of the same version (used before): theirs reads page text with much less CPU (caches of widths and
Unicode lookups, the mimalloc allocator, ThinLTO; their `patches/llamaparse/pdfium.patch`). Its text is the same, except for
lines without a Hebrew letter in a PDF marked right to left (`/ViewerPreferences /Direction /R2L`): the plain build turns their
words around ("org.hebrewbooks.www"), this one keeps them as they stand on the page.

Memory: its allocator keeps freed memory for a second, which took indexing about 30% more memory than the plain build. The app
sets `MIMALLOC_PURGE_DELAY=0` before it loads the DLL (`PdfiumTextExtractor.EnsureInitialised`): as little memory as the plain
build, for part of the speed. Five other settings measured (run 52534933239, 2026-12-29) did not lower the memory, or did no better.

To update: in the fork merge LlamaIndex's newer branch into `kleikodesh`, set the version in `.github/workflows/kleikodesh.yml`, then push
a tag on the built commit and put the run and tag in `kleikodesh-release.yml`. Take that release's DLL here, put its version and sha256 above, its licenses in
`KitveiHakodesh/ThirdPartyNotices/licenses` (`pdfium-*.txt`), and run `.github/workflows/pdfium-swap-check.yml`.
If it reads text differently, raise `PdfiumTextExtractor.TextVersion`: the folder indexes then read their PDFs again, once.
