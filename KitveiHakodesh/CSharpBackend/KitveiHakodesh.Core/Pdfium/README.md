# pdfium.dll

PDFium 160.0.8193 (chromium/8193), win-x64, prebuilt by LlamaIndex:
https://github.com/run-llama/pdfium-binaries/releases/tag/chromium%2F8193 (`pdfium-win-x64.tgz`, `bin/pdfium.dll`),
sha256 `734d43c7bd52ec858c1896445267d87f5e2e44bddf12f71a3c457883a6aebbcd`. Unchanged; no Visual C++ runtime needed.

Why not bblanchon's build of the same version (used before): theirs reads page text with much less CPU (caches of widths and
Unicode lookups, the mimalloc allocator, ThinLTO; their `patches/llamaparse/pdfium.patch`). Its text is the same, except for
lines without a Hebrew letter in a PDF marked right to left (`/ViewerPreferences /Direction /R2L`): the plain build turns their
words around ("org.hebrewbooks.www"), this one keeps them as they stand on the page.

To update: take the DLL of a newer release here, put its version and sha256 above, its licenses in
`KitveiHakodesh/ThirdPartyNotices/licenses` (`pdfium-*.txt`), and run `.github/workflows/pdfium-swap-check.yml`.
